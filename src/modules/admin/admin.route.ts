import { Router } from "express";
import { verifyToken } from "../../middleware/authenticate.js";
import { verifyAdmin } from "../../middleware/authorize.js";
import { getAdminBatches, getAdminStats } from "./admin.controller.js";

export const adminRouter = Router();

adminRouter.get("/stats", verifyToken, verifyAdmin, getAdminStats);
adminRouter.get("/batches", verifyToken, verifyAdmin, getAdminBatches);
