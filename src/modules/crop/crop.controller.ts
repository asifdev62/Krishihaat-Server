import type { NextFunction, Request, Response } from "express";
import {
  CropServiceError,
  createCrop as createCropService,
  deleteCrop as deleteCropService,
  getAllCrops as getAllCropsService,
  getCropById as getCropByIdService,
  updateCrop as updateCropService,
  type CropServiceErrorCode,
  type GetCropsFilters,
} from "./crop.service.js";

const CROP_ERROR_STATUS: Record<CropServiceErrorCode, number> = {
  CROP_INVALID_ID: 400,
  CROP_NOT_FOUND: 404,
  CROP_IN_USE: 409,
  CROP_DUPLICATE_NAME: 409,
  CROP_DUPLICATE_SLUG: 409,
  CROP_DUPLICATE: 409,
  CROP_VALIDATION_ERROR: 400,
  CROP_DATABASE_ERROR: 500,
};

class CropHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "CropHttpError";
    this.status = status;
  }
}

function toHttpError(error: unknown): CropHttpError {
  if (error instanceof CropHttpError) {
    return error;
  }

  if (error instanceof CropServiceError) {
    const status = CROP_ERROR_STATUS[error.code] ?? 500;
    const message =
      status >= 500 ? "Internal server error." : error.message;

    return new CropHttpError(status, message);
  }

  // Never expose raw database errors, stack traces, or internal details.
  return new CropHttpError(500, "Internal server error.");
}

function parseIsActiveFilter(value: unknown): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new CropHttpError(
      400,
      "Query parameter 'isActive' must be either 'true' or 'false'."
    );
  }

  const normalized = value.trim().toLowerCase();
  if (normalized === "true") {
    return true;
  }

  if (normalized === "false") {
    return false;
  }

  throw new CropHttpError(
    400,
    "Query parameter 'isActive' must be either 'true' or 'false'."
  );
}

function parseCategoryFilter(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new CropHttpError(
      400,
      "Query parameter 'category' must be a single string."
    );
  }

  return value;
}

function getCropIdParam(req: Request): string {
  const id = req.params.id;

  if (typeof id !== "string") {
    throw new CropHttpError(400, "Invalid crop ID.");
  }

  return id;
}

export async function createCrop(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const crop = await createCropService(req.body);

    res.status(201).json({
      success: true,
      message: "Crop created successfully.",
      data: crop,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function getAllCrops(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const filters: GetCropsFilters = {
      isActive: parseIsActiveFilter(req.query.isActive),
      category: parseCategoryFilter(req.query.category),
    };

    const crops = await getAllCropsService(filters);

    res.status(200).json({
      success: true,
      message: "Crops retrieved successfully.",
      data: crops,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function getCropById(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const crop = await getCropByIdService(getCropIdParam(req));

    res.status(200).json({
      success: true,
      message: "Crop retrieved successfully.",
      data: crop,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function updateCrop(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const crop = await updateCropService(getCropIdParam(req), req.body);

    res.status(200).json({
      success: true,
      message: "Crop updated successfully.",
      data: crop,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function deleteCrop(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const crop = await deleteCropService(getCropIdParam(req));

    res.status(200).json({
      success: true,
      message: "Crop deleted successfully.",
      data: crop,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}
