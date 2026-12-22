import mongoose, { Types } from "mongoose";
import { BatchModel } from "../batch/batch.model.js";
import { CropModel, type Crop, type CropDocument } from "./crop.model.js";

export type CropServiceErrorCode =
  | "CROP_INVALID_ID"
  | "CROP_NOT_FOUND"
  | "CROP_IN_USE"
  | "CROP_DUPLICATE_NAME"
  | "CROP_DUPLICATE_SLUG"
  | "CROP_DUPLICATE"
  | "CROP_VALIDATION_ERROR"
  | "CROP_DATABASE_ERROR";

export class CropServiceError extends Error {
  readonly code: CropServiceErrorCode;
  readonly fieldErrors?: Record<string, string>;

  constructor(
    code: CropServiceErrorCode,
    message: string,
    fieldErrors?: Record<string, string>
  ) {
    super(message);
    this.name = "CropServiceError";
    this.code = code;

    if (fieldErrors) {
      this.fieldErrors = fieldErrors;
    }
  }
}

export type CreateCropInput = Pick<
  Crop,
  "name" | "slug" | "category" | "image"
> &
  Partial<
    Pick<
      Crop,
      | "varieties"
      | "originDistricts"
      | "seasons"
      | "description"
      | "isActive"
    >
  >;

export type UpdateCropInput = Partial<CreateCropInput>;

export interface GetCropsFilters {
  isActive?: boolean;
  category?: string;
}

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertValidCropId(id: string): void {
  if (typeof id !== "string" || !OBJECT_ID_PATTERN.test(id)) {
    throw new CropServiceError("CROP_INVALID_ID", "Invalid crop ID.");
  }
}

function notFoundError(): CropServiceError {
  return new CropServiceError("CROP_NOT_FOUND", "Crop not found.");
}

function pickMutableFields(
  input: UpdateCropInput
): UpdateCropInput {
  if (!isRecord(input)) {
    throw new CropServiceError(
      "CROP_VALIDATION_ERROR",
      "Invalid crop data."
    );
  }

  // Only these fields are writable. Immutable fields such as _id, createdAt,
  // and updatedAt, along with unknown fields, are intentionally ignored.
  const sanitized: UpdateCropInput = {};

  if (input.name !== undefined) sanitized.name = input.name;
  if (input.slug !== undefined) sanitized.slug = input.slug;
  if (input.category !== undefined) sanitized.category = input.category;
  if (input.varieties !== undefined) sanitized.varieties = input.varieties;
  if (input.originDistricts !== undefined) {
    sanitized.originDistricts = input.originDistricts;
  }
  if (input.seasons !== undefined) sanitized.seasons = input.seasons;
  if (input.image !== undefined) sanitized.image = input.image;
  if (input.description !== undefined) {
    sanitized.description = input.description;
  }
  if (input.isActive !== undefined) sanitized.isActive = input.isActive;

  return sanitized;
}

interface DuplicateKeyErrorLike {
  code?: number;
  keyPattern?: Record<string, unknown>;
  keyValue?: Record<string, unknown>;
  cause?: unknown;
}

function getDuplicateKeyError(
  error: unknown
): DuplicateKeyErrorLike | undefined {
  if (!isRecord(error)) {
    return undefined;
  }

  const candidate = error as DuplicateKeyErrorLike;
  if (candidate.code === 11000) {
    return candidate;
  }

  if (isRecord(candidate.cause)) {
    const cause = candidate.cause as DuplicateKeyErrorLike;
    if (cause.code === 11000) {
      return cause;
    }
  }

  return undefined;
}

function getDuplicateField(
  error: DuplicateKeyErrorLike
): "name" | "slug" | undefined {
  if (error.keyPattern && isRecord(error.keyPattern)) {
    if ("name" in error.keyPattern) return "name";
    if ("slug" in error.keyPattern) return "slug";
  }

  if (error.keyValue && isRecord(error.keyValue)) {
    if ("name" in error.keyValue) return "name";
    if ("slug" in error.keyValue) return "slug";
  }

  return undefined;
}

