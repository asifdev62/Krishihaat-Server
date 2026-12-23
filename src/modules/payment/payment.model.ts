import {
  Schema,
  model,
  type HydratedDocument,
  type Model,
  type Types,
} from "mongoose";
import { isValidStoredTransactionId } from "./transaction-id.js";

export const PAYMENT_STATUSES = ["VALID", "FAILED", "CANCELLED"] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface Payment {
  orderId: Types.ObjectId;
  batchId: Types.ObjectId;
  tranId: string;
  valId?: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  cardType?: string;
  buyerEmail: string;
  operatorEmail: string;
  cropName: string;
  createdAt: Date;
}

export type PaymentDocument = HydratedDocument<Payment>;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isPositiveFiniteNumber(value: number): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export const paymentSchema = new Schema<Payment>(
  {
    orderId: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      required: [true, "Order reference is required."],
    },
    batchId: {
      type: Schema.Types.ObjectId,
      ref: "Batch",
      required: [true, "Batch reference is required."],
    },
    tranId: {
      type: String,
      required: [true, "Transaction ID is required."],
      trim: true,
      minlength: [1, "Transaction ID cannot be empty."],
      validate: {
        validator: isValidStoredTransactionId,
        message:
          "Transaction ID cannot exceed 30 characters, except recognized legacy order identifiers.",
      },
    },
    valId: {
      type: String,
      trim: true,
    },
    amount: {
      type: Number,
      required: [true, "Payment amount is required."],
      validate: {
        validator: isPositiveFiniteNumber,
        message: "Payment amount must be a positive number.",
      },
    },
    currency: {
      type: String,
      required: [true, "Currency is required."],
      default: "BDT",
      trim: true,
    },
    status: {
      type: String,
      enum: {
        values: PAYMENT_STATUSES,
        message: "Status must be one of: VALID, FAILED, CANCELLED.",
      },
      required: [true, "Payment status is required."],
    },
    cardType: {
      type: String,
      trim: true,
    },
    buyerEmail: {
      type: String,
      required: [true, "Buyer email is required."],
      trim: true,
      lowercase: true,
      maxlength: [254, "Buyer email cannot exceed 254 characters."],
      match: [EMAIL_PATTERN, "Buyer email must be a valid email address."],
    },
    operatorEmail: {
      type: String,
      required: [true, "Operator email is required."],
      trim: true,
      lowercase: true,
      maxlength: [254, "Operator email cannot exceed 254 characters."],
      match: [EMAIL_PATTERN, "Operator email must be a valid email address."],
    },
    cropName: {
      type: String,
      required: [true, "Crop name is required."],
      trim: true,
      minlength: [1, "Crop name cannot be empty."],
      maxlength: [150, "Crop name cannot exceed 150 characters."],
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: "payments",
  }
);

export const PaymentModel: Model<Payment> = model<Payment>(
  "Payment",
  paymentSchema,
  "payments"
);
