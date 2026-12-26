import {
  Schema,
  model,
  type HydratedDocument,
  type Model,
  type Types,
} from "mongoose";

export const NOTIFICATION_TYPES = [
  "order_placed",
  "order_confirmed",
  "order_dispatched",
  "order_delivered",
  "order_cancelled",
  "order_failed",
  "payment_succeeded",
  "payment_failed",
  "payment_cancelled",
  "refund_pending",
  "new_order",
  "review_received",
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface Notification {
  userEmail: string;
  type: NotificationType;
  title: string;
  message: string;
  orderId?: Types.ObjectId;
  batchId?: Types.ObjectId;
  readAt?: Date | null;
  createdAt: Date;
}

export type NotificationDocument = HydratedDocument<Notification>;

const notificationSchema = new Schema<Notification>(
  {
    userEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      index: true,
    },
    type: {
      type: String,
      enum: {
        values: NOTIFICATION_TYPES,
        message: "Invalid notification type.",
      },
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1000,
    },
    orderId: {
      type: Schema.Types.ObjectId,
      ref: "Order",
    },
    batchId: {
      type: Schema.Types.ObjectId,
      ref: "Batch",
    },
    readAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: "notifications",
  }
);

notificationSchema.index({ userEmail: 1, createdAt: -1 });
notificationSchema.index({ userEmail: 1, readAt: 1 });

export const NotificationModel: Model<Notification> = model<Notification>(
  "Notification",
  notificationSchema,
  "notifications"
);
