import mongoose, { Types, type QueryFilter } from "mongoose";
import { BatchModel } from "../batch/batch.model.js";
import { appendOrderStatusHistory } from "../order/order-history.js";
import { OrderModel, type OrderDocument } from "../order/order.model.js";
import { createNotification } from "../notification/notification.service.js";
import { UserModel } from "../user/user.model.js";
import {
  PAYMENT_STATUSES,
  PaymentModel,
  type Payment,
  type PaymentDocument,
  type PaymentStatus,
} from "./payment.model.js";
import {
  SSLCommerzError,
  querySSLCommerzTransaction,
  validateSSLCommerzPayment,
  type SSLCommerzTransactionQueryResult,
  type SSLCommerzValidationResult,
} from "./sslcommerz.js";
import { isValidStoredTransactionId } from "./transaction-id.js";

export type PaymentServiceErrorCode =
  | "PAYMENT_INVALID_INPUT"
  | "PAYMENT_ORDER_NOT_FOUND"
  | "PAYMENT_VALIDATION_FAILED"
  | "PAYMENT_CONFIGURATION_ERROR"
  | "PAYMENT_GATEWAY_ERROR"
  | "PAYMENT_NOT_ELIGIBLE"
  | "PAYMENT_DATABASE_ERROR"
  | "PAYMENT_USER_INVALID_ID"
  | "PAYMENT_USER_NOT_FOUND";

export class PaymentServiceError extends Error {
  readonly code: PaymentServiceErrorCode;

  constructor(code: PaymentServiceErrorCode, message: string) {
    super(message);
    this.name = "PaymentServiceError";
    this.code = code;
  }
}

export interface ProcessPaymentSuccessInput {
  valId: string;
  tranId: string;
}

export interface ProcessPaymentSuccessResult {
  order: OrderDocument;
  alreadyProcessed: boolean;
  stockReduced: boolean;
  refundPending: boolean;
}

export interface ProcessPaymentFailInput {
  tranId: string;
}

export interface ProcessPaymentFailResult {
  order: OrderDocument;
  alreadyProcessed: boolean;
}

export interface ProcessPaymentCancelInput {
  tranId: string;
}

export interface ProcessPaymentCancelResult {
  order: OrderDocument;
  alreadyProcessed: boolean;
}

export interface BuyerPaymentSummary {
  _id: string;
  orderId: string;
  batchId: string;
  tranId: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  cardType?: string;
  cropName: string;
  createdAt: Date;
}

export interface AdminPaymentSummary {
  _id: string;
  orderId: string;
  batchId: string;
  tranId: string;
  buyerEmail: string;
  operatorEmail: string;
  cropName: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  cardType?: string;
  createdAt: Date;
}

export interface ListAdminPaymentsFilters {
  status?: PaymentStatus;
}

export interface AdminPaymentListing {
  payments: AdminPaymentSummary[];
  totalValidRevenue: number;
}

interface BuyerLookupRecord {
  _id: Types.ObjectId;
  email?: unknown;
}

interface AdminPaymentRecord {
  _id: Types.ObjectId;
  orderId: Types.ObjectId;
  batchId: Types.ObjectId;
  tranId: string;
  buyerEmail: string;
  operatorEmail: string;
  cropName: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  cardType?: string;
  createdAt: Date;
}

interface AdminPaymentRevenueRecord {
  amount?: unknown;
}

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const SAFE_ADMIN_PAYMENT_SELECTION = {
  _id: 1,
  orderId: 1,
  batchId: 1,
  tranId: 1,
  buyerEmail: 1,
  operatorEmail: 1,
  cropName: 1,
  amount: 1,
  currency: 1,
  status: 1,
  cardType: 1,
  createdAt: 1,
} as const;

