import { Router } from "express";
import { verifyToken } from "../../middleware/authenticate.js";
import {
  getMyNotifications,
  markAllNotificationsReadHandler,
  markNotificationReadHandler,
} from "./notification.controller.js";

export const notificationRouter = Router();

notificationRouter.get("/", verifyToken, getMyNotifications);
notificationRouter.post(
  "/read-all",
  verifyToken,
  markAllNotificationsReadHandler
);
notificationRouter.patch("/:id/read", verifyToken, markNotificationReadHandler);