function normalizeCropError(error: unknown): CropServiceError {
  if (error instanceof CropServiceError) {
    return error;
  }

  const duplicateError = getDuplicateKeyError(error);
  if (duplicateError) {
    const field = getDuplicateField(duplicateError);

    if (field === "name") {
      return new CropServiceError(
        "CROP_DUPLICATE_NAME",
        "A crop with this name already exists."
      );
    }

    if (field === "slug") {
      return new CropServiceError(
        "CROP_DUPLICATE_SLUG",
        "A crop with this slug already exists."
      );
    }

    return new CropServiceError(
      "CROP_DUPLICATE",
      "A crop with the same unique value already exists."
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

    return new CropServiceError(
      "CROP_VALIDATION_ERROR",
      "Crop validation failed.",
      fieldErrors
    );
  }

  if (error instanceof mongoose.Error.DocumentNotFoundError) {
    return notFoundError();
  }

  return new CropServiceError(
    "CROP_DATABASE_ERROR",
    "Unable to complete the crop operation."
  );
}

export async function createCrop(
  input: CreateCropInput
): Promise<CropDocument> {
  const sanitizedInput = pickMutableFields(input);

  try {
    const crop = new CropModel(sanitizedInput);
    await crop.save();
    return crop;
  } catch (error) {
    throw normalizeCropError(error);
  }
}

export async function getAllCrops(
  filters: GetCropsFilters = {}
): Promise<CropDocument[]> {
  if (!isRecord(filters)) {
    throw new CropServiceError(
      "CROP_VALIDATION_ERROR",
      "Invalid crop filters."
    );
  }

  const query: Partial<Pick<Crop, "isActive" | "category">> = {};

  if (filters.isActive !== undefined) {
    if (typeof filters.isActive !== "boolean") {
      throw new CropServiceError(
        "CROP_VALIDATION_ERROR",
        "Active filter must be a boolean."
      );
    }
    query.isActive = filters.isActive;
  }

  if (filters.category !== undefined) {
    if (typeof filters.category !== "string") {
      throw new CropServiceError(
        "CROP_VALIDATION_ERROR",
        "Category filter must be a string."
      );
    }

    const category = filters.category.trim();
    if (category.length > 0) {
      query.category = category;
    }
  }

  try {
    return await CropModel.find(query).sort({ name: 1 }).exec();
  } catch (error) {
    throw normalizeCropError(error);
  }
}

export async function getCropById(id: string): Promise<CropDocument> {
  assertValidCropId(id);

  try {
    const crop = await CropModel.findById(id).exec();
    if (!crop) {
      throw notFoundError();
    }
    return crop;
  } catch (error) {
    throw normalizeCropError(error);
  }
}

export async function updateCrop(
  id: string,
  input: UpdateCropInput
): Promise<CropDocument> {
  assertValidCropId(id);

  const sanitizedInput = pickMutableFields(input);
  if (Object.keys(sanitizedInput).length === 0) {
    throw new CropServiceError(
      "CROP_VALIDATION_ERROR",
      "No valid fields were provided for update."
    );
  }

  try {
    const crop = await CropModel.findById(id).exec();
    if (!crop) {
      throw notFoundError();
    }

    crop.set(sanitizedInput);
    await crop.save();
    return crop;
  } catch (error) {
    throw normalizeCropError(error);
  }
}

export async function deleteCrop(id: string): Promise<CropDocument> {
  assertValidCropId(id);

  let session;
  try {
    session = await mongoose.connection.startSession();
  } catch (error) {
    throw normalizeCropError(error);
  }

  try {
    return await session.withTransaction(async () => {
      const crop = await CropModel.findById(id)
        .session(session)
        .select({ _id: 1 })
        .lean<{ _id: Types.ObjectId } | null>();

      if (!crop) {
        throw notFoundError();
      }

      const referencingBatch = await BatchModel.findOne({ cropId: crop._id })
        .session(session)
        .select({ _id: 1 })
        .lean<{ _id: Types.ObjectId } | null>();

      if (referencingBatch) {
        throw new CropServiceError(
          "CROP_IN_USE",
          "Cannot delete a crop that is in use by existing batches."
        );
      }

      const deleted = await CropModel.findByIdAndDelete(id)
        .session(session)
        .exec();
      if (!deleted) {
        throw notFoundError();
      }

      return deleted;
    });
  } catch (error) {
    throw normalizeCropError(error);
  } finally {
    await session.endSession();
  }
}
