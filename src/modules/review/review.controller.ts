import type { NextFunction, Request, Response } from "express";
import { getRequestAuth } from "../../types/express.js";
import {
  ReviewServiceError,
  createReview as createReviewService,
  getMyReviews as getMyReviewsService,
  getReviewsForBatch as getReviewsForBatchService,
  type CreateReviewInput,
  type ReviewServiceErrorCode,
} from "./review.service.js";

const REVIEW_ERROR_STATUS: Record<ReviewServiceErrorCode, number> = {
  REVIEW_INVALID_INPUT: 400,
  REVIEW_INVALID_ID: 400,
  REVIEW_USER_INVALID_ID: 401,
  REVIEW_USER_NOT_FOUND: 401,
  REVIEW_ORDER_NOT_FOUND: 404,
  REVIEW_NOT_ELIGIBLE: 409,
  REVIEW_ALREADY_EXISTS: 409,
  REVIEW_DATABASE_ERROR: 500,
};

class ReviewHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ReviewHttpError";
    this.status = status;
  }
}

function toHttpError(error: unknown): ReviewHttpError {
  if (error instanceof ReviewHttpError) {
    return error;
  }

  if (error instanceof ReviewServiceError) {
    const status = REVIEW_ERROR_STATUS[error.code] ?? 500;
    const message = status >= 500 ? "Internal server error." : error.message;
    return new ReviewHttpError(status, message);
  }

  return new ReviewHttpError(500, "Internal server error.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseCreateReviewBody(body: unknown): CreateReviewInput {
  if (!isRecord(body)) {
    throw new ReviewHttpError(400, "Invalid review data.");
  }

  return {
    orderId: body.orderId as string,
    rating: body.rating as number,
    comment: body.comment as string | undefined,
  };
}

export async function createReview(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const auth = getRequestAuth(req);
    if (!auth) {
      throw new ReviewHttpError(401, "Authentication is required.");
    }

    const review = await createReviewService(
      auth.userId,
      parseCreateReviewBody(req.body)
    );

    res.status(201).json({
      success: true,
      message: "Review submitted successfully.",
      data: { review },
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function getBatchReviews(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const batchId = req.params.batchId;
    if (typeof batchId !== "string") {
      throw new ReviewHttpError(400, "Invalid batch ID.");
    }

    const data = await getReviewsForBatchService(batchId);

    res.status(200).json({
      success: true,
      message: "Reviews retrieved successfully.",
      data,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function getMyReviews(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const auth = getRequestAuth(req);
    if (!auth) {
      throw new ReviewHttpError(401, "Authentication is required.");
    }

    const data = await getMyReviewsService(auth.userId);

    res.status(200).json({
      success: true,
      message: "Reviews retrieved successfully.",
      data,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}
