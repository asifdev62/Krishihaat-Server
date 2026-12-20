import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import { createOrder } from "./order.controller.js";

export const orderRouter = Router();

orderRouter.post("/", authenticate, requireRole("user"), createOrder);
