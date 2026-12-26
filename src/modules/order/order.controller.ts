import type { NextFunction, Request, Response } from "express";
import {
  OrderServiceError,
  cancelOrder as cancelOrderService,
  createOrder as createOrderService,
  getMyOrders as getMyOrdersService,
  getOrderById as getOrderByIdService,
  payOrder as payOrderService,
  type CreateOrderInput,
  type GetMyOrdersFilters,
  type OrderServiceErrorCode,
} from "./order.service.js";
import { getRequestAuth } from "../../types/express.js";

const ORDER_ERROR_STATUS: Record<OrderServiceErrorCode, number> = {
  BATCH_INVALID_ID: 400,
  BATCH_NOT_FOUND: 404,
  BATCH_NOT_OPEN: 409,
  BATCH_HARVEST_PASSED: 409,
  USER_INVALID_ID: 401,
  USER_NOT_FOUND: 401,
  ORDER_INVALID_ID: 400,
  ORDER_NOT_FOUND: 404,
  ORDER_NOT_CANCELLABLE: 409,
  ORDER_NOT_PAYABLE: 409,
  ORDER_INSUFFICIENT_STOCK: 409,
  ORDER_DUPLICATE_TRAN_ID: 409,
  ORDER_VALIDATION_ERROR: 400,
  ORDER_PAYMENT_CONFIGURATION_ERROR: 500,
  ORDER_PAYMENT_INITIALIZATION_FAILED: 502,
  ORDER_DATABASE_ERROR: 500,
};

class OrderHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "OrderHttpError";
    this.status = status;
  }
}

function toHttpError(error: unknown): OrderHttpError {
  if (error instanceof OrderHttpError) {
    return error;
  }

  if (error instanceof OrderServiceError) {
    const status = ORDER_ERROR_STATUS[error.code] ?? 500;
    const message =
      status >= 500 ? "Internal server error." : error.message;

    return new OrderHttpError(status, message);
  }

  // Never expose raw database errors, stack traces, or internal details.
  return new OrderHttpError(500, "Internal server error.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRequiredString(value: unknown, fieldName: string): string {
  if (typeof value !== "string") {
    throw new OrderServiceError(
      "ORDER_VALIDATION_ERROR",
      `Field '${fieldName}' must be a non-empty string.`
    );
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new OrderServiceError(
      "ORDER_VALIDATION_ERROR",
      `Field '${fieldName}' is required.`
    );
  }

  return trimmed;
}

function parseCreateOrderInput(body: unknown): CreateOrderInput {
  if (!isRecord(body)) {
    throw new OrderHttpError(400, "Invalid order data.");
  }

  const batchId = parseRequiredString(body.batchId, "batchId");

  if (
    typeof body.quantityKg !== "number" ||
    !Number.isInteger(body.quantityKg) ||
    body.quantityKg <= 0
  ) {
    throw new OrderServiceError(
      "ORDER_VALIDATION_ERROR",
      "Quantity (kg) must be a positive whole number."
    );
  }

  const buyerPhone = parseRequiredString(body.buyerPhone, "buyerPhone");
  const deliveryAddress = parseRequiredString(
    body.deliveryAddress,
    "deliveryAddress"
  );
  const deliveryDistrict = parseRequiredString(
    body.deliveryDistrict,
    "deliveryDistrict"
  );

  if (deliveryDistrict.length < 2) {
    throw new OrderServiceError(
      "ORDER_VALIDATION_ERROR",
      "Delivery district must be at least 2 characters."
    );
  }

  // Forward only client-owned checkout fields. Buyer identity, batch snapshot,
  // pricing, totalAmount, tranId, status, and paymentStatus are ignored here
  // and computed strictly by the service from authoritative DB records.
  return {
    batchId,
    quantityKg: body.quantityKg,
    buyerPhone,
    deliveryAddress,
    deliveryDistrict,
  };
}

function parseGetMyOrdersFilters(req: Request): GetMyOrdersFilters {
  const status = req.query.status;

  if (status === undefined) {
    return {};
  }

  if (typeof status !== "string") {
    throw new OrderServiceError(
      "ORDER_VALIDATION_ERROR",
      "Query parameter 'status' must be a single string."
    );
  }

  // The service validates the status value against the allowed order statuses.
  return { status: status.trim() as GetMyOrdersFilters["status"] };
}

function getOrderIdParam(req: Request): string {
  const id = req.params.id;

  if (typeof id !== "string") {
    throw new OrderHttpError(400, "Invalid order ID.");
  }

  return id;
}

export async function createOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const auth = getRequestAuth(req);

    if (!auth) {
      throw new OrderHttpError(401, "Authentication is required.");
    }

    const input = parseCreateOrderInput(req.body);
    const { order, GatewayPageURL } = await createOrderService(
      auth.userId,
      input
    );

    res.status(201).json({
      success: true,
      message: "Order created successfully.",
      data: {
        order,
        GatewayPageURL,
      },
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function getMyOrders(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const auth = getRequestAuth(req);

    if (!auth) {
      throw new OrderHttpError(401, "Authentication is required.");
    }

    // Buyer identity comes strictly from the authenticated token context.
    const filters = parseGetMyOrdersFilters(req);
    const orders = await getMyOrdersService(auth.userId, filters);

    res.status(200).json({
      success: true,
      message: "Orders retrieved successfully.",
      data: orders,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function getOrderById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const auth = getRequestAuth(req);

    if (!auth) {
      throw new OrderHttpError(401, "Authentication is required.");
    }

    // Ownership is enforced in the service using authenticatedUserId.
    const order = await getOrderByIdService(
      auth.userId,
      getOrderIdParam(req)
    );

    res.status(200).json({
      success: true,
      message: "Order retrieved successfully.",
      data: order,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function payOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const auth = getRequestAuth(req);

    if (!auth) {
      throw new OrderHttpError(401, "Authentication is required.");
    }

    const { order, GatewayPageURL } = await payOrderService(
      auth.userId,
      getOrderIdParam(req)
    );

    res.status(200).json({
      success: true,
      message: "Payment initialized successfully.",
      data: {
        order,
        GatewayPageURL,
      },
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function cancelOrder(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const auth = getRequestAuth(req);

    if (!auth) {
      throw new OrderHttpError(401, "Authentication is required.");
    }

    const order = await cancelOrderService(auth.userId, getOrderIdParam(req));

    res.status(200).json({
      success: true,
      message: "Order cancelled successfully.",
      data: order,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}
