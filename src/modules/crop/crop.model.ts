import { Schema, model, type HydratedDocument, type Model } from "mongoose";

export const CROP_CATEGORIES = [
  "Fruit",
  "Vegetable",
  "Rice & Grain",
  "Fish",
  "Honey & Dairy",
  "Spice",
] as const;

export type CropCategory = (typeof CROP_CATEGORIES)[number];

export function isCropCategory(value: unknown): value is CropCategory {
  return (
    typeof value === "string" &&
    (CROP_CATEGORIES as readonly string[]).includes(value)
  );
}

export interface Crop {
  name: string;
  category: CropCategory;
  image?: string;
  season?: string;
  description?: string;
  isActive: boolean;
  createdAt: Date;
}

export type CropDocument = HydratedDocument<Crop>;

function isHttpOrHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export const cropSchema = new Schema<Crop>(
  {
    name: {
      type: String,
      required: [true, "Crop name is required."],
      trim: true,
      minlength: [2, "Crop name must be at least 2 characters."],
      maxlength: [150, "Crop name cannot exceed 150 characters."],
      unique: true,
    },
    category: {
      type: String,
      required: [true, "Crop category is required."],
      trim: true,
      enum: {
        values: [...CROP_CATEGORIES],
        message: `Crop category must be one of: ${CROP_CATEGORIES.join(", ")}.`,
      },
    },
    image: {
      type: String,
      trim: true,
      maxlength: [2048, "Crop image URL cannot exceed 2048 characters."],
      validate: {
        validator: (value: string): boolean =>
          value.length === 0 || isHttpOrHttpsUrl(value),
        message: "Crop image must be a valid HTTP or HTTPS URL.",
      },
    },
    season: {
      type: String,
      trim: true,
      maxlength: [100, "Crop season cannot exceed 100 characters."],
    },
    description: {
      type: String,
      trim: true,
      maxlength: [2000, "Crop description cannot exceed 2000 characters."],
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: "crops",
  }
);

cropSchema.index({ isActive: 1, category: 1 });

export const CropModel: Model<Crop> = model<Crop>(
  "Crop",
  cropSchema,
  "crops"
);
