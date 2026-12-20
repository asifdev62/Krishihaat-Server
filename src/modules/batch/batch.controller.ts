import type { NextFunction, Request, Response } from "express";
import { Types } from "mongoose";
import { UserModel } from "../user/user.model.js";
import {
  BATCH_SORT_OPTIONS,
  BatchServiceError,
  createBatch as createBatchService,
  deleteBatch as deleteBatchService,
  getAllBatches as getAllBatchesService,
  getBatchById as getBatchByIdService,
  updateBatch as updateBatchService,
  type BatchServiceErrorCode,
  type BatchSortOption,
  type CreateBatchInput,
  type GetBatchesFilters,
  type UpdateBatchInput,
} from "./batch.service.js";

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

const BATCH_ERROR_STATUS: Record<BatchServiceErrorCode, number> = {
  BATCH_INVALID_ID: 400,
  BATCH_NOT_FOUND: 404,
  CROP_INVALID_ID: 400,
  CROP_NOT_FOUND: 404,
  CROP_INACTIVE: 400,
  BATCH_NOT_OPEN: 409,
  BATCH_VALIDATION_ERROR: 400,
  BATCH_DATABASE_ERROR: 500,
};

class BatchHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "BatchHttpError";
    this.status = status;
  }
}

interface OperatorDbRecord {
  _id: Types.ObjectId;
  name?: unknown;
  email?: unknown;
  role?: unknown;
  isVerified?: unknown;
  farmName?: unknown;
}

interface VerifiedOperatorIdentity {
  email: string;
  name?: string;
  farmName?: string;
}

function toHttpError(error: unknown): BatchHttpError {
  if (error instanceof BatchHttpError) {
    return error;
  }

  if (error instanceof BatchServiceError) {
    const status = BATCH_ERROR_STATUS[error.code] ?? 500;
    const message =
      status >= 500 ? "Internal server error." : error.message;

    return new BatchHttpError(status, message);
  }

  // Never expose raw database errors, stack traces, or internal details.
  return new BatchHttpError(500, "Internal server error.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const POSITIVE_INTEGER_PATTERN = /^[1-9]\d*$/;

function isBatchSortOption(value: unknown): value is BatchSortOption {
  return (
    typeof value === "string" &&
    (BATCH_SORT_OPTIONS as readonly string[]).includes(value)
  );
}

function getNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseStringFilter(
  value: unknown,
  paramName: string
): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      `Query parameter '${paramName}' must be a single string.`
    );
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseSortFilter(value: unknown): BatchSortOption | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      `Query parameter 'sort' must be one of: ${BATCH_SORT_OPTIONS.join(", ")}.`
    );
  }

  const normalized = value.trim();

  if (!isBatchSortOption(normalized)) {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      `Query parameter 'sort' must be one of: ${BATCH_SORT_OPTIONS.join(", ")}.`
    );
  }

  return normalized;
}

function parsePositiveIntegerQuery(
  value: unknown,
  paramName: "page" | "limit"
): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      `Query parameter '${paramName}' must be a positive integer.`
    );
  }

  const trimmed = value.trim();
  if (!POSITIVE_INTEGER_PATTERN.test(trimmed)) {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      `Query parameter '${paramName}' must be a positive integer.`
    );
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      `Query parameter '${paramName}' must be a positive integer.`
    );
  }

  return parsed;
}

function parseAvailableFilter(value: unknown): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new BatchServiceError(
      "BATCH_VALIDATION_ERROR",
      "Query parameter 'available' must be either 'true' or 'false'."
    );
  }

  const normalized = value.trim().toLowerCase();

  if (normalized === "true") {
    return true;
  }

  if (normalized === "false") {
    return false;
  }

  throw new BatchServiceError(
    "BATCH_VALIDATION_ERROR",
    "Query parameter 'available' must be either 'true' or 'false'."
  );
}

function getBatchIdParam(req: Request): string {
  const id = req.params.id;

  if (typeof id !== "string") {
    throw new BatchHttpError(400, "Invalid batch ID.");
  }

  return id;
}

async function resolveVerifiedOperator(
  req: Request
): Promise<VerifiedOperatorIdentity> {
  const auth = req.auth;

  if (!auth) {
    throw new BatchHttpError(401, "Authentication is required.");
  }

  if (auth.role !== "operator" || auth.isVerified !== true) {
    throw new BatchHttpError(
      403,
      "Only verified operators can perform this action."
    );
  }

  if (
    !OBJECT_ID_PATTERN.test(auth.userId) ||
    !Types.ObjectId.isValid(auth.userId)
  ) {
    throw new BatchHttpError(401, "Authentication failed.");
  }

  const operator = await UserModel.findById(new Types.ObjectId(auth.userId))
    .select({
      _id: 1,
      name: 1,
      email: 1,
      role: 1,
      isVerified: 1,
      farmName: 1,
    })
    .lean<OperatorDbRecord | null>();

  if (!operator) {
    throw new BatchHttpError(401, "Authentication failed.");
  }

  if (operator.role !== "operator" || operator.isVerified !== true) {
    throw new BatchHttpError(
      403,
      "Only verified operators can perform this action."
    );
  }

  const email = getNonEmptyString(operator.email)?.toLowerCase();
  if (!email) {
    throw new BatchHttpError(
      400,
      "Operator account is missing a valid email address."
    );
  }

  return {
    email,
    name: getNonEmptyString(operator.name),
    farmName: getNonEmptyString(operator.farmName),
  };
}

