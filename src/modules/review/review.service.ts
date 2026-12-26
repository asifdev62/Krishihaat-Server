import mongoose, { Types } from "mongoose";
import { createNotification } from "../notification/notification.service.js";
import { OrderModel } from "../order/order.model.js";
import { UserModel } from "../user/user.model.js";
import {
  ReviewModel,
  type Review,
  type ReviewDocument,
} from "./review.model.js";

export type ReviewServiceErrorCode =
  | "REVIEW_INVALID_INPUT"
  | "REVIEW_INVALID_ID"
  | "REVIEW_USER_INVALID_ID"
  | "REVIEW_USER_NOT_FOUND"
  | "REVIEW_ORDER_NOT_FOUND"
  | "REVIEW_NOT_ELIGIBLE"
  | "REVIEW_ALREADY_EXISTS"
  | "REVIEW_DATABASE_ERROR";

export class ReviewServiceError extends Error {
  readonly code: ReviewServiceErrorCode;

  constructor(code: ReviewServiceErrorCode, message: string) {
    super(message);
    this.name = "ReviewServiceError";
    this.code = code;
  }
}

export interface CreateReviewInput {
  orderId: Types.ObjectId | string;
  rating: number;
  comment?: string;
}

export interface ReviewSummary {
  _id: string;
  orderId: string;
  batchId: string;
  buyerName: string;
  rating: number;
  comment: string;
  createdAt: Date;
}

export interface ReviewRatingSummary {
  averageRating: number;
  totalReviews: number;
}

export interface BatchReviewsResult {
  reviews: ReviewSummary[];
  summary: ReviewRatingSummary;
}

export interface MyReviewsResult {
  reviews: ReviewSummary[];
}

interface BuyerLookupRecord {
  _id: Types.ObjectId;
  name?: unknown;
  email?: unknown;
}

interface ReviewableOrderRecord {
  _id: Types.ObjectId;
  batchId: Types.ObjectId;
  buyerName?: unknown;
  operatorEmail?: unknown;
  cropName: string;
  status: string;
  paymentStatus: string;
}

interface ReviewRecord {
  _id: Types.ObjectId;
  orderId: Types.ObjectId;
  batchId: Types.ObjectId;
  buyerEmail?: string;
  buyerName: string;
  rating: number;
  comment?: string;
  createdAt: Date;
}

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_COMMENT_LENGTH = 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function parseObjectId(
  value: unknown,
  errorCode: "REVIEW_INVALID_ID" | "REVIEW_USER_INVALID_ID" | "REVIEW_INVALID_INPUT",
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

  throw new ReviewServiceError(errorCode, message);
}

function normalizeReviewError(error: unknown): ReviewServiceError {
  if (error instanceof ReviewServiceError) {
    return error;
  }

  if (isDuplicateKeyError(error)) {
    return new ReviewServiceError(
      "REVIEW_ALREADY_EXISTS",
      "This order has already been reviewed."
    );
  }

  if (
    error instanceof mongoose.Error.ValidationError ||
    error instanceof mongoose.Error.CastError
  ) {
    return new ReviewServiceError(
      "REVIEW_INVALID_INPUT",
      "Review validation failed."
    );
  }

  return new ReviewServiceError(
    "REVIEW_DATABASE_ERROR",
    "Unable to complete the review operation."
  );
}

function toIdString(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (value instanceof Types.ObjectId) {
    return value.toString();
  }

  if (isRecord(value) && "_id" in value) {
    return toIdString(value._id);
  }

  return "";
}

function toReviewSummary(review: {
  _id: unknown;
  orderId: unknown;
  batchId: unknown;
  buyerName: string;
  rating: number;
  comment?: string;
  createdAt: Date;
}): ReviewSummary {
  return {
    _id: toIdString(review._id),
    orderId: toIdString(review.orderId),
    batchId: toIdString(review.batchId),
    buyerName: review.buyerName,
    rating: review.rating,
    comment: review.comment ?? "",
    createdAt: review.createdAt,
  };
}

