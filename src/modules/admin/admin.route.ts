import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import { getAdminBatches, getAdminStats } from "./admin.controller.js";

export const adminRouter = Router();

adminRouter.get("/stats", authenticate, requireRole("admin"), getAdminStats);
adminRouter.get("/batches", authenticate, requireRole("admin"), getAdminBatches);