function buildCreateBatchInput(
  body: unknown,
  operator: VerifiedOperatorIdentity
): CreateBatchInput {
  if (!isRecord(body)) {
    throw new BatchHttpError(400, "Invalid batch data.");
  }

  if (!operator.name) {
    throw new BatchHttpError(
      400,
      "Operator account is missing a valid name."
    );
  }

  if (!operator.farmName) {
    throw new BatchHttpError(
      400,
      "Operator account is missing a valid farm name."
    );
  }

  // Operator identity and farmName are derived strictly from the database user.
  // cropName, category, availableKg, and status are intentionally ignored.
  return {
    cropId: body.cropId,
    title: body.title,
    description: body.description,
    image: body.image,
    district: body.district,
    harvestDate: body.harvestDate,
    totalKg: body.totalKg,
    pricePerKg: body.pricePerKg,
    minOrderKg: body.minOrderKg,
    deliveryCharge: body.deliveryCharge,
    operatorName: operator.name,
    operatorEmail: operator.email,
    farmName: operator.farmName,
  } as CreateBatchInput;
}

function buildUpdateBatchInput(body: unknown): UpdateBatchInput {
  if (!isRecord(body)) {
    throw new BatchHttpError(400, "Invalid batch data.");
  }

  // Forward only mutable fields. Ownership and immutable fields are ignored.
  const input: Record<string, unknown> = {};

  if (body.title !== undefined) input.title = body.title;
  if (body.description !== undefined) input.description = body.description;
  if (body.image !== undefined) input.image = body.image;
  if (body.district !== undefined) input.district = body.district;
  if (body.harvestDate !== undefined) input.harvestDate = body.harvestDate;
  if (body.totalKg !== undefined) input.totalKg = body.totalKg;
  if (body.pricePerKg !== undefined) input.pricePerKg = body.pricePerKg;
  if (body.minOrderKg !== undefined) input.minOrderKg = body.minOrderKg;
  if (body.deliveryCharge !== undefined) {
    input.deliveryCharge = body.deliveryCharge;
  }

  return input as UpdateBatchInput;
}

function assertBatchOwnership(
  batchOperatorEmail: string,
  authenticatedEmail: string
): void {
  if (batchOperatorEmail.trim().toLowerCase() !== authenticatedEmail) {
    throw new BatchHttpError(
      403,
      "You do not have permission to modify this batch."
    );
  }
}

export async function createBatch(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const operator = await resolveVerifiedOperator(req);
    const input = buildCreateBatchInput(req.body, operator);
    const batch = await createBatchService(input);

    res.status(201).json({
      success: true,
      message: "Batch created successfully.",
      data: batch,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function getAllBatches(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const filters: GetBatchesFilters = {
      search: parseStringFilter(req.query.search, "search"),
      category: parseStringFilter(req.query.category, "category"),
      district: parseStringFilter(req.query.district, "district"),
      // Public listing always returns open batches regardless of query input.
      status: "open",
      available: parseAvailableFilter(req.query.available),
      sort: parseSortFilter(req.query.sort),
      page: parsePositiveIntegerQuery(req.query.page, "page"),
      limit: parsePositiveIntegerQuery(req.query.limit, "limit"),
    };

    const result = await getAllBatchesService(filters);

    res.status(200).json({
      success: true,
      message: "Batches retrieved successfully.",
      data: result,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function getBatchById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const batch = await getBatchByIdService(getBatchIdParam(req));

    res.status(200).json({
      success: true,
      message: "Batch retrieved successfully.",
      data: batch,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function updateBatch(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const operator = await resolveVerifiedOperator(req);
    const batchId = getBatchIdParam(req);
    const existing = await getBatchByIdService(batchId);

    assertBatchOwnership(existing.operatorEmail, operator.email);

    const input = buildUpdateBatchInput(req.body);
    const batch = await updateBatchService(batchId, input);

    res.status(200).json({
      success: true,
      message: "Batch updated successfully.",
      data: batch,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function deleteBatch(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const operator = await resolveVerifiedOperator(req);
    const batchId = getBatchIdParam(req);
    const existing = await getBatchByIdService(batchId);

    assertBatchOwnership(existing.operatorEmail, operator.email);

    const batch = await deleteBatchService(batchId);

    res.status(200).json({
      success: true,
      message: "Batch deleted successfully.",
      data: batch,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}
