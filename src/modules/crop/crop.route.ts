import { Router } from "express";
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
cropRouter.post("/", createCrop);
cropRouter.patch("/:id", updateCrop);
cropRouter.delete("/:id", deleteCrop);
