import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import { getAllUsers, verifyOperator } from "./user.controller.js";

export const adminUserRouter = Router();

adminUserRouter.get("/", authenticate, requireRole("admin"), getAllUsers);
adminUserRouter.patch(
  "/:id/verify",
  authenticate,
  requireRole("admin"),
  verifyOperator
);
