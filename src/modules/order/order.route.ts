import { Router } from "express";
import { verifyToken } from "../../middleware/authenticate.js";
import { verifyUser } from "../../middleware/authorize.js";
import {
  cancelOrder,
  createOrder,
  getMyOrders,
  getOrderById,
  payOrder,
} from "./order.controller.js";

export const orderRouter = Router();

orderRouter.post("/", verifyToken, verifyUser, createOrder);
orderRouter.get("/my", verifyToken, verifyUser, getMyOrders);
orderRouter.post("/:id/pay", verifyToken, verifyUser, payOrder);
orderRouter.post("/:id/cancel", verifyToken, verifyUser, cancelOrder);
orderRouter.get("/:id", verifyToken, verifyUser, getOrderById);
