import { Types, type QueryFilter } from "mongoose";
import {
  BATCH_STATUSES,
  BatchModel,
  type Batch,
  type BatchStatus,
} from "../batch/batch.model.js";
import { PaymentModel } from "../payment/payment.model.js";
import { UserModel } from "../user/user.model.js";

export type AdminServiceErrorCode =
  | "ADMIN_VALIDATION_ERROR"
  | "ADMIN_DATABASE_ERROR";

export class AdminServiceError extends Error {
  readonly code: AdminServiceErrorCode;

  constructor(code: AdminServiceErrorCode, message: string) {
    super(message);
    this.name = "AdminServiceError";
    this.code = code;
  }
}

/**
 * Stable chart contract for the admin overview.
 *
 * `chart.type` identifies the aggregation, `chart.currency` is the currency
 * for every revenue value, and `chart.data` is sorted by revenue descending
 * (category ascending as a deterministic tie-breaker).
 */
export interface AdminStatsChartPoint {
  category: string;
  revenue: number;
  paymentCount: number;
}

export interface AdminStatsChart {
  type: "revenueByCategory";
  currency: "BDT";
  data: AdminStatsChartPoint[];
}

export interface AdminStats {
  totalUsers: number;
  totalOperators: number;
  pendingOperatorVerifications: number;
  totalBatches: number;
  totalRevenue: number;
  chart: AdminStatsChart;
}

export interface AdminBatchSummary {
  _id: string;
  cropId: string;
  cropName: string;
  category: string;
  title: string;
  image: string;
  operatorName: string;
  operatorEmail: string;
  harvestDate: Date;
  totalKg: number;
  availableKg: number;
  pricePerKg: number;
  status: BatchStatus;
  createdAt: Date;
}

export interface ListAdminBatchesFilters {
  status?: BatchStatus;
}

interface AdminUserStatsAggregateRecord {
  totalUsers?: unknown;
  totalOperators?: unknown;
  pendingOperatorVerifications?: unknown;
}

interface AdminBatchCountAggregateRecord {
  totalBatches?: unknown;
}

interface AdminPaymentStatsAggregateRecord {
  totals?: Array<{
    totalRevenue?: unknown;
  }>;
  revenueByCategory?: Array<{
    category?: unknown;
    revenue?: unknown;
    paymentCount?: unknown;
  }>;
}

interface AdminBatchRecord {
  _id: Types.ObjectId;
  cropId: Types.ObjectId;
  cropName: string;
  category: string;
  title: string;
  image: string;
  operatorName: string;
  operatorEmail: string;
  harvestDate: Date;
  totalKg: number;
  availableKg: number;
  pricePerKg: number;
  status: BatchStatus;
  createdAt: Date;
}

