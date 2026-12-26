import { Router } from "express";
import { aiRouter } from "../modules/ai/ai.route.js";
import { adminRouter } from "../modules/admin/admin.route.js";
import { batchRouter } from "../modules/batch/batch.route.js";
import { cropRouter } from "../modules/crop/crop.route.js";
import { notificationRouter } from "../modules/notification/notification.route.js";
import { operatorRouter } from "../modules/operator/operator.route.js";
import { orderRouter } from "../modules/order/order.route.js";
import {
  adminPaymentRouter,
  paymentRouter,
} from "../modules/payment/payment.route.js";
import { reviewRouter } from "../modules/review/review.route.js";
import { adminUserRouter } from "../modules/user/user.route.js";

export const apiRouter = Router();

apiRouter.use("/ai", aiRouter);
apiRouter.use("/crops", cropRouter);
apiRouter.use("/batches", batchRouter);
apiRouter.use("/operator", operatorRouter);
apiRouter.use("/orders", orderRouter);
apiRouter.use("/notifications", notificationRouter);
apiRouter.use("/reviews", reviewRouter);
apiRouter.use("/payments", paymentRouter);
apiRouter.use("/admin/payments", adminPaymentRouter);
apiRouter.use("/admin/users", adminUserRouter);
apiRouter.use("/admin", adminRouter);
