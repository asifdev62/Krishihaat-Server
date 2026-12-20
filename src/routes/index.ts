import { Router } from "express";
import { batchRouter } from "../modules/batch/batch.route.js";
import { cropRouter } from "../modules/crop/crop.route.js";
import { orderRouter } from "../modules/order/order.route.js";
import { adminUserRouter } from "../modules/user/user.route.js";

export const apiRouter = Router();

apiRouter.use("/crops", cropRouter);
apiRouter.use("/batches", batchRouter);
apiRouter.use("/orders", orderRouter);
apiRouter.use("/admin/users", adminUserRouter);
