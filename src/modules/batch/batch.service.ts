import mongoose, { Types, type QueryFilter } from "mongoose";
import { CropModel } from "../crop/crop.model.js";
import {
  createNotifications,
  type CreateNotificationInput,
} from "../notification/notification.service.js";
import { createStatusHistoryEntry } from "../order/order-history.js";
import {
  OrderModel,
  type OrderStatus,
  type PaymentStatus,
} from "../order/order.model.js";
import { PaymentModel } from "../payment/payment.model.js";
import {
  BATCH_STATUSES,
  BatchModel,
  type Batch,
  type BatchDocument,
  type BatchStatus,
} from "./batch.model.js";

export type BatchServiceErrorCode =
  | "BATCH_INVALID_ID"
  | "BATCH_NOT_FOUND"
  | "CROP_INVALID_ID"
  | "CROP_NOT_FOUND"
  | "CROP_INACTIVE"
  | "BATCH_NOT_OPEN"
  | "BATCH_INVALID_TRANSITION"
  | "BATCH_HAS_CONFIRMED_ORDERS"
  | "BATCH_VALIDATION_ERROR"
  | "BATCH_DATABASE_ERROR";

export class BatchServiceError extends Error {
  readonly code: BatchServiceErrorCode;
  readonly fieldErrors?: Record<string, string>;

  constructor(
    code: BatchServiceErrorCode,
    message: string,
    fieldErrors?: Record<string, string>
  ) {
    super(message);
    this.name = "BatchServiceError";
    this.code = code;

    if (fieldErrors) {
      this.fieldErrors = fieldErrors;
    }
  }
}

export interface CreateBatchInput {
  cropId: Types.ObjectId | string;
  title: string;
  description: string;
  image: string;
  district: string;
  harvestDate: Date | string;
  totalKg: number;
  pricePerKg: number;
  minOrderKg: number;
  deliveryCharge: number;
  operatorName: string;
  operatorEmail: string;
  farmName: string;
}

export interface UpdateBatchInput {
  title?: string;
  description?: string;
  image?: string;
  district?: string;
  harvestDate?: Date | string;
  totalKg?: number;
  pricePerKg?: number;
  minOrderKg?: number;
  deliveryCharge?: number;
}

export const BATCH_SORT_OPTIONS = [
  "price-asc",
  "price-desc",
  "harvest-soon",
] as const;

export type BatchSortOption = (typeof BATCH_SORT_OPTIONS)[number];

export interface GetBatchesFilters {
  search?: string;
  category?: string;
  district?: string;
  status?: BatchStatus;
  available?: boolean;
  sort?: BatchSortOption;
  page?: number;
  limit?: number;
}

export interface PaginatedBatchesResult {
  batches: BatchDocument[];
  total: number;
  page: number;
  totalPages: number;
  limit: number;
}

export interface BatchOrderDetail {
  _id: string;
  buyerName: string;
  buyerPhone: string;
  deliveryDistrict: string;
  deliveryAddress: string;
  quantityKg: number;
  totalAmount: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  createdAt: Date;
}

export interface BatchOrdersSummary {
  totalOrders: number;
  totalKgSold: number;
  remainingKg: number;
  revenue: number;
}

export interface BatchOrdersResult {
  orders: BatchOrderDetail[];
  summary: BatchOrdersSummary;
}

export interface HarvestCalendarResult {
  month: string;
  batches: BatchDocument[];
}

export interface AffectedOrderRecipient {
  _id: Types.ObjectId;
  buyerEmail: string;
}

interface CropLookupRecord {
  _id: Types.ObjectId;
  name: string;
  category: string;
  isActive: boolean;
}

interface BatchOrderRecord {
  _id: Types.ObjectId;
  buyerName: string;
  buyerPhone: string;
  deliveryDistrict: string;
  deliveryAddress: string;
  quantityKg: number;
  totalAmount: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  createdAt: Date;
}

interface BatchPaymentRevenueRecord {
  revenue?: unknown;
}

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 9;

const BATCH_SORT_MAP: Record<BatchSortOption, Record<string, 1 | -1>> = {
  "price-asc": { pricePerKg: 1, _id: -1 },
  "price-desc": { pricePerKg: -1, _id: -1 },
  "harvest-soon": { harvestDate: 1, _id: -1 },
};

