import { Router } from "express";
import { verifyToken } from "../../middleware/authenticate.js";
import { verifyOperator } from "../../middleware/authorize.js";
import {
  createBatch,
  deleteBatch,
  getAllBatches,
  getBatchById,
  getBatchOrders,
  getHarvestCalendar,
  updateBatch,
  updateBatchStatus,
} from "./batch.controller.js";

export const batchRouter = Router();

batchRouter.get("/", getAllBatches);
batchRouter.get("/calendar", getHarvestCalendar);
batchRouter.get("/:id/orders", verifyToken, verifyOperator, getBatchOrders);
batchRouter.patch("/:id/status", verifyToken, verifyOperator, updateBatchStatus);
batchRouter.get("/:id", getBatchById);
batchRouter.post("/", verifyToken, verifyOperator, createBatch);
batchRouter.patch("/:id", verifyToken, verifyOperator, updateBatch);
batchRouter.delete("/:id", verifyToken, verifyOperator, deleteBatch);
