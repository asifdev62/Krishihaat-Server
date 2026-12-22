import { Types } from "mongoose";
import { BatchModel, type BatchDocument } from "../batch/batch.model.js";
import { OrderModel } from "../order/order.model.js";
import { PaymentModel } from "../payment/payment.model.js";

export type OperatorServiceErrorCode =
  | "OPERATOR_INVALID_INPUT"
  | "OPERATOR_DATABASE_ERROR";

export class OperatorServiceError extends Error {
  readonly code: OperatorServiceErrorCode;

  constructor(code: OperatorServiceErrorCode, message: string) {
    super(message);
    this.name = "OperatorServiceError";
    this.code = code;
  }
}

export interface OperatorStats {
  totalBatches: number;
  openBatches: number;
  totalKgSold: number;
  totalRevenue: number;
}

interface BatchStatsAggregateResult {
  stats?: Array<{
    totalBatches?: unknown;
    openBatches?: unknown;
  }>;
  ids?: Array<{
    _id?: unknown;
  }>;
}

interface OrderStatsAggregateResult {
  totalKgSold?: unknown;
}

interface PaymentStatsAggregateResult {
  totalRevenue?: unknown;
}

function normalizeOperatorEmail(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new OperatorServiceError(
      "OPERATOR_INVALID_INPUT",
      "A valid operator email is required."
    );
  }

  return value.trim().toLowerCase();
}

function toFiniteNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export async function getOperatorStats(
  operatorEmailValue: string
): Promise<OperatorStats> {
  const operatorEmail = normalizeOperatorEmail(operatorEmailValue);

  try {
    const [batchSummary] = await BatchModel.aggregate<BatchStatsAggregateResult>([
      { $match: { operatorEmail } },
      {
        $facet: {
          stats: [
            {
              $group: {
                _id: null,
                totalBatches: { $sum: 1 },
                openBatches: {
                  $sum: {
                    $cond: [{ $eq: ["$status", "open"] }, 1, 0],
                  },
                },
              },
            },
          ],
          ids: [{ $project: { _id: 1 } }],
        },
      },
    ]);

    const batchStats = batchSummary?.stats?.[0];
    const totalBatches = toFiniteNumber(batchStats?.totalBatches);
    const openBatches = toFiniteNumber(batchStats?.openBatches);
    const batchIds = (batchSummary?.ids ?? [])
      .map((entry) => entry._id)
      .filter((id): id is Types.ObjectId => id instanceof Types.ObjectId);

    let totalKgSold = 0;
    let totalRevenue = 0;

    if (batchIds.length > 0) {
      const [orderSummary, paymentSummary] = await Promise.all([
        OrderModel.aggregate<OrderStatsAggregateResult>([
          {
            $match: {
              batchId: { $in: batchIds },
              paymentStatus: "paid",
            },
          },
          {
            $group: {
              _id: null,
              totalKgSold: { $sum: "$quantityKg" },
            },
          },
        ]),
        PaymentModel.aggregate<PaymentStatsAggregateResult>([
          {
            $match: {
              batchId: { $in: batchIds },
              status: "VALID",
            },
          },
          {
            $group: {
              _id: null,
              totalRevenue: { $sum: "$amount" },
            },
          },
        ]),
      ]);

      totalKgSold = toFiniteNumber(orderSummary[0]?.totalKgSold);
      totalRevenue = toFiniteNumber(paymentSummary[0]?.totalRevenue);
    }

    return {
      totalBatches,
      openBatches,
      totalKgSold,
      totalRevenue,
    };
  } catch (error) {
    if (error instanceof OperatorServiceError) {
      throw error;
    }

    throw new OperatorServiceError(
      "OPERATOR_DATABASE_ERROR",
      "Unable to retrieve operator statistics."
    );
  }
}

export async function getOperatorBatches(
  operatorEmailValue: string
): Promise<BatchDocument[]> {
  const operatorEmail = normalizeOperatorEmail(operatorEmailValue);

  try {
    // Operator-owned batches are returned in every status; the public listing
    // intentionally limits results to open batches instead.
    return await BatchModel.find({ operatorEmail })
      .sort({ createdAt: -1, _id: -1 })
      .exec();
  } catch (error) {
    if (error instanceof OperatorServiceError) {
      throw error;
    }

    throw new OperatorServiceError(
      "OPERATOR_DATABASE_ERROR",
      "Unable to retrieve operator batches."
    );
  }
}
