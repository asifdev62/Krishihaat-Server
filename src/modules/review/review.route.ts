import { Router } from "express";
import { verifyToken } from "../../middleware/authenticate.js";
import { verifyUser } from "../../middleware/authorize.js";
import {
  createReview,
  getBatchReviews,
  getMyReviews,
} from "./review.controller.js";

export const reviewRouter = Router();

reviewRouter.get("/my", verifyToken, verifyUser, getMyReviews);
reviewRouter.get("/batch/:batchId", getBatchReviews);
reviewRouter.post("/", verifyToken, verifyUser, createReview);