const DEFAULT_BATCH_SORT: Record<string, 1 | -1> = { createdAt: -1, _id: -1 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBatchStatus(value: unknown): value is BatchStatus {
  return (
    typeof value === "string" &&
    (BATCH_STATUSES as readonly string[]).includes(value)
  );
}

const ALLOWED_BATCH_STATUS_TRANSITIONS: Record<BatchStatus, BatchStatus[]> = {
  open: ["dispatched", "cancelled"],
  dispatched: ["delivered"],
  delivered: [],
  cancelled: [],
};

function isAllowedBatchStatusTransition(
  from: BatchStatus,
  to: BatchStatus
): boolean {
  return ALLOWED_BATCH_STATUS_TRANSITIONS[from].includes(to);
}

function isBatchSortOption(value: unknown): value is BatchSortOption {
  return (
    typeof value === "string" &&
    (BATCH_SORT_OPTIONS as readonly string[]).includes(value)
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parsePositiveIntegerFilter(
  value: unknown,
  defaultValue: number,
  name: "page" | "limit"
): number {
  if (value === undefined) {
    return defaultValue;
  }

  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      `${name === "page" ? "Page" : "Limit"} filter must be a positive integer.`
    );
  }

  return value;
}

function assertValidBatchId(id: string): void {
  if (
    typeof id !== "string" ||
    !OBJECT_ID_PATTERN.test(id) ||
    !Types.ObjectId.isValid(id)
  ) {
    throw new BatchServiceError("BATCH_INVALID_ID", "Invalid batch ID.");
  }
}

function parseCropId(value: unknown): Types.ObjectId {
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

  throw new BatchServiceError("CROP_INVALID_ID", "Invalid crop ID.");
}

function parseFutureHarvestDate(value: unknown): Date {
  let parsed: Date | null = null;

  if (value instanceof Date) {
    parsed = value;
  } else if (typeof value === "string" && value.trim().length > 0) {
    parsed = new Date(value.trim());
  }

  if (
    !parsed ||
    Number.isNaN(parsed.getTime()) ||
    parsed.getTime() <= Date.now()
  ) {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      "Batch validation failed.",
      {
        harvestDate: "Harvest date must be a valid future date.",
      }
    );
  }

  return parsed;
}

function batchNotFoundError(): BatchServiceError {
  return new BatchServiceError("BATCH_NOT_FOUND", "Batch not found.");
}

function pickMutableFields(input: UpdateBatchInput): UpdateBatchInput {
  const value: unknown = input;
  if (!isRecord(value)) {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      "Invalid batch data."
    );
  }

  // Only these fields are writable on an open batch. Immutable fields such as
  // cropId, cropName, category, operatorEmail, operatorName, farmName,
  // availableKg, status, _id, and createdAt are intentionally ignored.
  const sanitized: UpdateBatchInput = {};

  if (input.title !== undefined) sanitized.title = input.title;
  if (input.description !== undefined) {
    sanitized.description = input.description;
  }
  if (input.image !== undefined) sanitized.image = input.image;
  if (input.district !== undefined) sanitized.district = input.district;
  if (input.harvestDate !== undefined) {
    sanitized.harvestDate = input.harvestDate;
  }
  if (input.totalKg !== undefined) sanitized.totalKg = input.totalKg;
  if (input.pricePerKg !== undefined) sanitized.pricePerKg = input.pricePerKg;
  if (input.minOrderKg !== undefined) sanitized.minOrderKg = input.minOrderKg;
  if (input.deliveryCharge !== undefined) {
    sanitized.deliveryCharge = input.deliveryCharge;
  }

  return sanitized;
}

function normalizeBatchError(error: unknown): BatchServiceError {
  if (error instanceof BatchServiceError) {
    return error;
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

    return new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      "Batch validation failed.",
      fieldErrors
    );
  }

  if (error instanceof mongoose.Error.DocumentNotFoundError) {
    return batchNotFoundError();
  }

  return new BatchServiceError(
    "BATCH_DATABASE_ERROR",
    "Unable to complete the batch operation."
  );
}

