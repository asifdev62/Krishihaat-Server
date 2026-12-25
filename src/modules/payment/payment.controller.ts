import type { NextFunction, Request, Response } from "express";
import { env } from "../../config/env.js";
import { getRequestAuth } from "../../types/express.js";
import type { PaymentStatus } from "./payment.model.js";
import { isValidStoredTransactionId } from "./transaction-id.js";
import {
  PaymentServiceError,
  getMyPayments as getMyPaymentsService,
  isPaymentStatus,
  listPaymentsForAdmin,
  processPaymentCancel,
  processPaymentFail,
  processPaymentSuccess,
  type PaymentServiceErrorCode,
  type ProcessPaymentCancelInput,
  type ProcessPaymentFailInput,
  type ProcessPaymentSuccessInput,
} from "./payment.service.js";

const PAYMENT_ERROR_STATUS: Record<PaymentServiceErrorCode, number> = {
  PAYMENT_INVALID_INPUT: 400,
  PAYMENT_ORDER_NOT_FOUND: 404,
  PAYMENT_VALIDATION_FAILED: 400,
  PAYMENT_CONFIGURATION_ERROR: 500,
  PAYMENT_GATEWAY_ERROR: 502,
  PAYMENT_NOT_ELIGIBLE: 409,
  PAYMENT_DATABASE_ERROR: 500,
  PAYMENT_USER_INVALID_ID: 401,
  PAYMENT_USER_NOT_FOUND: 401,
};

class PaymentHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "PaymentHttpError";
    this.status = status;
  }
}

function toHttpError(error: unknown): PaymentHttpError {
  if (error instanceof PaymentHttpError) {
    return error;
  }

  if (error instanceof PaymentServiceError) {
    const status = PAYMENT_ERROR_STATUS[error.code] ?? 500;
    const message = status >= 500 ? "Internal server error." : error.message;

    return new PaymentHttpError(status, message);
  }

  // Never expose raw database errors, gateway responses, or stack traces.
  return new PaymentHttpError(500, "Internal server error.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRequiredString(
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

function parseTransactionId(value: unknown): string {
  const tranId = parseRequiredString(value, "tran_id", 35);

  if (!isValidStoredTransactionId(tranId)) {
    throw new PaymentServiceError(
      "PAYMENT_INVALID_INPUT",
      "Field 'tran_id' cannot exceed 30 characters unless it is a recognized legacy order identifier."
    );
  }

  return tranId;
}

function parseSuccessCallbackBody(body: unknown): ProcessPaymentSuccessInput {
  if (!isRecord(body)) {
    throw new PaymentServiceError(
      "PAYMENT_INVALID_INPUT",
      "Invalid payment callback data."
    );
  }

  // Only val_id and tran_id are read from the callback body. Amount,
  // currency, status, and any redirect URL from the callback are ignored.
  return {
    valId: parseRequiredString(body.val_id, "val_id", 120),
    tranId: parseTransactionId(body.tran_id),
  };
}

function parseTranIdCallbackBody(body: unknown): ProcessPaymentFailInput {
  if (!isRecord(body)) {
    throw new PaymentServiceError(
      "PAYMENT_INVALID_INPUT",
      "Invalid payment callback data."
    );
  }

  // Only tran_id is read from the fail/cancel callback body. Amount, currency,
  // status, card details, and any redirect URL from the callback are ignored.
  return {
    tranId: parseTransactionId(body.tran_id),
  };
}

function buildPaymentRedirectUrl(
  pathname: "/payment/success" | "/payment/fail" | "/payment/cancel",
  orderId: string
): string {
  const frontendOrigin = env.clientOrigins[0];

  if (!frontendOrigin) {
    throw new PaymentServiceError(
      "PAYMENT_CONFIGURATION_ERROR",
      "Frontend URL is not configured."
    );
  }

  let redirectUrl: URL;
  try {
    redirectUrl = new URL(pathname, frontendOrigin);
  } catch {
    throw new PaymentServiceError(
      "PAYMENT_CONFIGURATION_ERROR",
      "Frontend URL is not configured."
    );
  }

  redirectUrl.searchParams.set("orderId", orderId);
  return redirectUrl.toString();
}

const INVALID_PAYMENT_STATUS_FILTER_MESSAGE =
  "Query parameter 'status' must be one of: VALID, FAILED, CANCELLED.";

function parsePaymentStatusFilter(value: unknown): PaymentStatus | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new PaymentHttpError(400, INVALID_PAYMENT_STATUS_FILTER_MESSAGE);
  }

  const status = value.trim();
  if (!isPaymentStatus(status)) {
    throw new PaymentHttpError(400, INVALID_PAYMENT_STATUS_FILTER_MESSAGE);
  }

  return status;
}

export async function handlePaymentSuccess(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const input = parseSuccessCallbackBody(req.body);
    const result = await processPaymentSuccess(input);
    const redirectUrl = buildPaymentRedirectUrl(
      "/payment/success",
      String(result.order._id)
    );

    res.redirect(redirectUrl);
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function handlePaymentFail(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const input = parseTranIdCallbackBody(req.body);
    const result = await processPaymentFail(input);
    const redirectUrl = buildPaymentRedirectUrl(
      "/payment/fail",
      String(result.order._id)
    );

    res.redirect(redirectUrl);
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function handlePaymentCancel(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const input: ProcessPaymentCancelInput = parseTranIdCallbackBody(req.body);
    const result = await processPaymentCancel(input);
    const redirectUrl = buildPaymentRedirectUrl(
      "/payment/cancel",
      String(result.order._id)
    );

    res.redirect(redirectUrl);
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function handleGetMyPayments(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const auth = getRequestAuth(req);

    if (!auth) {
      throw new PaymentHttpError(401, "Authentication is required.");
    }

    // Buyer identity comes strictly from the authenticated token context.
    const payments = await getMyPaymentsService(auth.userId);

    res.status(200).json({
      success: true,
      message: "Payment history retrieved successfully.",
      data: payments,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function handleGetAdminPayments(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    // Only the optional status filter is accepted from the client.
    const status = parsePaymentStatusFilter(req.query.status);
    const result = await listPaymentsForAdmin({ status });

    res.status(200).json({
      success: true,
      message: "Payments retrieved successfully.",
      data: {
        payments: result.payments,
        totalValidRevenue: result.totalValidRevenue,
      },
    });
  } catch (error) {
    next(toHttpError(error));
  }
}
