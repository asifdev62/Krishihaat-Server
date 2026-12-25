import { Router } from "express";
import { verifyToken } from "../../middleware/authenticate.js";
import { verifyAdmin } from "../../middleware/authorize.js";
import { getAllUsers, verifyOperator } from "./user.controller.js";

export const adminUserRouter = Router();

adminUserRouter.get("/", verifyToken, verifyAdmin, getAllUsers);
adminUserRouter.patch("/:id/verify", verifyToken, verifyAdmin, verifyOperator);
