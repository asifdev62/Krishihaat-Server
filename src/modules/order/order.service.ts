import mongoose, { Types, type QueryFilter } from "mongoose";
import { env } from "../../config/env.js";
import { BatchModel } from "../batch/batch.model.js";
import {
  SSLCOMMERZ_MAX_AMOUNT_BDT,
  SSLCOMMERZ_MIN_AMOUNT_BDT,
  SSLCommerzError,
  initiateSSLCommerzPayment,
  isValidSSLCommerzAmount,
  type SSLCommerzInitResult,
} from "../payment/sslcommerz.js";
import { generateTransactionId } from "../payment/transaction-id.js";
import { createNotification } from "../notification/notification.service.js";
import { UserModel } from "../user/user.model.js";
import {
  appendOrderStatusHistory,
  createStatusHistoryEntry,
} from "./order-history.js";
import {
  ORDER_STATUSES,
  OrderModel,
  type Order,
  type OrderDocument,
  type OrderStatus,
} from "./order.model.js";

export type OrderServiceErrorCode =
  | "BATCH_INVALID_ID"
  | "BATCH_NOT_FOUND"
  | "BATCH_NOT_OPEN"
  | "BATCH_HARVEST_PASSED"
  | "USER_INVALID_ID"
  | "USER_NOT_FOUND"
  | "ORDER_INVALID_ID"
  | "ORDER_NOT_FOUND"
  | "ORDER_NOT_CANCELLABLE"
  | "ORDER_NOT_PAYABLE"
  | "ORDER_INSUFFICIENT_STOCK"
  | "ORDER_DUPLICATE_TRAN_ID"
  | "ORDER_VALIDATION_ERROR"
  | "ORDER_PAYMENT_CONFIGURATION_ERROR"
  | "ORDER_PAYMENT_INITIALIZATION_FAILED"
  | "ORDER_DATABASE_ERROR";

export class OrderServiceError extends Error {
  readonly code: OrderServiceErrorCode;
  readonly fieldErrors?: Record<string, string>;

  constructor(
    code: OrderServiceErrorCode,
    message: string,
    fieldErrors?: Record<string, string>
  ) {
    super(message);
    this.name = "OrderServiceError";
    this.code = code;

    if (fieldErrors) {
      this.fieldErrors = fieldErrors;
    }
  }
}

export interface CreateOrderInput {
  batchId: Types.ObjectId | string;
  buyerPhone: string;
  deliveryAddress: string;
  deliveryDistrict: string;
  quantityKg: number;
}

export interface CreateOrderResult {
  order: OrderDocument;
  GatewayPageURL: string;
}

export interface GetMyOrdersFilters {
  status?: OrderStatus;
}

interface BuyerLookupRecord {
  _id: Types.ObjectId;
  name?: unknown;
  email?: unknown;
}

interface BatchLookupRecord {
  _id: Types.ObjectId;
  title: string;
  cropName: string;
  image: string;
  harvestDate: Date;
  operatorEmail: string;
  farmName: string;
  pricePerKg: number;
  deliveryCharge: number;
  minOrderKg: number;
  availableKg: number;
  status: string;
}

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

