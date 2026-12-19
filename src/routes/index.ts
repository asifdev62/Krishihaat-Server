import { Router } from "express";
import { cropRouter } from "../modules/crop/crop.route.js";

export const apiRouter = Router();

apiRouter.use("/crops", cropRouter);
