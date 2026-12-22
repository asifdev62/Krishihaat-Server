import type { NextFunction, Request, Response } from "express";
import {
  OperatorContextError,
  resolveVerifiedOperator,
} from "./operator.context.js";
import {
  OperatorServiceError,
  getOperatorBatches as getOperatorBatchesService,
  getOperatorStats as getOperatorStatsService,
  type OperatorServiceErrorCode,
} from "./operator.service.js";

const OPERATOR_ERROR_STATUS: Record<OperatorServiceErrorCode, number> = {
  OPERATOR_INVALID_INPUT: 400,
  OPERATOR_DATABASE_ERROR: 500,
};

class OperatorHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "OperatorHttpError";
    this.status = status;
  }
}

function toHttpError(error: unknown): OperatorHttpError {
  if (error instanceof OperatorHttpError) {
    return error;
  }

  if (error instanceof OperatorContextError) {
    return new OperatorHttpError(error.status, error.message);
  }

  if (error instanceof OperatorServiceError) {
    const status = OPERATOR_ERROR_STATUS[error.code] ?? 500;
    const message = status >= 500 ? "Internal server error." : error.message;

    return new OperatorHttpError(status, message);
  }

  // Never expose raw database errors, stack traces, or internal details.
  return new OperatorHttpError(500, "Internal server error.");
}

export async function getOperatorStats(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    // Operator identity is derived strictly from the authenticated DB user.
    const operator = await resolveVerifiedOperator(req);
    const stats = await getOperatorStatsService(operator.email);

    res.status(200).json({
      success: true,
      message: "Operator statistics retrieved successfully.",
      data: stats,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function getOperatorBatches(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    // Operator identity is derived strictly from the authenticated DB user.
    const operator = await resolveVerifiedOperator(req);
    const batches = await getOperatorBatchesService(operator.email);

    res.status(200).json({
      success: true,
      message: "Operator batches retrieved successfully.",
      data: batches,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}
