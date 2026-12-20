import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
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
cropRouter.post("/", authenticate, requireRole("admin"), createCrop);
cropRouter.patch("/:id", authenticate, requireRole("admin"), updateCrop);
cropRouter.delete("/:id", authenticate, requireRole("admin"), deleteCrop);
