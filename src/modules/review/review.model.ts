import {
  Schema,
  model,
  type HydratedDocument,
  type Model,
  type Types,
} from "mongoose";

export interface Review {
  orderId: Types.ObjectId;
  batchId: Types.ObjectId;
  buyerEmail: string;
  buyerName: string;
  rating: number;
  comment: string;
  createdAt: Date;
}

export type ReviewDocument = HydratedDocument<Review>;

const reviewSchema = new Schema<Review>(
  {
    orderId: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      required: true,
      unique: true,
    },
    batchId: {
      type: Schema.Types.ObjectId,
      ref: "Batch",
      required: true,
      index: true,
    },
    buyerEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
    buyerName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 150,
    },
    rating: {
      type: Number,
      required: true,
      min: 1,
      max: 5,
      validate: {
        validator: (value: number) => Number.isInteger(value),
        message: "Rating must be a whole number between 1 and 5.",
      },
    },
    comment: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: "",
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: "reviews",
  }
);

reviewSchema.index({ batchId: 1, createdAt: -1 });
reviewSchema.index({ buyerEmail: 1, createdAt: -1 });

export const ReviewModel: Model<Review> = model<Review>(
  "Review",
  reviewSchema,
  "reviews"
);
