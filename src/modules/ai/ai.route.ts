import { Router } from "express";
import { verifyToken } from "../../middleware/authenticate.js";
import { verifyUser } from "../../middleware/authorize.js";
import { handleAssistant } from "./ai.controller.js";

export const aiRouter = Router();

aiRouter.post("/assistant", verifyToken, verifyUser, handleAssistant);
