import { Router } from "express";
import {
  handlePaymentCancel,
  handlePaymentFail,
  handlePaymentSuccess,
} from "./payment.controller.js";

export const paymentRouter = Router();

// Public SSLCommerz gateway callbacks; authentication is intentionally not required.
paymentRouter.post("/success", handlePaymentSuccess);
paymentRouter.post("/fail", handlePaymentFail);
paymentRouter.post("/cancel", handlePaymentCancel);