function parseComment(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }

  if (typeof value !== "string") {
    throw new ReviewServiceError(
      "REVIEW_INVALID_INPUT",
      "Review comment must be a string."
    );
  }

  const comment = value.trim();
  if (comment.length > MAX_COMMENT_LENGTH) {
    throw new ReviewServiceError(
      "REVIEW_INVALID_INPUT",
      `Review comment cannot exceed ${MAX_COMMENT_LENGTH} characters.`
    );
  }

  return comment;
}

async function resolveBuyer(
  buyerUserId: Types.ObjectId
): Promise<{ name: string; email: string }> {
  const buyer = await UserModel.findById(buyerUserId)
    .select({ _id: 1, name: 1, email: 1 })
    .lean<BuyerLookupRecord | null>();

  if (!buyer) {
    throw new ReviewServiceError(
      "REVIEW_USER_NOT_FOUND",
      "Authenticated user not found."
    );
  }

  const email =
    typeof buyer.email === "string" ? buyer.email.trim().toLowerCase() : "";
  if (!EMAIL_PATTERN.test(email)) {
    throw new ReviewServiceError(
      "REVIEW_INVALID_INPUT",
      "Buyer account is missing a valid email address."
    );
  }

  const name =
    typeof buyer.name === "string" && buyer.name.trim().length > 0
      ? buyer.name.trim()
      : "Verified buyer";

  return { name, email };
}

export async function createReview(
  authenticatedUserId: Types.ObjectId | string,
  input: CreateReviewInput
): Promise<ReviewDocument> {
  const buyerUserId = parseObjectId(
    authenticatedUserId,
    "REVIEW_USER_INVALID_ID",
    "Invalid user ID."
  );

  const rawInput: unknown = input;
  if (!isRecord(rawInput)) {
    throw new ReviewServiceError(
      "REVIEW_INVALID_INPUT",
      "Invalid review data."
    );
  }

  const orderId = parseObjectId(
    input.orderId,
    "REVIEW_INVALID_INPUT",
    "Invalid order ID."
  );

  if (
    typeof input.rating !== "number" ||
    !Number.isInteger(input.rating) ||
    input.rating < 1 ||
    input.rating > 5
  ) {
    throw new ReviewServiceError(
      "REVIEW_INVALID_INPUT",
      "Rating must be a whole number between 1 and 5."
    );
  }

  const comment = parseComment(input.comment);

  try {
    const buyer = await resolveBuyer(buyerUserId);

    const order = await OrderModel.findOne({
      _id: orderId,
      buyerEmail: buyer.email,
    })
      .select({
        _id: 1,
        batchId: 1,
        buyerName: 1,
        operatorEmail: 1,
        cropName: 1,
        status: 1,
        paymentStatus: 1,
      })
      .lean<ReviewableOrderRecord | null>();

    if (!order) {
      throw new ReviewServiceError(
        "REVIEW_ORDER_NOT_FOUND",
        "Order not found."
      );
    }

    if (order.status !== "delivered" || order.paymentStatus !== "paid") {
      throw new ReviewServiceError(
        "REVIEW_NOT_ELIGIBLE",
        "Only delivered and paid orders can be reviewed."
      );
    }

    const existing = await ReviewModel.findOne({ orderId })
      .select({ _id: 1 })
      .lean<{ _id: Types.ObjectId } | null>();

    if (existing) {
      throw new ReviewServiceError(
        "REVIEW_ALREADY_EXISTS",
        "This order has already been reviewed."
      );
    }

    const buyerName =
      typeof order.buyerName === "string" && order.buyerName.trim().length > 0
        ? order.buyerName.trim()
        : buyer.name;

    const review = new ReviewModel({
      orderId,
      batchId: order.batchId,
      buyerEmail: buyer.email,
      buyerName,
      rating: input.rating,
      comment,
    });

    await review.save();

    if (typeof order.operatorEmail === "string") {
      await createNotification({
        userEmail: order.operatorEmail,
        type: "review_received",
        title: "New review received",
        message: `${buyerName} rated ${order.cropName} ${input.rating}/5.`,
        orderId: order._id,
        batchId: order.batchId,
      });
    }

    return review;
  } catch (error) {
    throw normalizeReviewError(error);
  }
}