const BATCH_LOOKUP_SELECTION = {
  _id: 1,
  title: 1,
  cropName: 1,
  image: 1,
  harvestDate: 1,
  operatorEmail: 1,
  farmName: 1,
  pricePerKg: 1,
  deliveryCharge: 1,
  minOrderKg: 1,
  availableKg: 1,
  status: 1,
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseObjectId(
  value: unknown,
  errorCode:
    | "BATCH_INVALID_ID"
    | "USER_INVALID_ID"
    | "ORDER_INVALID_ID",
  message: string
): Types.ObjectId {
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

  throw new OrderServiceError(errorCode, message);
}

function roundCurrency(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

function invalidOrderAmountError(): OrderServiceError {
  return new OrderServiceError(
    "ORDER_VALIDATION_ERROR",
    `Order total amount must be between ${SSLCOMMERZ_MIN_AMOUNT_BDT.toFixed(2)} and ${SSLCOMMERZ_MAX_AMOUNT_BDT.toFixed(2)} BDT.`
  );
}

function calculateOrderTotal(
  pricePerKg: unknown,
  quantityKg: unknown,
  deliveryCharge: unknown
): number {
  if (
    typeof pricePerKg !== "number" ||
    !Number.isFinite(pricePerKg) ||
    pricePerKg <= 0 ||
    typeof quantityKg !== "number" ||
    !Number.isFinite(quantityKg) ||
    quantityKg <= 0 ||
    typeof deliveryCharge !== "number" ||
    !Number.isFinite(deliveryCharge) ||
    deliveryCharge < 0
  ) {
    throw invalidOrderAmountError();
  }

  const totalAmount = roundCurrency(
    pricePerKg * quantityKg + deliveryCharge
  );

  if (
    !Number.isFinite(totalAmount) ||
    !isValidSSLCommerzAmount(totalAmount)
  ) {
    throw invalidOrderAmountError();
  }

  return totalAmount;
}

function isDuplicateKeyError(error: unknown): boolean {
  if (!isRecord(error)) {
    return false;
  }

  if (error.code === 11000) {
    return true;
  }

  return isRecord(error.cause) && error.cause.code === 11000;
}

function normalizeOrderError(error: unknown): OrderServiceError {
  if (error instanceof OrderServiceError) {
    return error;
  }

  if (isDuplicateKeyError(error)) {
    return new OrderServiceError(
      "ORDER_DUPLICATE_TRAN_ID",
      "Unable to generate a unique transaction ID. Please try again."
    );
  }

  if (
    error instanceof mongoose.Error.ValidationError ||
    error instanceof mongoose.Error.CastError
  ) {
    const fieldErrors: Record<string, string> = {};

    if (error instanceof mongoose.Error.ValidationError) {
      for (const [field, fieldError] of Object.entries(error.errors)) {
        fieldErrors[field] =
          fieldError instanceof mongoose.Error.CastError
            ? `Invalid value for field "${field}".`
            : fieldError.message;
      }
    } else {
      fieldErrors[error.path] = `Invalid value for field "${error.path}".`;
    }

    return new OrderServiceError(
      "ORDER_VALIDATION_ERROR",
      "Order validation failed.",
      fieldErrors
    );
  }

  return new OrderServiceError(
    "ORDER_DATABASE_ERROR",
    "Unable to complete the order operation."
  );
}

function assertBatchOrderable(
  batch: BatchLookupRecord | null,
  quantityKg: number
): asserts batch is BatchLookupRecord {
  if (!batch) {
    throw new OrderServiceError("BATCH_NOT_FOUND", "Batch not found.");
  }

  if (batch.status !== "open") {
    throw new OrderServiceError(
      "BATCH_NOT_OPEN",
      "Orders can only be placed for open batches."
    );
  }

  if (
    !(batch.harvestDate instanceof Date) ||
    Number.isNaN(batch.harvestDate.getTime()) ||
    batch.harvestDate.getTime() < Date.now()
  ) {
    throw new OrderServiceError(
      "BATCH_HARVEST_PASSED",
      "Orders cannot be placed for a batch whose harvest date has passed."
    );
  }

  if (quantityKg < batch.minOrderKg) {
    throw new OrderServiceError(
      "ORDER_VALIDATION_ERROR",
      `Quantity (kg) must be at least ${batch.minOrderKg} kg.`,
      {
        quantityKg: `Quantity (kg) must be at least ${batch.minOrderKg} kg.`,
      }
    );
  }

  if (quantityKg > batch.availableKg) {
    throw new OrderServiceError(
      "ORDER_INSUFFICIENT_STOCK",
      "Requested quantity exceeds available stock."
    );
  }
}

function assertBatchPayable(
  batch: BatchLookupRecord | null,
  quantityKg: number
): asserts batch is BatchLookupRecord {
  if (!batch) {
    throw new OrderServiceError("BATCH_NOT_FOUND", "Batch not found.");
  }

  if (batch.status !== "open") {
    throw new OrderServiceError(
      "BATCH_NOT_OPEN",
      "Orders can only be paid for open batches."
    );
  }

  if (
    !(batch.harvestDate instanceof Date) ||
    Number.isNaN(batch.harvestDate.getTime()) ||
    batch.harvestDate.getTime() < Date.now()
  ) {
    throw new OrderServiceError(
      "BATCH_HARVEST_PASSED",
      "This batch's harvest date has passed and can no longer be paid for."
    );
  }

  if (quantityKg > batch.availableKg) {
    throw new OrderServiceError(
      "ORDER_INSUFFICIENT_STOCK",
      "Requested quantity exceeds available stock."
    );
  }
}

async function resolveBuyerEmail(
  buyerUserId: Types.ObjectId
): Promise<string> {
  const buyer = await UserModel.findById(buyerUserId)
    .select({ _id: 1, email: 1 })
    .lean<BuyerLookupRecord | null>();

  if (!buyer) {
    throw new OrderServiceError(
      "USER_NOT_FOUND",
      "Authenticated user not found."
    );
  }

  const buyerEmail = getNonEmptyString(buyer.email)?.toLowerCase();
  if (!buyerEmail) {
    throw new OrderServiceError(
      "ORDER_VALIDATION_ERROR",
      "Buyer account is missing a valid email address."
    );
  }

  return buyerEmail;
}

async function initializePaymentForOrder(
  order: OrderDocument
): Promise<string> {
  const successUrl = getNonEmptyString(env.sslcommerzSuccessUrl);
  const failUrl = getNonEmptyString(env.sslcommerzFailUrl);
  const cancelUrl = getNonEmptyString(env.sslcommerzCancelUrl);

  if (!successUrl || !failUrl || !cancelUrl) {
    throw new OrderServiceError(
      "ORDER_PAYMENT_CONFIGURATION_ERROR",
      "Payment callback URLs are not configured."
    );
  }

  let payment: SSLCommerzInitResult;
  try {
    payment = await initiateSSLCommerzPayment({
      total_amount: order.totalAmount,
      currency: "BDT",
      tran_id: order.tranId,
      cus_name: order.buyerName,
      cus_email: order.buyerEmail,
      cus_phone: order.buyerPhone,
      cus_add1: order.deliveryAddress,
      success_url: successUrl,
      fail_url: failUrl,
      cancel_url: cancelUrl,
    });
  } catch (error) {
    if (error instanceof SSLCommerzError) {
      if (error.code === "SSLCOMMERZ_CONFIG_ERROR") {
        throw new OrderServiceError(
          "ORDER_PAYMENT_CONFIGURATION_ERROR",
          "Payment service is not configured."
        );
      }

      throw new OrderServiceError(
        "ORDER_PAYMENT_INITIALIZATION_FAILED",
        "Unable to initialize payment. Please try again."
      );
    }

    throw error;
  }

  return payment.GatewayPageURL;
}

export async function createOrder(
  authenticatedUserId: Types.ObjectId | string,
  input: CreateOrderInput
): Promise<CreateOrderResult> {
  const buyerUserId = parseObjectId(
    authenticatedUserId,
    "USER_INVALID_ID",
    "Invalid user ID."
  );

  const rawInput: unknown = input;
  if (!isRecord(rawInput)) {
    throw new OrderServiceError(
      "ORDER_VALIDATION_ERROR",
      "Invalid order data."
    );
  }

  const batchId = parseObjectId(
    input.batchId,
    "BATCH_INVALID_ID",
    "Invalid batch ID."
  );

  if (
    typeof input.quantityKg !== "number" ||
    !Number.isInteger(input.quantityKg) ||
    input.quantityKg <= 0
  ) {
    throw new OrderServiceError(
      "ORDER_VALIDATION_ERROR",
      "Order validation failed.",
      {
        quantityKg: "Quantity (kg) must be a positive whole number.",
      }
    );
  }

  const buyerPhone = getNonEmptyString(input.buyerPhone);
  const deliveryAddress = getNonEmptyString(input.deliveryAddress);
  const deliveryDistrict = getNonEmptyString(input.deliveryDistrict);

  const contactFieldErrors: Record<string, string> = {};
  if (!buyerPhone) {
    contactFieldErrors.buyerPhone = "Buyer phone is required.";
  }
  if (!deliveryAddress) {
    contactFieldErrors.deliveryAddress = "Delivery address is required.";
  }
  if (!deliveryDistrict || deliveryDistrict.length < 2) {
    contactFieldErrors.deliveryDistrict =
      "Delivery district must be at least 2 characters.";
  }

  if (Object.keys(contactFieldErrors).length > 0) {
    throw new OrderServiceError(
      "ORDER_VALIDATION_ERROR",
      "Order validation failed.",
      contactFieldErrors
    );
  }

  const quantityKg = input.quantityKg;

  try {
    const buyer = await UserModel.findById(buyerUserId)
      .select({ _id: 1, name: 1, email: 1 })
      .lean<BuyerLookupRecord | null>();

    if (!buyer) {
      throw new OrderServiceError(
        "USER_NOT_FOUND",
        "Authenticated user not found."
      );
    }

    const buyerName = getNonEmptyString(buyer.name);
    const buyerEmail = getNonEmptyString(buyer.email)?.toLowerCase();

    if (!buyerName) {
      throw new OrderServiceError(
        "ORDER_VALIDATION_ERROR",
        "Buyer account is missing a valid name."
      );
    }

    if (!buyerEmail) {
      throw new OrderServiceError(
        "ORDER_VALIDATION_ERROR",
        "Buyer account is missing a valid email address."
      );
    }

    const batch = await BatchModel.findById(batchId)
      .select(BATCH_LOOKUP_SELECTION)
      .lean<BatchLookupRecord | null>();

    assertBatchOrderable(batch, quantityKg);

    // Pending orders do not reserve or deduct batch stock. Atomic stock
    // reduction occurs only on the verified SSLCommerz payment callback.
    const totalAmount = calculateOrderTotal(
      batch.pricePerKg,
      quantityKg,
      batch.deliveryCharge
    );

    const order = new OrderModel({
      batchId: batch._id,
      batchTitle: batch.title,
      cropName: batch.cropName,
      image: batch.image,
      harvestDate: batch.harvestDate,
      operatorEmail: batch.operatorEmail,
      farmName: batch.farmName,
      buyerName,
      buyerEmail,
      buyerPhone,
      deliveryAddress,
      deliveryDistrict,
      quantityKg,
      pricePerKg: batch.pricePerKg,
      deliveryCharge: batch.deliveryCharge,
      totalAmount,
      status: "pending",
      paymentStatus: "unpaid",
      tranId: generateTransactionId(),
      statusHistory: [
        createStatusHistoryEntry(
          "pending",
          "Order placed. Awaiting payment."
        ),
      ],
    });

    await order.save();

    const GatewayPageURL = await initializePaymentForOrder(order);

    await createNotification({
      userEmail: order.buyerEmail,
      type: "order_placed",
      title: "Order placed",
      message: `Your order for ${order.quantityKg} kg of ${order.cropName} is waiting for payment.`,
      orderId: order._id,
      batchId: order.batchId,
    });

    return {
      order,
      GatewayPageURL,
    };
  } catch (error) {
    throw normalizeOrderError(error);
  }
}

export async function payOrder(
  authenticatedUserId: Types.ObjectId | string,
  orderId: Types.ObjectId | string
): Promise<CreateOrderResult> {
  const buyerUserId = parseObjectId(
    authenticatedUserId,
    "USER_INVALID_ID",
    "Invalid user ID."
  );
  const targetOrderId = parseObjectId(
    orderId,
    "ORDER_INVALID_ID",
    "Invalid order ID."
  );

  try {
    const buyerEmail = await resolveBuyerEmail(buyerUserId);
    const order = await OrderModel.findOne({
      _id: targetOrderId,
      buyerEmail,
    }).exec();

    if (!order) {
      throw new OrderServiceError("ORDER_NOT_FOUND", "Order not found.");
    }

    if (
      (order.status !== "pending" && order.status !== "failed") ||
      order.paymentStatus !== "unpaid"
    ) {
      throw new OrderServiceError(
        "ORDER_NOT_PAYABLE",
        "Only unpaid pending or failed orders can be paid."
      );
    }

    const batch = await BatchModel.findById(order.batchId)
      .select(BATCH_LOOKUP_SELECTION)
      .lean<BatchLookupRecord | null>();

    assertBatchPayable(batch, order.quantityKg);

    order.tranId = generateTransactionId();
    order.status = "pending";
    appendOrderStatusHistory(
      order,
      "pending",
      "Payment re-initiated by buyer."
    );
    await order.save();

    const GatewayPageURL = await initializePaymentForOrder(order);

    return {
      order,
      GatewayPageURL,
    };
  } catch (error) {
    throw normalizeOrderError(error);
  }
}

export async function cancelOrder(
  authenticatedUserId: Types.ObjectId | string,
  orderId: Types.ObjectId | string
): Promise<OrderDocument> {
  const buyerUserId = parseObjectId(
    authenticatedUserId,
    "USER_INVALID_ID",
    "Invalid user ID."
  );
  const targetOrderId = parseObjectId(
    orderId,
    "ORDER_INVALID_ID",
    "Invalid order ID."
  );

  try {
    const buyerEmail = await resolveBuyerEmail(buyerUserId);
    const updated = await OrderModel.findOneAndUpdate(
      {
        _id: targetOrderId,
        buyerEmail,
        status: "pending",
        paymentStatus: "unpaid",
      },
      {
        $set: { status: "cancelled" },
        $push: {
          statusHistory: createStatusHistoryEntry(
            "cancelled",
            "Order cancelled by buyer."
          ),
        },
      },
      { new: true }
    ).exec();

    if (!updated) {
      const existing = await OrderModel.findOne({
        _id: targetOrderId,
        buyerEmail,
      }).exec();

      if (!existing) {
        throw new OrderServiceError("ORDER_NOT_FOUND", "Order not found.");
      }

      throw new OrderServiceError(
        "ORDER_NOT_CANCELLABLE",
        "Only unpaid pending orders can be cancelled."
      );
    }

    await createNotification({
      userEmail: buyerEmail,
      type: "order_cancelled",
      title: "Order cancelled",
      message: `Your order for ${updated.quantityKg} kg of ${updated.cropName} has been cancelled.`,
      orderId: updated._id,
      batchId: updated.batchId,
    });

    return updated;
  } catch (error) {
    throw normalizeOrderError(error);
  }
}

function isOrderStatus(value: unknown): value is OrderStatus {
  return (
    typeof value === "string" &&
    (ORDER_STATUSES as readonly string[]).includes(value)
  );
}

export async function getMyOrders(
  authenticatedUserId: Types.ObjectId | string,
  filters: GetMyOrdersFilters = {}
): Promise<OrderDocument[]> {
  const buyerUserId = parseObjectId(
    authenticatedUserId,
    "USER_INVALID_ID",
    "Invalid user ID."
  );

  const rawFilters: unknown = filters;
  if (!isRecord(rawFilters)) {
    throw new OrderServiceError(
      "ORDER_VALIDATION_ERROR",
      "Invalid order filters."
    );
  }

  let statusFilter: OrderStatus | undefined;
  if (filters.status !== undefined) {
    if (!isOrderStatus(filters.status)) {
      throw new OrderServiceError(
        "ORDER_VALIDATION_ERROR",
        `Status filter must be one of: ${ORDER_STATUSES.join(", ")}.`
      );
    }

    statusFilter = filters.status;
  }

  try {
    const buyer = await UserModel.findById(buyerUserId)
      .select({ _id: 1, email: 1 })
      .lean<BuyerLookupRecord | null>();

    if (!buyer) {
      throw new OrderServiceError(
        "USER_NOT_FOUND",
        "Authenticated user not found."
      );
    }

    const buyerEmail = getNonEmptyString(buyer.email)?.toLowerCase();
    if (!buyerEmail) {
      throw new OrderServiceError(
        "ORDER_VALIDATION_ERROR",
        "Buyer account is missing a valid email address."
      );
    }

    // Scope strictly to the authenticated user's database email.
    const query: QueryFilter<Order> = { buyerEmail };
    if (statusFilter !== undefined) {
      query.status = statusFilter;
    }

    return await OrderModel.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .exec();
  } catch (error) {
    throw normalizeOrderError(error);
  }
}

export async function getOrderById(
  authenticatedUserId: Types.ObjectId | string,
  orderId: Types.ObjectId | string
): Promise<OrderDocument> {
  const buyerUserId = parseObjectId(
    authenticatedUserId,
    "USER_INVALID_ID",
    "Invalid user ID."
  );
  const targetOrderId = parseObjectId(
    orderId,
    "ORDER_INVALID_ID",
    "Invalid order ID."
  );

  try {
    const buyer = await UserModel.findById(buyerUserId)
      .select({ _id: 1, email: 1 })
      .lean<BuyerLookupRecord | null>();

    if (!buyer) {
      throw new OrderServiceError(
        "USER_NOT_FOUND",
        "Authenticated user not found."
      );
    }

    const buyerEmail = getNonEmptyString(buyer.email)?.toLowerCase();
    if (!buyerEmail) {
      throw new OrderServiceError(
        "ORDER_VALIDATION_ERROR",
        "Buyer account is missing a valid email address."
      );
    }

    // Scope strictly to the authenticated buyer's database email so another
    // user's order is indistinguishable from a non-existent order.
    const order = await OrderModel.findOne({
      _id: targetOrderId,
      buyerEmail,
    }).exec();

    if (!order) {
      throw new OrderServiceError("ORDER_NOT_FOUND", "Order not found.");
    }

    return order;
  } catch (error) {
    throw normalizeOrderError(error);
  }
}
