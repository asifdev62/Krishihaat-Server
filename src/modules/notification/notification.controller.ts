import type { NextFunction, Request, Response } from "express";
import { getRequestAuth, getRequestUser } from "../../types/express.js";
import {
  NotificationServiceError,
  listNotificationsForUser,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationServiceErrorCode,
} from "./notification.service.js";

const NOTIFICATION_ERROR_STATUS: Record<NotificationServiceErrorCode, number> = {
  NOTIFICATION_INVALID_INPUT: 400,
  NOTIFICATION_INVALID_ID: 400,
  NOTIFICATION_NOT_FOUND: 404,
  NOTIFICATION_DATABASE_ERROR: 500,
};

class NotificationHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "NotificationHttpError";
    this.status = status;
  }
}

function toHttpError(error: unknown): NotificationHttpError {
  if (error instanceof NotificationHttpError) {
    return error;
  }

  if (error instanceof NotificationServiceError) {
    const status = NOTIFICATION_ERROR_STATUS[error.code] ?? 500;
    const message = status >= 500 ? "Internal server error." : error.message;
    return new NotificationHttpError(status, message);
  }

  return new NotificationHttpError(500, "Internal server error.");
}

function getAuthenticatedEmail(req: Request): string {
  const user = getRequestUser(req);
  const auth = getRequestAuth(req);
  const email = user?.email ?? auth?.email;

  if (!email) {
    throw new NotificationHttpError(401, "Authentication is required.");
  }

  return email;
}

function getNotificationIdParam(req: Request): string {
  const id = req.params.id;
  if (typeof id !== "string") {
    throw new NotificationHttpError(400, "Invalid notification ID.");
  }

  return id;
}

export async function getMyNotifications(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const email = getAuthenticatedEmail(req);
    const data = await listNotificationsForUser(email);

    res.status(200).json({
      success: true,
      message: "Notifications retrieved successfully.",
      data,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function markNotificationReadHandler(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const email = getAuthenticatedEmail(req);
    const notification = await markNotificationRead(
      email,
      getNotificationIdParam(req)
    );

    res.status(200).json({
      success: true,
      message: "Notification marked as read.",
      data: { notification },
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function markAllNotificationsReadHandler(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const email = getAuthenticatedEmail(req);
    const modifiedCount = await markAllNotificationsRead(email);

    res.status(200).json({
      success: true,
      message: "All notifications marked as read.",
      data: { modifiedCount },
    });
  } catch (error) {
    next(toHttpError(error));
  }
}
