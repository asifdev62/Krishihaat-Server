import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireVerifiedOperator } from "../../middleware/authorize.js";
import {
  getOperatorBatches,
  getOperatorStats,
} from "./operator.controller.js";

export const operatorRouter = Router();

operatorRouter.get(
  "/stats",
  authenticate,
  requireVerifiedOperator(),
  getOperatorStats
);
operatorRouter.get(
  "/batches",
  authenticate,
  requireVerifiedOperator(),
  getOperatorBatches
);