export async function createBatch(
  input: CreateBatchInput
): Promise<BatchDocument> {
  if (!isRecord(input)) {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      "Invalid batch data."
    );
  }

  const cropId = parseCropId(input.cropId);
  const harvestDate = parseFutureHarvestDate(input.harvestDate);

  try {
    const crop = await CropModel.findById(cropId)
      .select({ _id: 1, name: 1, category: 1, isActive: 1 })
      .lean<CropLookupRecord | null>();

    if (!crop) {
      throw new BatchServiceError("CROP_NOT_FOUND", "Crop not found.");
    }

    if (crop.isActive !== true) {
      throw new BatchServiceError(
        "CROP_INACTIVE",
        "Cannot create a batch for an inactive crop."
      );
    }

    // Always copy cropName and category from the authoritative Crop document.
    // Status defaults to "open" and availableKg defaults to totalKg in the schema.
    const batch = new BatchModel({
      cropId: crop._id,
      cropName: crop.name,
      category: crop.category,
      title: input.title,
      description: input.description,
      image: input.image,
      district: input.district,
      harvestDate,
      totalKg: input.totalKg,
      pricePerKg: input.pricePerKg,
      minOrderKg: input.minOrderKg,
      deliveryCharge: input.deliveryCharge,
      operatorName: input.operatorName,
      operatorEmail: input.operatorEmail,
      farmName: input.farmName,
    });

    await batch.save();
    return batch;
  } catch (error) {
    throw normalizeBatchError(error);
  }
}

export async function getAllBatches(
  filters: GetBatchesFilters = {}
): Promise<PaginatedBatchesResult> {
  if (!isRecord(filters)) {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      "Invalid batch filters."
    );
  }

  const query: QueryFilter<Batch> = {};

  if (filters.search !== undefined) {
    if (typeof filters.search !== "string") {
      throw new BatchServiceError(
        "BATCH_VALIDATION_ERROR",
        "Search filter must be a string."
      );
    }

    const search = filters.search.trim();
    if (search.length > 0) {
      const pattern = new RegExp(escapeRegExp(search), "i");
      query.$or = [{ title: pattern }, { cropName: pattern }];
    }
  }

  if (filters.category !== undefined) {
    if (typeof filters.category !== "string") {
      throw new BatchServiceError(
        "BATCH_VALIDATION_ERROR",
        "Category filter must be a string."
      );
    }

    const category = filters.category.trim();
    if (category.length > 0) {
      query.category = category;
    }
  }

  if (filters.district !== undefined) {
    if (typeof filters.district !== "string") {
      throw new BatchServiceError(
        "BATCH_VALIDATION_ERROR",
        "District filter must be a string."
      );
    }

    const district = filters.district.trim();
    if (district.length > 0) {
      query.district = district;
    }
  }

  if (filters.status !== undefined) {
    if (!isBatchStatus(filters.status)) {
      throw new BatchServiceError(
        "BATCH_VALIDATION_ERROR",
        `Status filter must be one of: ${BATCH_STATUSES.join(", ")}.`
      );
    }

    query.status = filters.status;
  } else {
    // Public listing returns open batches (including sold-out batches).
    query.status = "open";
  }

  if (filters.available !== undefined) {
    if (typeof filters.available !== "boolean") {
      throw new BatchServiceError(
        "BATCH_VALIDATION_ERROR",
        "Available filter must be a boolean."
      );
    }

    if (filters.available) {
      query.availableKg = { $gt: 0 };
    }
  }

  let sortSpec: Record<string, 1 | -1> = DEFAULT_BATCH_SORT;
  if (filters.sort !== undefined) {
    if (!isBatchSortOption(filters.sort)) {
      throw new BatchServiceError(
        "BATCH_VALIDATION_ERROR",
        `Sort filter must be one of: ${BATCH_SORT_OPTIONS.join(", ")}.`
      );
    }

    sortSpec = BATCH_SORT_MAP[filters.sort];
  }

  const page = parsePositiveIntegerFilter(filters.page, DEFAULT_PAGE, "page");
  const limit = parsePositiveIntegerFilter(
    filters.limit,
    DEFAULT_LIMIT,
    "limit"
  );
  const skip = (page - 1) * limit;

  try {
    const [batches, total] = await Promise.all([
      BatchModel.find(query).sort(sortSpec).skip(skip).limit(limit).exec(),
      BatchModel.countDocuments(query).exec(),
    ]);

    const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

    return {
      batches,
      total,
      page,
      totalPages,
      limit,
    };
  } catch (error) {
    throw normalizeBatchError(error);
  }
}