export function isPaymentStatus(value: unknown): value is PaymentStatus {
  return (
    typeof value === "string" &&
    (PAYMENT_STATUSES as readonly string[]).includes(value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getRequiredCallbackValue(
  value: unknown,
  fieldName: string,
  maxLength: number
): string {
  if (typeof value !== "string") {
    throw new PaymentServiceError(
      "PAYMENT_INVALID_INPUT",
      `Field '${fieldName}' must be a non-empty string.`
    );
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new PaymentServiceError(
      "PAYMENT_INVALID_INPUT",
      `Field '${fieldName}' is required.`
    );
  }

  if (trimmed.length > maxLength) {
    throw new PaymentServiceError(
      "PAYMENT_INVALID_INPUT",
      `Field '${fieldName}' cannot exceed ${maxLength} characters.`
    );
  }

  return trimmed;
}

function getRequiredTransactionId(value: unknown): string {
  const tranId = getRequiredCallbackValue(value, "tran_id", 35);

  if (!isValidStoredTransactionId(tranId)) {
    throw new PaymentServiceError(
      "PAYMENT_INVALID_INPUT",
      "Field 'tran_id' cannot exceed 30 characters unless it is a recognized legacy order identifier."
    );
  }

  return tranId;
}

function parsePaymentSuccessInput(input: ProcessPaymentSuccessInput): {
  valId: string;
  tranId: string;
} {
  const rawInput: unknown = input;
  if (!isRecord(rawInput)) {
    throw new PaymentServiceError(
      "PAYMENT_INVALID_INPUT",
      "Invalid payment callback data."
    );
  }

  return {
    valId: getRequiredCallbackValue(rawInput.valId, "val_id", 120),
    tranId: getRequiredTransactionId(rawInput.tranId),
  };
}

function parsePaymentTranIdInput(input: { tranId: string }): {
  tranId: string;
} {
  const rawInput: unknown = input;
  if (!isRecord(rawInput)) {
    throw new PaymentServiceError(
      "PAYMENT_INVALID_INPUT",
      "Invalid payment callback data."
    );
  }

  return {
    tranId: getRequiredTransactionId(rawInput.tranId),
  };
}

function amountsMatch(first: number, second: number): boolean {
  if (!Number.isFinite(first) || !Number.isFinite(second)) {
    return false;
  }

  const firstCents = Math.round((first + Number.EPSILON) * 100);
  const secondCents = Math.round((second + Number.EPSILON) * 100);

  return firstCents === secondCents;
}

function mapGatewayError(error: unknown): PaymentServiceError {
  if (error instanceof SSLCommerzError) {
    if (error.code === "SSLCOMMERZ_CONFIG_ERROR") {
      return new PaymentServiceError(
        "PAYMENT_CONFIGURATION_ERROR",
        "Payment service is not configured."
      );
    }

    if (
      error.code === "SSLCOMMERZ_VALIDATION_ERROR" ||
      error.code === "SSLCOMMERZ_VALIDATION_FAILED"
    ) {
      return new PaymentServiceError(
        "PAYMENT_VALIDATION_FAILED",
        "Payment validation failed."
      );
    }

    return new PaymentServiceError(
      "PAYMENT_GATEWAY_ERROR",
      "Unable to validate payment with SSLCommerz."
    );
  }

  return new PaymentServiceError(
    "PAYMENT_GATEWAY_ERROR",
    "Unable to validate payment with SSLCommerz."
  );
}

function normalizePaymentError(error: unknown): PaymentServiceError {
  if (error instanceof PaymentServiceError) {
    return error;
  }

  return new PaymentServiceError(
    "PAYMENT_DATABASE_ERROR",
    "Unable to process the payment."
  );
}

function getNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseUserId(value: unknown): Types.ObjectId {
  if (value instanceof Types.ObjectId) {
    return value;
  }

  if (
    typeof value === "string" &&
    OBJECT_ID_PATTERN.test(value) &&
    Types.ObjectId.isValid(value)
  ) {
    return new Types.ObjectId(value);
  }

  throw new PaymentServiceError(
    "PAYMENT_USER_INVALID_ID",
    "Invalid user ID."
  );
}

function toIdString(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (value instanceof Types.ObjectId) {
    return value.toHexString();
  }

  if (
    typeof value === "object" &&
    value !== null &&
    "toHexString" in value &&
    typeof value.toHexString === "function"
  ) {
    return value.toHexString();
  }

  return String(value ?? "");
}

function toBuyerPaymentSummary(payment: PaymentDocument): BuyerPaymentSummary {
  const summary: BuyerPaymentSummary = {
    _id: toIdString(payment._id),
    orderId: toIdString(payment.orderId),
    batchId: toIdString(payment.batchId),
    tranId: payment.tranId,
    amount: payment.amount,
    currency: payment.currency,
    status: payment.status,
    cropName: payment.cropName,
    createdAt: payment.createdAt,
  };

  if (
    typeof payment.cardType === "string" &&
    payment.cardType.trim().length > 0
  ) {
    summary.cardType = payment.cardType.trim();
  }

  return summary;
}

export async function getMyPayments(
  authenticatedUserId: Types.ObjectId | string
): Promise<BuyerPaymentSummary[]> {
  const buyerUserId = parseUserId(authenticatedUserId);

  try {
    const buyer = await UserModel.findById(buyerUserId)
      .select({ _id: 1, email: 1 })
      .lean<BuyerLookupRecord | null>();

    if (!buyer) {
      throw new PaymentServiceError(
        "PAYMENT_USER_NOT_FOUND",
        "Authenticated user not found."
      );
    }

    const buyerEmail = getNonEmptyString(buyer.email)?.toLowerCase();
    if (!buyerEmail) {
      throw new PaymentServiceError(
        "PAYMENT_INVALID_INPUT",
        "Buyer account is missing a valid email address."
      );
    }

    // Scope strictly to the authenticated buyer's database email.
    const payments = await PaymentModel.find({ buyerEmail })
      .sort({ createdAt: -1, _id: -1 })
      .exec();

    return payments.map(toBuyerPaymentSummary);
  } catch (error) {
    throw normalizePaymentError(error);
  }
}

function toAdminPaymentSummary(
  payment: AdminPaymentRecord
): AdminPaymentSummary {
  const summary: AdminPaymentSummary = {
    _id: toIdString(payment._id),
    orderId: toIdString(payment.orderId),
    batchId: toIdString(payment.batchId),
    tranId: payment.tranId,
    buyerEmail: payment.buyerEmail,
    operatorEmail: payment.operatorEmail,
    cropName: payment.cropName,
    amount: payment.amount,
    currency: payment.currency,
    status: payment.status,
    createdAt: payment.createdAt,
  };

  if (
    typeof payment.cardType === "string" &&
    payment.cardType.trim().length > 0
  ) {
    summary.cardType = payment.cardType.trim();
  }

  return summary;
}

function sumValidPaymentRevenue(
  payments: AdminPaymentRevenueRecord[]
): number {
  return payments.reduce((total, payment) => {
    const amount = payment.amount;
    return typeof amount === "number" && Number.isFinite(amount)
      ? total + amount
      : total;
  }, 0);
}

export async function listPaymentsForAdmin(
  filters: ListAdminPaymentsFilters = {}
): Promise<AdminPaymentListing> {
  if (
    filters.status !== undefined &&
    !isPaymentStatus(filters.status)
  ) {
    throw new PaymentServiceError(
      "PAYMENT_INVALID_INPUT",
      "Query parameter 'status' must be one of: VALID, FAILED, CANCELLED."
    );
  }

  const query: QueryFilter<Payment> = {};
  if (filters.status !== undefined) {
    query.status = filters.status;
  }

  try {
    const [paymentRecords, validPaymentRecords] = await Promise.all([
      PaymentModel.find(query)
        .select(SAFE_ADMIN_PAYMENT_SELECTION)
        .sort({ createdAt: -1, _id: -1 })
        .lean<AdminPaymentRecord[]>(),
      // Revenue always reflects all VALID payments, regardless of the active
      // status filter above.
      PaymentModel.find({ status: "VALID" })
        .select({ amount: 1, _id: 0 })
        .lean<AdminPaymentRevenueRecord[]>(),
    ]);

    return {
      payments: paymentRecords.map(toAdminPaymentSummary),
      totalValidRevenue: sumValidPaymentRevenue(validPaymentRecords),
    };
  } catch (error) {
    throw normalizePaymentError(error);
  }
}

function createValidPaymentRecord(
  order: OrderDocument,
  validated: SSLCommerzValidationResult
): Omit<Payment, "createdAt"> {
  const payment: Omit<Payment, "createdAt"> = {
    orderId: order._id,
    batchId: order.batchId,
    tranId: order.tranId,
    valId: validated.val_id,
    amount: validated.amount,
    currency: "BDT",
    status: "VALID",
    buyerEmail: order.buyerEmail,
    operatorEmail: order.operatorEmail,
    cropName: order.cropName,
  };

  if (validated.card_type !== undefined) {
    payment.cardType = validated.card_type;
  }

  return payment;
}

function createTerminalPaymentRecord(
  order: OrderDocument,
  status: "FAILED" | "CANCELLED"
): Omit<Payment, "createdAt"> {
  // No trusted card details are available on fail/cancel callbacks, so
  // cardType is intentionally omitted.
  return {
    orderId: order._id,
    batchId: order.batchId,
    tranId: order.tranId,
    amount: order.totalAmount,
    currency: "BDT",
    status,
    buyerEmail: order.buyerEmail,
    operatorEmail: order.operatorEmail,
    cropName: order.cropName,
  };
}

export async function processPaymentSuccess(
  input: ProcessPaymentSuccessInput
): Promise<ProcessPaymentSuccessResult> {
  const { valId, tranId } = parsePaymentSuccessInput(input);

  let order: OrderDocument | null;
  try {
    order = await OrderModel.findOne({ tranId }).exec();
  } catch (error) {
    throw normalizePaymentError(error);
  }

  if (!order) {
    throw new PaymentServiceError("PAYMENT_ORDER_NOT_FOUND", "Order not found.");
  }

  let validated: SSLCommerzValidationResult;
  try {
    validated = await validateSSLCommerzPayment(valId);
  } catch (error) {
    throw mapGatewayError(error);
  }

  if (
    validated.status !== "VALID" ||
    validated.val_id !== valId ||
    validated.tran_id !== order.tranId ||
    validated.currency !== "BDT" ||
    !amountsMatch(validated.amount, order.totalAmount)
  ) {
    throw new PaymentServiceError(
      "PAYMENT_VALIDATION_FAILED",
      "Payment validation failed."
    );
  }

  const orderId = order._id;

  let session;
  try {
    session = await mongoose.connection.startSession();
  } catch (error) {
    throw normalizePaymentError(error);
  }

  let result: ProcessPaymentSuccessResult;
  try {
    result = await session.withTransaction(async () => {
      const currentOrder = await OrderModel.findOne({
        _id: orderId,
        tranId,
      })
        .session(session)
        .exec();

      if (!currentOrder) {
        throw new PaymentServiceError(
          "PAYMENT_ORDER_NOT_FOUND",
          "Order not found."
        );
      }

      // Repeated callbacks must never deduct stock twice or create another
      // payment record, and must never downgrade an already paid order.
      if (currentOrder.paymentStatus === "paid") {
        return {
          order: currentOrder,
          alreadyProcessed: true,
          stockReduced: false,
          refundPending: false,
        };
      }

      if (currentOrder.paymentStatus === "refund_pending") {
        return {
          order: currentOrder,
          alreadyProcessed: true,
          stockReduced: false,
          refundPending: true,
        };
      }

      const existingValidPayment = await PaymentModel.findOne({
        orderId: currentOrder._id,
        tranId,
        status: "VALID",
      })
        .session(session)
        .exec();

      if (existingValidPayment) {
        return {
          order: currentOrder,
          alreadyProcessed: true,
          stockReduced: false,
          refundPending: currentOrder.status === "cancelled",
        };
      }

      if (
        (currentOrder.status !== "pending" &&
          currentOrder.status !== "failed") ||
        currentOrder.paymentStatus !== "unpaid"
      ) {
        throw new PaymentServiceError(
          "PAYMENT_NOT_ELIGIBLE",
          "Order is not eligible for payment processing."
        );
      }

      const updatedBatch = await BatchModel.findOneAndUpdate(
        {
          _id: currentOrder.batchId,
          status: "open",
          availableKg: { $gte: currentOrder.quantityKg },
        },
        { $inc: { availableKg: -currentOrder.quantityKg } },
        { new: true, session }
      ).exec();

      const stockReduced = updatedBatch !== null;

      if (stockReduced) {
        currentOrder.status = "confirmed";
        currentOrder.paymentStatus = "paid";
        appendOrderStatusHistory(
          currentOrder,
          "confirmed",
          "Payment verified. Order confirmed."
        );
      } else {
        currentOrder.status = "cancelled";
        currentOrder.paymentStatus = "refund_pending";
        appendOrderStatusHistory(
          currentOrder,
          "cancelled",
          "Payment received but stock was unavailable. Refund pending."
        );
      }

      await currentOrder.save({ session });

      const payment = createValidPaymentRecord(currentOrder, validated);
      await new PaymentModel(payment).save({ session });

      return {
        order: currentOrder,
        alreadyProcessed: false,
        stockReduced,
        refundPending: !stockReduced,
      };
    });
  } catch (error) {
    if (error instanceof PaymentServiceError) {
      throw error;
    }

    throw normalizePaymentError(error);
  } finally {
    await session.endSession();
  }

  if (!result.alreadyProcessed) {
    if (result.stockReduced) {
      await createNotification({
        userEmail: result.order.buyerEmail,
        type: "order_confirmed",
        title: "Order confirmed",
        message: `Your payment for ${result.order.quantityKg} kg of ${result.order.cropName} was successful. Your order is confirmed.`,
        orderId: result.order._id,
        batchId: result.order.batchId,
      });
      await createNotification({
        userEmail: result.order.operatorEmail,
        type: "new_order",
        title: "New paid order",
        message: `${result.order.buyerName} ordered ${result.order.quantityKg} kg of ${result.order.cropName}.`,
        orderId: result.order._id,
        batchId: result.order.batchId,
      });
    } else {
      await createNotification({
        userEmail: result.order.buyerEmail,
        type: "refund_pending",
        title: "Refund pending",
        message: `Your payment was received, but ${result.order.cropName} is no longer available. A refund is pending.`,
        orderId: result.order._id,
        batchId: result.order.batchId,
      });
    }
  }

  return result;
}

async function processTerminalPaymentCallback(
  input: { tranId: string },
  paymentStatus: "FAILED" | "CANCELLED"
): Promise<ProcessPaymentFailResult> {
  const { tranId } = parsePaymentTranIdInput(input);

  let order: OrderDocument | null;
  try {
    order = await OrderModel.findOne({ tranId }).exec();
  } catch (error) {
    throw normalizePaymentError(error);
  }

  if (!order) {
    throw new PaymentServiceError("PAYMENT_ORDER_NOT_FOUND", "Order not found.");
  }

  let transactionStatus: SSLCommerzTransactionQueryResult;
  try {
    transactionStatus = await querySSLCommerzTransaction(tranId);
  } catch (error) {
    throw mapGatewayError(error);
  }

  // Fail/cancel callbacks are only accepted when SSLCommerz's authenticated
  // transaction query confirms a non-success terminal status for this tran_id.
  // Any transaction details returned by the query must also match the order.
  const queryDetailsMatchOrder =
    transactionStatus.tranId === tranId &&
    (transactionStatus.status === "FAILED" ||
      transactionStatus.status === "CANCELLED") &&
    (transactionStatus.currency === undefined ||
      transactionStatus.currency === "BDT") &&
    (transactionStatus.amount === undefined ||
      amountsMatch(transactionStatus.amount, order.totalAmount));

  if (!queryDetailsMatchOrder) {
    throw new PaymentServiceError(
      "PAYMENT_VALIDATION_FAILED",
      "Payment validation failed."
    );
  }

  const orderId = order._id;

  let session;
  try {
    session = await mongoose.connection.startSession();
  } catch (error) {
    throw normalizePaymentError(error);
  }

  let result: ProcessPaymentFailResult;
  try {
    result = await session.withTransaction(async () => {
      const currentOrder = await OrderModel.findOne({
        _id: orderId,
        tranId,
      })
        .session(session)
        .exec();

      if (!currentOrder) {
        throw new PaymentServiceError(
          "PAYMENT_ORDER_NOT_FOUND",
          "Order not found."
        );
      }

      // Never downgrade a paid or confirmed order, and never alter an order
      // that is already cancelled/refund pending or otherwise non-pending.
      if (
        currentOrder.paymentStatus === "paid" ||
        currentOrder.paymentStatus === "refund_pending" ||
        currentOrder.status !== "pending"
      ) {
        return { order: currentOrder, alreadyProcessed: true };
      }

      // Never overwrite an existing VALID payment or create another payment
      // record for a transaction that was already processed.
      const existingPayment = await PaymentModel.findOne({
        orderId: currentOrder._id,
        tranId,
        status: "VALID",
      })
        .session(session)
        .exec();

      if (existingPayment) {
        return { order: currentOrder, alreadyProcessed: true };
      }

      const existingTerminalPayment = await PaymentModel.findOne({
        orderId: currentOrder._id,
        tranId,
        status: paymentStatus,
      })
        .session(session)
        .exec();

      if (existingTerminalPayment) {
        return { order: currentOrder, alreadyProcessed: true };
      }

      if (currentOrder.paymentStatus !== "unpaid") {
        return { order: currentOrder, alreadyProcessed: true };
      }

      currentOrder.status = "failed";
      currentOrder.paymentStatus = "unpaid";
      appendOrderStatusHistory(
        currentOrder,
        "failed",
        paymentStatus === "FAILED"
          ? "Payment failed."
          : "Payment cancelled by buyer."
      );
      await currentOrder.save({ session });

      const payment = createTerminalPaymentRecord(currentOrder, paymentStatus);
      await new PaymentModel(payment).save({ session });

      return { order: currentOrder, alreadyProcessed: false };
    });
  } catch (error) {
    if (error instanceof PaymentServiceError) {
      throw error;
    }

    throw normalizePaymentError(error);
  } finally {
    await session.endSession();
  }

  if (!result.alreadyProcessed) {
    const failed = paymentStatus === "FAILED";
    await createNotification({
      userEmail: result.order.buyerEmail,
      type: failed ? "payment_failed" : "payment_cancelled",
      title: failed ? "Payment failed" : "Payment cancelled",
      message: failed
        ? `Your payment for ${result.order.cropName} failed. You can retry payment from your orders page.`
        : `Your payment for ${result.order.cropName} was cancelled. You can retry payment from your orders page.`,
      orderId: result.order._id,
      batchId: result.order.batchId,
    });
  }

  return result;
}

export async function processPaymentFail(
  input: ProcessPaymentFailInput
): Promise<ProcessPaymentFailResult> {
  return processTerminalPaymentCallback(input, "FAILED");
}

export async function processPaymentCancel(
  input: ProcessPaymentCancelInput
): Promise<ProcessPaymentCancelResult> {
  return processTerminalPaymentCallback(input, "CANCELLED");
}
