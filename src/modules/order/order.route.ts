import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import {
  createOrder,
  getMyOrders,
  getOrderById,
} from "./order.controller.js";

export const orderRouter = Router();

orderRouter.post("/", authenticate, requireRole("user"), createOrder);
orderRouter.get("/my", authenticate, requireRole("user"), getMyOrders);
orderRouter.get("/:id", authenticate, requireRole("user"), getOrderById);