const ADMIN_BATCH_SELECTION = {
  _id: 1,
  cropId: 1,
  cropName: 1,
  category: 1,
  title: 1,
  image: 1,
  operatorName: 1,
  operatorEmail: 1,
  harvestDate: 1,
  totalKg: 1,
  availableKg: 1,
  pricePerKg: 1,
  status: 1,
  createdAt: 1,
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBatchStatus(value: unknown): value is BatchStatus {
  return (
    typeof value === "string" &&
    (BATCH_STATUSES as readonly string[]).includes(value)
  );
}

function toFiniteNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function toNonNegativeNumber(value: unknown): number {
  return Math.max(0, toFiniteNumber(value));
}

function toIdString(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (value instanceof Types.ObjectId) {
    return value.toHexString();
  }

  if (
    typeof value === "object" &&
    value !== null &&
    "toHexString" in value &&
    typeof value.toHexString === "function"
  ) {
    return value.toHexString();
  }

  return String(value ?? "");
}

function normalizeError(error: unknown): AdminServiceError {
  if (error instanceof AdminServiceError) {
    return error;
  }

  return new AdminServiceError(
    "ADMIN_DATABASE_ERROR",
    "Unable to complete the admin request."
  );
}

export async function getAdminStats(): Promise<AdminStats> {
  try {
    const [userStatsRecords, batchStatsRecords, paymentStatsRecords] =
      await Promise.all([
        UserModel.aggregate<AdminUserStatsAggregateRecord>([
          {
            $group: {
              _id: null,
              totalUsers: { $sum: 1 },
              totalOperators: {
                $sum: {
                  $cond: [{ $eq: ["$role", "operator"] }, 1, 0],
                },
              },
              pendingOperatorVerifications: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ["$role", "operator"] },
                        { $eq: ["$isVerified", false] },
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
            },
          },
        ]),
        BatchModel.aggregate<AdminBatchCountAggregateRecord>([
          {
            $group: {
              _id: null,
              totalBatches: { $sum: 1 },
            },
          },
        ]),
        PaymentModel.aggregate<AdminPaymentStatsAggregateRecord>([
          { $match: { status: "VALID" } },
          {
            $facet: {
              totals: [
                {
                  $group: {
                    _id: null,
                    totalRevenue: { $sum: "$amount" },
                  },
                },
              ],
              revenueByCategory: [
                {
                  $lookup: {
                    from: BatchModel.collection.name,
                    localField: "batchId",
                    foreignField: "_id",
                    as: "batch",
                  },
                },
                {
                  $unwind: {
                    path: "$batch",
                    preserveNullAndEmptyArrays: true,
                  },
                },
                {
                  $group: {
                    _id: { $ifNull: ["$batch.category", "Uncategorized"] },
                    revenue: { $sum: "$amount" },
                    paymentCount: { $sum: 1 },
                  },
                },
                {
                  $sort: {
                    revenue: -1,
                    _id: 1,
                  },
                },
                {
                  $project: {
                    _id: 0,
                    category: "$_id",
                    revenue: 1,
                    paymentCount: 1,
                  },
                },
              ],
            },
          },
        ]),
      ]);

    const userStats = userStatsRecords[0];
    const batchStats = batchStatsRecords[0];
    const paymentStats = paymentStatsRecords[0];
    const totalRevenue = toNonNegativeNumber(
      paymentStats?.totals?.[0]?.totalRevenue
    );
    const categoryChartData = (paymentStats?.revenueByCategory ?? [])
      .map((entry): AdminStatsChartPoint => {
        const category =
          typeof entry.category === "string" && entry.category.trim().length > 0
            ? entry.category.trim()
            : "Uncategorized";

        return {
          category,
          revenue: toNonNegativeNumber(entry.revenue),
          paymentCount: toNonNegativeNumber(entry.paymentCount),
        };
      })
      .sort((first, second) => {
        if (second.revenue !== first.revenue) {
          return second.revenue - first.revenue;
        }

        return first.category.localeCompare(second.category);
      });

    return {
      totalUsers: toNonNegativeNumber(userStats?.totalUsers),
      totalOperators: toNonNegativeNumber(userStats?.totalOperators),
      pendingOperatorVerifications: toNonNegativeNumber(
        userStats?.pendingOperatorVerifications
      ),
      totalBatches: toNonNegativeNumber(batchStats?.totalBatches),
      totalRevenue,
      chart: {
        type: "revenueByCategory",
        currency: "BDT",
        data: categoryChartData,
      },
    };
  } catch (error) {
    throw normalizeError(error);
  }
}

function toAdminBatchSummary(batch: AdminBatchRecord): AdminBatchSummary {
  return {
    _id: toIdString(batch._id),
    cropId: toIdString(batch.cropId),
    cropName: batch.cropName,
    category: batch.category,
    title: batch.title,
    image: batch.image,
    operatorName: batch.operatorName,
    operatorEmail: batch.operatorEmail,
    harvestDate: batch.harvestDate,
    totalKg: batch.totalKg,
    availableKg: batch.availableKg,
    pricePerKg: batch.pricePerKg,
    status: batch.status,
    createdAt: batch.createdAt,
  };
}

export async function listAllBatchesForAdmin(
  filters: ListAdminBatchesFilters = {}
): Promise<AdminBatchSummary[]> {
  if (!isRecord(filters)) {
    throw new AdminServiceError(
      "ADMIN_VALIDATION_ERROR",
      "Invalid batch filters."
    );
  }

  const query: QueryFilter<Batch> = {};

  if (filters.status !== undefined) {
    if (!isBatchStatus(filters.status)) {
      throw new AdminServiceError(
        "ADMIN_VALIDATION_ERROR",
        `Status filter must be one of: ${BATCH_STATUSES.join(", ")}.`
      );
    }

    query.status = filters.status;
  }

  try {
    // Admin listings intentionally include every batch status. Without a
    // status filter the public listing's open-only default is not applied.
    const batches = await BatchModel.find(query)
      .select(ADMIN_BATCH_SELECTION)
      .sort({ createdAt: -1, _id: -1 })
      .lean<AdminBatchRecord[]>();

    return batches.map(toAdminBatchSummary);
  } catch (error) {
    throw normalizeError(error);
  }
}