const CALENDAR_MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

function resolveCalendarMonth(month: string | undefined): {
  monthKey: string;
  start: Date;
  end: Date;
} {
  let monthKey: string;

  if (month === undefined) {
    const now = new Date();
    monthKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  } else if (typeof month === "string" && CALENDAR_MONTH_PATTERN.test(month.trim())) {
    monthKey = month.trim();
  } else {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      "Query parameter 'month' must use the YYYY-MM format."
    );
  }

  const match = CALENDAR_MONTH_PATTERN.exec(monthKey);
  if (!match) {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      "Query parameter 'month' must use the YYYY-MM format."
    );
  }

  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  if (year < 2000 || year > 2100) {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      "Query parameter 'month' must be between 2000-01 and 2100-12."
    );
  }

  return {
    monthKey,
    start: new Date(Date.UTC(year, monthIndex, 1)),
    end: new Date(Date.UTC(year, monthIndex + 1, 1)),
  };
}

export async function getHarvestCalendar(
  month?: string
): Promise<HarvestCalendarResult> {
  const { monthKey, start, end } = resolveCalendarMonth(month);
  const now = new Date();
  const rangeStart = start.getTime() > now.getTime() ? start : now;

  if (rangeStart.getTime() >= end.getTime()) {
    return {
      month: monthKey,
      batches: [],
    };
  }

  try {
    const batches = await BatchModel.find({
      status: "open",
      harvestDate: { $gte: rangeStart, $lt: end },
    })
      .sort({ harvestDate: 1, _id: 1 })
      .exec();

    return {
      month: monthKey,
      batches,
    };
  } catch (error) {
    throw normalizeBatchError(error);
  }
}

export async function getBatchById(id: string): Promise<BatchDocument> {
  assertValidBatchId(id);

  try {
    const batch = await BatchModel.findById(id).exec();
    if (!batch) {
      throw batchNotFoundError();
    }

    return batch;
  } catch (error) {
    throw normalizeBatchError(error);
  }
}

export async function updateBatch(
  id: string,
  input: UpdateBatchInput
): Promise<BatchDocument> {
  assertValidBatchId(id);

  const sanitizedInput = pickMutableFields(input);
  if (Object.keys(sanitizedInput).length === 0) {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      "No valid fields were provided for update."
    );
  }

  if (sanitizedInput.harvestDate !== undefined) {
    sanitizedInput.harvestDate = parseFutureHarvestDate(
      sanitizedInput.harvestDate
    );
  }

  try {
    const batch = await BatchModel.findById(id).exec();
    if (!batch) {
      throw batchNotFoundError();
    }

    if (batch.status !== "open") {
      throw new BatchServiceError(
        "BATCH_NOT_OPEN",
        "Only open batches can be updated."
      );
    }

    if (sanitizedInput.totalKg !== undefined) {
      if (
        typeof sanitizedInput.totalKg !== "number" ||
        !Number.isFinite(sanitizedInput.totalKg) ||
        sanitizedInput.totalKg <= 0
      ) {
        throw new BatchServiceError(
          "BATCH_VALIDATION_ERROR",
          "Batch validation failed.",
          {
            totalKg: "Total quantity (kg) must be a positive number.",
          }
        );
      }

      const soldKg = Math.max(0, batch.totalKg - batch.availableKg);
      if (sanitizedInput.totalKg < soldKg) {
        throw new BatchServiceError(
          "BATCH_VALIDATION_ERROR",
          "Batch validation failed.",
          {
            totalKg:
              "Total quantity (kg) cannot be less than the quantity already sold.",
          }
        );
      }

      // Preserve the quantity already sold when totalKg changes.
      batch.set({
        ...sanitizedInput,
        availableKg: sanitizedInput.totalKg - soldKg,
      });
    } else {
      batch.set(sanitizedInput);
    }

    await batch.save();
    return batch;
  } catch (error) {
    throw normalizeBatchError(error);
  }
}

