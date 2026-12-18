import { Schema, model, type HydratedDocument, type Model } from "mongoose";

export interface Crop {
  name: string;
  slug: string;
  category: string;
  varieties: string[];
  originDistricts: string[];
  seasons: string[];
  image: string;
  description?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type CropDocument = HydratedDocument<Crop>;

const createStringArrayValidator = (
  maxItems: number,
  maxItemLength: number
) => ({
  validator: (values: string[]): boolean =>
    values.length <= maxItems &&
    values.every(
      (value) =>
        typeof value === "string" &&
        value.trim().length > 0 &&
        value.trim().length <= maxItemLength
    ),
  message: `Must contain at most ${maxItems} non-empty entries of ${maxItemLength} characters or fewer.`,
});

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
    slug: {
      type: String,
      required: [true, "Crop slug is required."],
      trim: true,
      lowercase: true,
      minlength: [2, "Crop slug must be at least 2 characters."],
      maxlength: [180, "Crop slug cannot exceed 180 characters."],
      match: [
        /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
        "Crop slug must contain only lowercase letters, numbers, and single hyphens.",
      ],
      unique: true,
    },
    category: {
      type: String,
      required: [true, "Crop category is required."],
      trim: true,
      minlength: [2, "Crop category must be at least 2 characters."],
      maxlength: [100, "Crop category cannot exceed 100 characters."],
    },
    varieties: {
      type: [{ type: String, trim: true, maxlength: 120 }],
      default: () => [],
      validate: createStringArrayValidator(100, 120),
    },
    originDistricts: {
      type: [{ type: String, trim: true, maxlength: 80 }],
      default: () => [],
      validate: createStringArrayValidator(100, 80),
    },
    seasons: {
      type: [{ type: String, trim: true, maxlength: 100 }],
      default: () => [],
      validate: createStringArrayValidator(20, 100),
    },
    image: {
      type: String,
      required: [true, "Crop image URL is required."],
      trim: true,
      maxlength: [2048, "Crop image URL cannot exceed 2048 characters."],
      validate: {
        validator: (value: string): boolean => {
          try {
            const url = new URL(value);
            return url.protocol === "http:" || url.protocol === "https:";
          } catch {
            return false;
          }
        },
        message: "Crop image must be a valid HTTP or HTTPS URL.",
      },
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
    timestamps: true,
    collection: "crops",
  }
);

cropSchema.index({ isActive: 1, category: 1 });
cropSchema.index({ originDistricts: 1 });
cropSchema.index({ seasons: 1 });

export const CropModel: Model<Crop> = model<Crop>(
  "Crop",
  cropSchema,
  "crops"
);
