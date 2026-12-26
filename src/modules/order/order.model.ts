import {
  Schema,
  model,
  type HydratedDocument,
  type Model,
  type Types,
} from "mongoose";
import { isValidStoredTransactionId } from "../payment/transaction-id.js";

export const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "dispatched",
  "delivered",
  "failed",
  "cancelled",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = [
  "unpaid",
  "paid",
  "refund_pending",
] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface OrderStatusHistoryEntry {
  status: OrderStatus;
  changedAt: Date;
  note?: string;
}

export interface Order {
  batchId: Types.ObjectId;
  batchTitle: string;
  cropName: string;
  image: string;
  harvestDate: Date;
  operatorEmail: string;
  farmName: string;
  buyerName: string;
  buyerEmail: string;
  buyerPhone: string;
  deliveryAddress: string;
  deliveryDistrict: string;
  quantityKg: number;
  pricePerKg: number;
  deliveryCharge: number;
  totalAmount: number;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  tranId: string;
  statusHistory?: OrderStatusHistoryEntry[];
  createdAt: Date;
}

export type OrderDocument = HydratedDocument<Order>;

const orderStatusHistorySchema = new Schema<OrderStatusHistoryEntry>(
  {
    status: {
      type: String,
      enum: {
        values: ORDER_STATUSES,
        message:
          "Status history value must be one of: pending, confirmed, dispatched, delivered, failed, cancelled.",
      },
      required: true,
    },
    changedAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
    note: {
      type: String,
      trim: true,
      maxlength: [300, "Status note cannot exceed 300 characters."],
    },
  },
  { _id: false }
);

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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

function isValidDate(value: Date): boolean {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

export const orderSchema = new Schema<Order>(
  {
    batchId: {
      type: Schema.Types.ObjectId,
      ref: "Batch",
      required: [true, "Batch reference is required."],
    },
    batchTitle: {
      type: String,
      required: [true, "Batch title is required."],
      trim: true,
      minlength: [2, "Batch title must be at least 2 characters."],
      maxlength: [200, "Batch title cannot exceed 200 characters."],
    },
    cropName: {
      type: String,
      required: [true, "Crop name is required."],
      trim: true,
      minlength: [2, "Crop name must be at least 2 characters."],
      maxlength: [150, "Crop name cannot exceed 150 characters."],
    },
    image: {
      type: String,
      required: [true, "Order image URL is required."],
      trim: true,
      maxlength: [2048, "Order image URL cannot exceed 2048 characters."],
      validate: {
        validator: isHttpOrHttpsUrl,
        message: "Order image must be a valid HTTP or HTTPS URL.",
      },
    },
    harvestDate: {
      type: Date,
      required: [true, "Harvest date is required."],
      validate: {
        validator: isValidDate,
        message: "Harvest date must be a valid date.",
      },
    },
    operatorEmail: {
      type: String,
      required: [true, "Operator email is required."],
      trim: true,
      lowercase: true,
      maxlength: [254, "Operator email cannot exceed 254 characters."],
      match: [EMAIL_PATTERN, "Operator email must be a valid email address."],
    },
    farmName: {
      type: String,
      required: [true, "Farm name is required."],
      trim: true,
      minlength: [1, "Farm name cannot be empty."],
      maxlength: [150, "Farm name cannot exceed 150 characters."],
    },
    buyerName: {
      type: String,
      required: [true, "Buyer name is required."],
      trim: true,
      minlength: [1, "Buyer name cannot be empty."],
      maxlength: [150, "Buyer name cannot exceed 150 characters."],
    },
    buyerEmail: {
      type: String,
      required: [true, "Buyer email is required."],
      trim: true,
      lowercase: true,
      maxlength: [254, "Buyer email cannot exceed 254 characters."],
      match: [EMAIL_PATTERN, "Buyer email must be a valid email address."],
    },
    buyerPhone: {
      type: String,
      required: [true, "Buyer phone is required."],
      trim: true,
      minlength: [1, "Buyer phone cannot be empty."],
      maxlength: [30, "Buyer phone cannot exceed 30 characters."],
    },
    deliveryAddress: {
      type: String,
      required: [true, "Delivery address is required."],
      trim: true,
      minlength: [1, "Delivery address cannot be empty."],
      maxlength: [500, "Delivery address cannot exceed 500 characters."],
    },
    deliveryDistrict: {
      type: String,
      required: [true, "Delivery district is required."],
      trim: true,
      minlength: [2, "Delivery district must be at least 2 characters."],
      maxlength: [80, "Delivery district cannot exceed 80 characters."],
    },
    quantityKg: {
      type: Number,
      required: [true, "Quantity (kg) is required."],
      validate: {
        validator: isPositiveFiniteNumber,
        message: "Quantity (kg) must be a positive number.",
      },
    },
    pricePerKg: {
      type: Number,
      required: [true, "Price per kg is required."],
      validate: {
        validator: isPositiveFiniteNumber,
        message: "Price per kg must be a positive number.",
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
    totalAmount: {
      type: Number,
      required: [true, "Total amount is required."],
      validate: {
        validator: isPositiveFiniteNumber,
        message: "Total amount must be a positive number.",
      },
    },
    status: {
      type: String,
      enum: {
        values: ORDER_STATUSES,
        message:
          "Status must be one of: pending, confirmed, dispatched, delivered, failed, cancelled.",
      },
      default: "pending",
      required: true,
    },
    paymentStatus: {
      type: String,
      enum: {
        values: PAYMENT_STATUSES,
        message: "Payment status must be one of: unpaid, paid, refund_pending.",
      },
      default: "unpaid",
      required: true,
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
      unique: true,
    },
    statusHistory: {
      type: [orderStatusHistorySchema],
      default: [],
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: "orders",
  }
);

export const OrderModel: Model<Order> = model<Order>(
  "Order",
  orderSchema,
  "orders"
);