export async function updateBatchStatus(
  id: string,
  targetStatus: BatchStatus
): Promise<BatchDocument> {
  assertValidBatchId(id);

  if (!isBatchStatus(targetStatus)) {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      `Status must be one of: ${BATCH_STATUSES.join(", ")}.`
    );
  }

  let session;
  try {
    session = await mongoose.connection.startSession();
  } catch (error) {
    throw normalizeBatchError(error);
  }

  const pendingNotifications: CreateNotificationInput[] = [];

  try {
    const updated = await session.withTransaction(async () => {
      const batch = await BatchModel.findById(id).session(session).exec();
      if (!batch) {
        throw batchNotFoundError();
      }

      const currentStatus = batch.status;
      if (!isAllowedBatchStatusTransition(currentStatus, targetStatus)) {
        throw new BatchServiceError(
          "BATCH_INVALID_TRANSITION",
          `Cannot change batch status from '${currentStatus}' to '${targetStatus}'.`
        );
      }

      const updated = await BatchModel.findOneAndUpdate(
        { _id: batch._id, status: currentStatus },
        { $set: { status: targetStatus } },
        { new: true, runValidators: true, session }
      ).exec();

      if (!updated) {
        throw new BatchServiceError(
          "BATCH_INVALID_TRANSITION",
          "Batch status changed concurrently. Please refresh and try again."
        );
      }

      if (currentStatus === "open" && targetStatus === "dispatched") {
        const recipients = await OrderModel.find({
          batchId: batch._id,
          status: "confirmed",
        })
          .session(session)
          .select({ _id: 1, buyerEmail: 1 })
          .lean<AffectedOrderRecipient[]>();

        await OrderModel.updateMany(
          { batchId: batch._id, status: "confirmed" },
          {
            $set: { status: "dispatched" },
            $push: {
              statusHistory: createStatusHistoryEntry(
                "dispatched",
                "Order dispatched by operator."
              ),
            },
          },
          { session }
        ).exec();

        for (const order of recipients) {
          pendingNotifications.push({
            userEmail: order.buyerEmail,
            type: "order_dispatched",
            title: "Order dispatched",
            message: `Your order for ${batch.cropName} has been dispatched.`,
            orderId: order._id,
            batchId: batch._id,
          });
        }
      } else if (currentStatus === "open" && targetStatus === "cancelled") {
        const recipients = await OrderModel.find({
          batchId: batch._id,
          status: "confirmed",
        })
          .session(session)
          .select({ _id: 1, buyerEmail: 1 })
          .lean<AffectedOrderRecipient[]>();

        await OrderModel.updateMany(
          { batchId: batch._id, status: "confirmed" },
          {
            $set: {
              status: "cancelled",
              paymentStatus: "refund_pending",
            },
            $push: {
              statusHistory: createStatusHistoryEntry(
                "cancelled",
                "Batch cancelled by operator. Refund pending."
              ),
            },
          },
          { session }
        ).exec();

        for (const order of recipients) {
          pendingNotifications.push({
            userEmail: order.buyerEmail,
            type: "order_cancelled",
            title: "Order cancelled",
            message: `The harvest batch for ${batch.cropName} was cancelled. Your payment refund is pending.`,
            orderId: order._id,
            batchId: batch._id,
          });
        }
      } else if (
        currentStatus === "dispatched" &&
        targetStatus === "delivered"
      ) {
        const recipients = await OrderModel.find({
          batchId: batch._id,
          status: "dispatched",
        })
          .session(session)
          .select({ _id: 1, buyerEmail: 1 })
          .lean<AffectedOrderRecipient[]>();

        await OrderModel.updateMany(
          { batchId: batch._id, status: "dispatched" },
          {
            $set: { status: "delivered" },
            $push: {
              statusHistory: createStatusHistoryEntry(
                "delivered",
                "Order delivered."
              ),
            },
          },
          { session }
        ).exec();

        for (const order of recipients) {
          pendingNotifications.push({
            userEmail: order.buyerEmail,
            type: "order_delivered",
            title: "Order delivered",
            message: `Your order for ${batch.cropName} has been delivered. Enjoy your harvest!`,
            orderId: order._id,
            batchId: batch._id,
          });
        }
      }

      return updated;
    });

    await createNotifications(pendingNotifications);
    return updated;
  } catch (error) {
    throw normalizeBatchError(error);
  } finally {
    await session.endSession();
  }
}

