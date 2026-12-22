import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireVerifiedOperator } from "../../middleware/authorize.js";
import {
  createBatch,
  deleteBatch,
  getAllBatches,
  getBatchById,
  getBatchOrders,
  updateBatch,
  updateBatchStatus,
} from "./batch.controller.js";

export const batchRouter = Router();

batchRouter.get("/", getAllBatches);
batchRouter.get(
  "/:id/orders",
  authenticate,
  requireVerifiedOperator(),
  getBatchOrders
);
batchRouter.patch(
  "/:id/status",
  authenticate,
  requireVerifiedOperator(),
  updateBatchStatus
);
batchRouter.get("/:id", getBatchById);
batchRouter.post("/", authenticate, requireVerifiedOperator(), createBatch);
batchRouter.patch("/:id", authenticate, requireVerifiedOperator(), updateBatch);
batchRouter.delete(
  "/:id",
  authenticate,
  requireVerifiedOperator(),
  deleteBatch
);