export async function getReviewsForBatch(
  batchId: string
): Promise<BatchReviewsResult> {
  const targetBatchId = parseObjectId(
    batchId,
    "REVIEW_INVALID_ID",
    "Invalid batch ID."
  );

  try {
    const records = await ReviewModel.find({ batchId: targetBatchId })
      .sort({ createdAt: -1, _id: -1 })
      .lean<ReviewRecord[]>();

    const reviews = records.map(toReviewSummary);
    const totalReviews = records.length;
    const averageRating =
      totalReviews === 0
        ? 0
        : Math.round(
            (records.reduce((total, record) => total + record.rating, 0) /
              totalReviews) *
              10
          ) / 10;

    return {
      reviews,
      summary: {
        averageRating,
        totalReviews,
      },
    };
  } catch (error) {
    throw normalizeReviewError(error);
  }
}

interface BatchRatingAggregateRow {
  _id: Types.ObjectId | string;
  averageRating: number;
  totalReviews: number;
}

/**
 * Load average rating and review count for the given batches in one
 * aggregation. Used to decorate public batch listings without leaking the
 * review documents themselves. When MongoDB is not connected (for example in
 * isolated unit tests) an empty map is returned so callers keep working.
 */
export async function getBatchRatingSummaries(
  batchIds: ReadonlyArray<string | Types.ObjectId>
): Promise<Map<string, ReviewRatingSummary>> {
  const summaries = new Map<string, ReviewRatingSummary>();
  if (mongoose.connection.readyState !== 1) {
    return summaries;
  }

  const uniqueIds = new Map<string, Types.ObjectId>();
  for (const batchId of batchIds) {
    const idString = toIdString(batchId);
    if (OBJECT_ID_PATTERN.test(idString) && !uniqueIds.has(idString)) {
      uniqueIds.set(idString, new Types.ObjectId(idString));
    }
  }

  if (uniqueIds.size === 0) {
    return summaries;
  }

  try {
    const rows = await ReviewModel.aggregate<BatchRatingAggregateRow>([
      { $match: { batchId: { $in: Array.from(uniqueIds.values()) } } },
      {
        $group: {
          _id: "$batchId",
          averageRating: { $avg: "$rating" },
          totalReviews: { $sum: 1 },
        },
      },
    ]).exec();

    for (const row of rows) {
      const totalReviews =
        typeof row.totalReviews === "number" && Number.isFinite(row.totalReviews)
          ? row.totalReviews
          : 0;
      const averageRating =
        typeof row.averageRating === "number" && Number.isFinite(row.averageRating)
          ? Math.round(row.averageRating * 10) / 10
          : 0;

      summaries.set(toIdString(row._id), {
        averageRating,
        totalReviews,
      });
    }
  } catch {
    return summaries;
  }

  return summaries;
}

export async function getMyReviews(
  authenticatedUserId: Types.ObjectId | string
): Promise<MyReviewsResult> {
  const buyerUserId = parseObjectId(
    authenticatedUserId,
    "REVIEW_USER_INVALID_ID",
    "Invalid user ID."
  );

  try {
    const buyer = await resolveBuyer(buyerUserId);

    const records = await ReviewModel.find({ buyerEmail: buyer.email })
      .sort({ createdAt: -1, _id: -1 })
      .lean<ReviewRecord[]>();

    return {
      reviews: records.map(toReviewSummary),
    };
  } catch (error) {
    throw normalizeReviewError(error);
  }
}

export type { Review };
