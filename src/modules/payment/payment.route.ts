import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import {
  handleGetMyPayments,
  handlePaymentCancel,
  handlePaymentFail,
  handlePaymentSuccess,
} from "./payment.controller.js";

export const paymentRouter = Router();

// Public SSLCommerz gateway callbacks; authentication is intentionally not required.
paymentRouter.post("/success", handlePaymentSuccess);
paymentRouter.post("/fail", handlePaymentFail);
paymentRouter.post("/cancel", handlePaymentCancel);

// Buyer payment history.
paymentRouter.get("/my", authenticate, requireRole("user"), handleGetMyPayments);
