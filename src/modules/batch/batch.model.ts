import {
  Query,
  Schema,
  model,
  type HydratedDocument,
  type Model,
  type Types,
} from "mongoose";

export const BATCH_STATUSES = [
  "open",
  "dispatched",
  "delivered",
  "cancelled",
] as const;

export type BatchStatus = (typeof BATCH_STATUSES)[number];

export interface Batch {
  cropId: Types.ObjectId;
  cropName: string;
  category: string;
  title: string;
  description: string;
  image: string;
  district: string;
  harvestDate: Date;
  totalKg: number;
  availableKg: number;
  pricePerKg: number;
  minOrderKg: number;
  deliveryCharge: number;
  status: BatchStatus;
  operatorName: string;
  operatorEmail: string;
  farmName: string;
  createdAt: Date;
}

export type BatchDocument = HydratedDocument<Batch>;

interface BatchQuantityContext {
  isNew?: unknown;
  totalKg?: unknown;
}

function getBatchQuantityContext(context: unknown): BatchQuantityContext | null {
  if (
    typeof context !== "object" ||
    context === null ||
    context instanceof Query
  ) {
    return null;
  }

  return context as BatchQuantityContext;
}

function isHttpOrHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function isPositiveFiniteNumber(value: number): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isNonNegativeFiniteNumber(value: number): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPositiveInteger(value: number): boolean {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isValidDate(value: Date): boolean {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

export const batchSchema = new Schema<Batch>(
  {
    cropId: {
      type: Schema.Types.ObjectId,
      ref: "Crop",
      required: [true, "Crop reference is required."],
    },
    cropName: {
      type: String,
      required: [true, "Crop name is required."],
      trim: true,
      minlength: [2, "Crop name must be at least 2 characters."],
      maxlength: [150, "Crop name cannot exceed 150 characters."],
    },
    category: {
      type: String,
      required: [true, "Category is required."],
      trim: true,
      minlength: [2, "Category must be at least 2 characters."],
      maxlength: [100, "Category cannot exceed 100 characters."],
    },
    title: {
      type: String,
      required: [true, "Batch title is required."],
      trim: true,
      minlength: [2, "Batch title must be at least 2 characters."],
      maxlength: [200, "Batch title cannot exceed 200 characters."],
    },
    description: {
      type: String,
      required: [true, "Batch description is required."],
      trim: true,
      minlength: [1, "Batch description cannot be empty."],
      maxlength: [2000, "Batch description cannot exceed 2000 characters."],
    },
    image: {
      type: String,
      required: [true, "Batch image URL is required."],
      trim: true,
      maxlength: [2048, "Batch image URL cannot exceed 2048 characters."],
      validate: {
        validator: isHttpOrHttpsUrl,
        message: "Batch image must be a valid HTTP or HTTPS URL.",
      },
    },
    district: {
      type: String,
      required: [true, "District is required."],
      trim: true,
      minlength: [2, "District must be at least 2 characters."],
      maxlength: [80, "District cannot exceed 80 characters."],
    },
    harvestDate: {
      type: Date,
      required: [true, "Harvest date is required."],
      validate: {
        validator: isValidDate,
        message: "Harvest date must be a valid date.",
      },
    },
    totalKg: {
      type: Number,
      required: [true, "Total quantity (kg) is required."],
      validate: {
        validator: isPositiveFiniteNumber,
        message: "Total quantity (kg) must be a positive number.",
      },
    },
    availableKg: {
      type: Number,
      required: [true, "Available quantity (kg) is required."],
      default: function (this: unknown): number | undefined {
        const doc = getBatchQuantityContext(this);
        return doc && typeof doc.totalKg === "number" ? doc.totalKg : undefined;
      },
      validate: [
        {
          validator: isPositiveFiniteNumber,
          message: "Available quantity (kg) must be a positive number.",
        },
        {
          validator: function (this: unknown, value: number): boolean {
            const doc = getBatchQuantityContext(this);
            if (
              !doc ||
              typeof doc.totalKg !== "number" ||
              !Number.isFinite(doc.totalKg)
            ) {
              return true;
            }

            return value <= doc.totalKg;
          },
          message: "Available quantity (kg) cannot exceed total quantity (kg).",
        },
        {
          validator: function (this: unknown, value: number): boolean {
            const doc = getBatchQuantityContext(this);
            if (
              !doc ||
              doc.isNew !== true ||
              typeof doc.totalKg !== "number" ||
              !Number.isFinite(doc.totalKg)
            ) {
              return true;
            }

            return value === doc.totalKg;
          },
          message:
            "Initial available quantity (kg) must equal total quantity (kg).",
        },
      ],
    },
    pricePerKg: {
      type: Number,
      required: [true, "Price per kg is required."],
      validate: {
        validator: isPositiveFiniteNumber,
        message: "Price per kg must be a positive number.",
      },
    },
    minOrderKg: {
      type: Number,
      required: [true, "Minimum order quantity (kg) is required."],
      validate: {
        validator: isPositiveInteger,
        message: "Minimum order quantity (kg) must be a positive whole number.",
      },
    },
    deliveryCharge: {
      type: Number,
      required: [true, "Delivery charge is required."],
      validate: {
        validator: isNonNegativeFiniteNumber,
        message: "Delivery charge cannot be negative.",
      },
    },
    status: {
      type: String,
      enum: {
        values: BATCH_STATUSES,
        message: "Status must be one of: open, dispatched, delivered, cancelled.",
      },
      default: "open",
      required: true,
    },
    operatorName: {
      type: String,
      required: [true, "Operator name is required."],
      trim: true,
      minlength: [1, "Operator name cannot be empty."],
      maxlength: [150, "Operator name cannot exceed 150 characters."],
    },
    operatorEmail: {
      type: String,
      required: [true, "Operator email is required."],
      trim: true,
      lowercase: true,
      maxlength: [254, "Operator email cannot exceed 254 characters."],
      match: [
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
        "Operator email must be a valid email address.",
      ],
    },
    farmName: {
      type: String,
      required: [true, "Farm name is required."],
      trim: true,
      minlength: [1, "Farm name cannot be empty."],
      maxlength: [150, "Farm name cannot exceed 150 characters."],
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: "batches",
  }
);

batchSchema.index({ status: 1, createdAt: -1 });
batchSchema.index({ cropId: 1 });
batchSchema.index({ operatorEmail: 1, createdAt: -1 });
batchSchema.index({ category: 1, status: 1 });
batchSchema.index({ district: 1, status: 1 });

export const BatchModel: Model<Batch> = model<Batch>(
  "Batch",
  batchSchema,
  "batches"
);
