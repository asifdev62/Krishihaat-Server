import type { NextFunction, Request, Response } from "express";
import { BATCH_STATUSES, type BatchStatus } from "../batch/batch.model.js";
import {
  AdminServiceError,
  getAdminStats as getAdminStatsService,
  listAllBatchesForAdmin,
  type AdminServiceErrorCode,
} from "./admin.service.js";

const ADMIN_ERROR_STATUS: Record<AdminServiceErrorCode, number> = {
  ADMIN_VALIDATION_ERROR: 400,
  ADMIN_DATABASE_ERROR: 500,
};

class AdminHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "AdminHttpError";
    this.status = status;
  }
}

function toHttpError(error: unknown): AdminHttpError {
  if (error instanceof AdminHttpError) {
    return error;
  }

  if (error instanceof AdminServiceError) {
    const status = ADMIN_ERROR_STATUS[error.code] ?? 500;
    const message = status >= 500 ? "Internal server error." : error.message;

    return new AdminHttpError(status, message);
  }

  // Never expose raw database errors, stack traces, or internal details.
  return new AdminHttpError(500, "Internal server error.");
}

const INVALID_STATUS_FILTER_MESSAGE = `Query parameter 'status' must be one of: ${BATCH_STATUSES.join(", ")}.`;

function parseBatchStatusFilter(value: unknown): BatchStatus | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new AdminServiceError(
      "ADMIN_VALIDATION_ERROR",
      INVALID_STATUS_FILTER_MESSAGE
    );
  }

  const status = value.trim();
  if (!(BATCH_STATUSES as readonly string[]).includes(status)) {
    throw new AdminServiceError(
      "ADMIN_VALIDATION_ERROR",
      INVALID_STATUS_FILTER_MESSAGE
    );
  }

  return status as BatchStatus;
}

export async function getAdminStats(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const stats = await getAdminStatsService();

    res.status(200).json({
      success: true,
      message: "Admin statistics retrieved successfully.",
      data: stats,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function getAdminBatches(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const status = parseBatchStatusFilter(req.query.status);
    const batches = await listAllBatchesForAdmin({ status });

    res.status(200).json({
      success: true,
      message: "Batches retrieved successfully.",
      data: batches,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}
