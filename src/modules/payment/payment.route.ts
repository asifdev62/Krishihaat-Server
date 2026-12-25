import { Router } from "express";
import { verifyToken } from "../../middleware/authenticate.js";
import { verifyAdmin, verifyUser } from "../../middleware/authorize.js";
import {
  handleGetAdminPayments,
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
paymentRouter.get("/my", verifyToken, verifyUser, handleGetMyPayments);

export const adminPaymentRouter = Router();

// Admin payment dashboard listing.
adminPaymentRouter.get("/", verifyToken, verifyAdmin, handleGetAdminPayments);
