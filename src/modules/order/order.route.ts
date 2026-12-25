import { Router } from "express";
import { verifyToken } from "../../middleware/authenticate.js";
import { verifyUser } from "../../middleware/authorize.js";
import {
  createOrder,
  getMyOrders,
  getOrderById,
} from "./order.controller.js";

export const orderRouter = Router();

orderRouter.post("/", verifyToken, verifyUser, createOrder);
orderRouter.get("/my", verifyToken, verifyUser, getMyOrders);
orderRouter.get("/:id", verifyToken, verifyUser, getOrderById);
