import { Router } from "express";
import { verifyToken } from "../../middleware/authenticate.js";
import { verifyAdmin } from "../../middleware/authorize.js";
import {
  createCrop,
  deleteCrop,
  getAllCrops,
  getCropById,
  updateCrop,
} from "./crop.controller.js";

export const cropRouter = Router();

cropRouter.get("/", getAllCrops);
cropRouter.get("/:id", getCropById);
cropRouter.post("/", verifyToken, verifyAdmin, createCrop);
cropRouter.patch("/:id", verifyToken, verifyAdmin, updateCrop);
cropRouter.delete("/:id", verifyToken, verifyAdmin, deleteCrop);
