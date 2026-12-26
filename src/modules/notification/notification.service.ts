import mongoose, { Types } from "mongoose";
import { sendNotificationEmail } from "./notification.email.js";
import {
  NotificationModel,
  type Notification,
  type NotificationType,
} from "./notification.model.js";

export type NotificationServiceErrorCode =
  | "NOTIFICATION_INVALID_INPUT"
  | "NOTIFICATION_INVALID_ID"
  | "NOTIFICATION_NOT_FOUND"
  | "NOTIFICATION_DATABASE_ERROR";

export class NotificationServiceError extends Error {
  readonly code: NotificationServiceErrorCode;

  constructor(code: NotificationServiceErrorCode, message: string) {
    super(message);
    this.name = "NotificationServiceError";
    this.code = code;
  }
}

export interface CreateNotificationInput {
  userEmail: string;
  type: NotificationType;
  title: string;
  message: string;
  orderId?: Types.ObjectId | string;
  batchId?: Types.ObjectId | string;
}

export interface NotificationRecord {
  _id: Types.ObjectId | string;
  userEmail?: string;
  type: NotificationType;
  title: string;
  message: string;
  orderId?: Types.ObjectId | string;
  batchId?: Types.ObjectId | string;
  readAt?: Date | null;
  createdAt: Date;
}

export interface NotificationSummary {
  _id: string;
  type: NotificationType;
  title: string;
  message: string;
  orderId?: string;
  batchId?: string;
  readAt: Date | null;
  createdAt: Date;
}

export interface NotificationListResult {
  notifications: NotificationSummary[];
  unreadCount: number;
}

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const DEFAULT_LIST_LIMIT = 30;
const MAX_LIST_LIMIT = 50;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeEmail(value: unknown): string {
  if (typeof value !== "string") {
    throw new NotificationServiceError(
      "NOTIFICATION_INVALID_INPUT",
      "A valid user email is required."
    );
  }

  const normalized = value.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(normalized)) {
    throw new NotificationServiceError(
      "NOTIFICATION_INVALID_INPUT",
      "A valid user email is required."
    );
  }

  return normalized;
}

function toIdString(value: unknown): string | undefined {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }

  if (value instanceof Types.ObjectId) {
    return value.toString();
  }

  if (isRecord(value) && "_id" in value) {
    return toIdString(value._id);
  }

  return undefined;
}

function toNotificationSummary(
  notification: NotificationRecord
): NotificationSummary {
  const summary: NotificationSummary = {
    _id: toIdString(notification._id) ?? "",
    type: notification.type,
    title: notification.title,
    message: notification.message,
    readAt: notification.readAt ?? null,
    createdAt: notification.createdAt,
  };

  const orderId = toIdString(notification.orderId);
  if (orderId) {
    summary.orderId = orderId;
  }

  const batchId = toIdString(notification.batchId);
  if (batchId) {
    summary.batchId = batchId;
  }

  return summary;
}

function parseNotificationId(value: unknown): Types.ObjectId {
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

  throw new NotificationServiceError(
    "NOTIFICATION_INVALID_ID",
    "Invalid notification ID."
  );
}

/**
 * Create a single notification. Notification delivery must never break the
 * business operation that triggered it, so failures are logged and swallowed.
 * When there is no active MongoDB connection (for example in isolated unit
 * tests), the write is skipped instead of buffering a Mongoose operation.
 */
export async function createNotification(
  input: CreateNotificationInput
): Promise<NotificationSummary | null> {
  if (mongoose.connection.readyState !== 1) {
    return null;
  }

  const email = input.userEmail.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) {
    return null;
  }

  try {
    const title = input.title.trim().slice(0, 200);
    const message = input.message.trim().slice(0, 1000);

    const created = await NotificationModel.create({
      userEmail: email,
      type: input.type,
      title,
      message,
      ...(input.orderId ? { orderId: input.orderId } : {}),
      ...(input.batchId ? { batchId: input.batchId } : {}),
    });

    // Email delivery is optional and best-effort; the in-app record is already
    // saved, so a failed or unconfigured provider never affects the caller.
    await sendNotificationEmail({
      to: email,
      title,
      message,
      type: input.type,
    });

    return toNotificationSummary(created as unknown as NotificationRecord);
  } catch (error) {
    console.error("Failed to create notification:", error);
    return null;
  }
}

export async function createNotifications(
  inputs: CreateNotificationInput[]
): Promise<void> {
  await Promise.all(inputs.map((input) => createNotification(input)));
}

export async function listNotificationsForUser(
  userEmail: string,
  limit?: number
): Promise<NotificationListResult> {
  const email = normalizeEmail(userEmail);
  const parsedLimit =
    typeof limit === "number" && Number.isInteger(limit) && limit > 0
      ? Math.min(limit, MAX_LIST_LIMIT)
      : DEFAULT_LIST_LIMIT;

  try {
    const [records, unreadCount] = await Promise.all([
      NotificationModel.find({ userEmail: email })
        .sort({ createdAt: -1, _id: -1 })
        .limit(parsedLimit)
        .lean<NotificationRecord[]>(),
      NotificationModel.countDocuments({
        userEmail: email,
        readAt: null,
      }).exec(),
    ]);

    return {
      notifications: records.map(toNotificationSummary),
      unreadCount,
    };
  } catch (error) {
    if (error instanceof NotificationServiceError) {
      throw error;
    }

    throw new NotificationServiceError(
      "NOTIFICATION_DATABASE_ERROR",
      "Unable to load notifications."
    );
  }
}

export async function markNotificationRead(
  userEmail: string,
  notificationId: Types.ObjectId | string
): Promise<NotificationSummary> {
  const email = normalizeEmail(userEmail);
  const targetId = parseNotificationId(notificationId);

  try {
    const updated = await NotificationModel.findOneAndUpdate(
      { _id: targetId, userEmail: email },
      { $set: { readAt: new Date() } },
      { new: true }
    )
      .lean<NotificationRecord | null>();

    if (!updated) {
      throw new NotificationServiceError(
        "NOTIFICATION_NOT_FOUND",
        "Notification not found."
      );
    }

    return toNotificationSummary(updated);
  } catch (error) {
    if (error instanceof NotificationServiceError) {
      throw error;
    }

    throw new NotificationServiceError(
      "NOTIFICATION_DATABASE_ERROR",
      "Unable to update the notification."
    );
  }
}

export async function markAllNotificationsRead(
  userEmail: string
): Promise<number> {
  const email = normalizeEmail(userEmail);

  try {
    const result = await NotificationModel.updateMany(
      { userEmail: email, readAt: null },
      { $set: { readAt: new Date() } }
    ).exec();

    return typeof result.modifiedCount === "number"
      ? result.modifiedCount
      : typeof result.matchedCount === "number"
        ? result.matchedCount
        : 0;
  } catch (error) {
    throw new NotificationServiceError(
      "NOTIFICATION_DATABASE_ERROR",
      "Unable to update notifications."
    );
  }
}

export type { Notification };
