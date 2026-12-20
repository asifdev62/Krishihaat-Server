import { Router } from "express";
import { cropRouter } from "../modules/crop/crop.route.js";
import { adminUserRouter } from "../modules/user/user.route.js";

export const apiRouter = Router();

apiRouter.use("/crops", cropRouter);
apiRouter.use("/admin/users", adminUserRouter);
