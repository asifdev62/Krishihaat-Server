import { Router } from "express";
import { handlePaymentSuccess } from "./payment.controller.js";

export const paymentRouter = Router();

// Public SSLCommerz gateway callback; authentication is intentionally not required.
paymentRouter.post("/success", handlePaymentSuccess);
