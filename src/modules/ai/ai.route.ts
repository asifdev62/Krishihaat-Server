import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import { handleAssistant } from "./ai.controller.js";

export const aiRouter = Router();

aiRouter.post(
  "/assistant",
  authenticate,
  requireRole("user"),
  handleAssistant
);
