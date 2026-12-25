import { Router } from "express";
import { verifyToken } from "../../middleware/authenticate.js";
import { verifyOperator } from "../../middleware/authorize.js";
import {
  getOperatorBatches,
  getOperatorStats,
} from "./operator.controller.js";

export const operatorRouter = Router();

operatorRouter.get("/stats", verifyToken, verifyOperator, getOperatorStats);
operatorRouter.get("/batches", verifyToken, verifyOperator, getOperatorBatches);