export async function getBatchOrders(
  batch: BatchDocument
): Promise<BatchOrdersResult> {
  try {
    const [orderRecords, paymentSummary] = await Promise.all([
      OrderModel.find({ batchId: batch._id })
        .select({
          _id: 1,
          buyerName: 1,
          buyerPhone: 1,
          deliveryDistrict: 1,
          deliveryAddress: 1,
          quantityKg: 1,
          totalAmount: 1,
          status: 1,
          paymentStatus: 1,
          createdAt: 1,
        })
        .sort({ createdAt: -1, _id: -1 })
        .lean<BatchOrderRecord[]>(),
      PaymentModel.aggregate<BatchPaymentRevenueRecord>([
        {
          $match: {
            batchId: batch._id,
            status: "VALID",
          },
        },
        {
          $group: {
            _id: null,
            revenue: { $sum: "$amount" },
          },
        },
      ]),
    ]);

    const orders: BatchOrderDetail[] = orderRecords.map((order) => ({
      _id: order._id.toHexString(),
      buyerName: order.buyerName,
      buyerPhone: order.buyerPhone,
      deliveryDistrict: order.deliveryDistrict,
      deliveryAddress: order.deliveryAddress,
      quantityKg: order.quantityKg,
      totalAmount: order.totalAmount,
      status: order.status,
      paymentStatus: order.paymentStatus,
      createdAt: order.createdAt,
    }));

    const totalKgSold = orderRecords.reduce((total, order) => {
      if (
        order.paymentStatus === "paid" &&
        typeof order.quantityKg === "number" &&
        Number.isFinite(order.quantityKg)
      ) {
        return total + order.quantityKg;
      }

      return total;
    }, 0);

    const revenueValue = paymentSummary[0]?.revenue;
    const revenue =
      typeof revenueValue === "number" && Number.isFinite(revenueValue)
        ? revenueValue
        : 0;

    return {
      orders,
      summary: {
        totalOrders: orderRecords.length,
        totalKgSold,
        remainingKg: batch.availableKg,
        revenue,
      },
    };
  } catch (error) {
    throw normalizeBatchError(error);
  }
}

export async function deleteBatch(id: string): Promise<BatchDocument> {
  assertValidBatchId(id);

  let session;
  try {
    session = await mongoose.connection.startSession();
  } catch (error) {
    throw normalizeBatchError(error);
  }

  try {
    return await session.withTransaction(async () => {
      const batch = await BatchModel.findById(id).session(session).exec();
      if (!batch) {
        throw batchNotFoundError();
      }

      if (batch.status !== "open") {
        throw new BatchServiceError(
          "BATCH_NOT_OPEN",
          "Only open batches can be deleted."
        );
      }

      // Confirmed orders represent paid, active sales and must always block
      // deletion. The check and delete share a transaction so a concurrent
      // payment confirmation cannot slip in between them.
      const confirmedOrder = await OrderModel.findOne({
        batchId: batch._id,
        status: "confirmed",
      })
        .session(session)
        .select({ _id: 1 })
        .lean<{ _id: Types.ObjectId } | null>();

      if (confirmedOrder) {
        throw new BatchServiceError(
          "BATCH_HAS_CONFIRMED_ORDERS",
          "Cannot delete a batch that has confirmed orders."
        );
      }

      const deleted = await BatchModel.findOneAndDelete({
        _id: batch._id,
        status: "open",
      })
        .session(session)
        .exec();

      if (!deleted) {
        throw new BatchServiceError(
          "BATCH_NOT_OPEN",
          "Only open batches can be deleted."
        );
      }

      return deleted;
    });
  } catch (error) {
    throw normalizeBatchError(error);
  } finally {
    await session.endSession();
  }
}
