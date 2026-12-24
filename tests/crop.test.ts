import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Types } from "mongoose";
import type { NextFunction, Request, Response } from "express";
import {
  createCrop as createCropController,
  updateCrop as updateCropController,
} from "../src/modules/crop/crop.controller.js";
import {
  CROP_CATEGORIES,
  CropModel,
  cropSchema,
} from "../src/modules/crop/crop.model.js";
import {
  CropServiceError,
  createCrop,
  getAllCrops,
  updateCrop,
} from "../src/modules/crop/crop.service.js";

type JsonResult = {
  status: number;
  payload: unknown;
  nextError: unknown;
};

const restorers: Array<() => void> = [];

function patchMethod<T extends object, K extends keyof T>(
  target: T,
  key: K,
  replacement: T[K]
): void {
  const hadOwn = Object.prototype.hasOwnProperty.call(target, key);
  const original = target[key];

  target[key] = replacement;

  restorers.push(() => {
    if (hadOwn) {
      target[key] = original;
    } else {
      delete target[key];
    }
  });
}

function mockSaveValidationOnly(): void {
  patchMethod(
    CropModel.prototype,
    "save",
    (async function (this: CropModel) {
      await this.validate();
      return this;
    }) as never
  );
}

function createJsonResponse(): {
  res: Response;
  getStatus: () => number;
  getPayload: () => unknown;
} {
  let statusCode = 200;
  let payload: unknown;

  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(body: unknown) {
      payload = body;
      return res;
    },
  } as unknown as Response;

  return {
    res,
    getStatus: () => statusCode,
    getPayload: () => payload,
  };
}

async function callHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>,
  body: unknown,
  params: Record<string, string> = {}
): Promise<JsonResult> {
  const { res, getStatus, getPayload } = createJsonResponse();
  let nextError: unknown;
  const next = ((error?: unknown) => {
    nextError = error;
  }) as NextFunction;

  await handler(
    { params, query: {}, body } as unknown as Request,
    res,
    next
  );

  return {
    status: getStatus(),
    payload: getPayload(),
    nextError,
  };
}

afterEach(() => {
  while (restorers.length > 0) {
    restorers.pop()?.();
  }
});

test("Crop schema exposes the six exact categories and a single-string season", async () => {
  assert.deepEqual([...CROP_CATEGORIES], [
    "Fruit",
    "Vegetable",
    "Rice & Grain",
    "Fish",
    "Honey & Dairy",
    "Spice",
  ]);
  assert.equal(cropSchema.path("season")?.instance, "String");
  assert.equal(cropSchema.path("seasons"), undefined);
  assert.equal(cropSchema.path("slug"), undefined);
  assert.equal(cropSchema.path("varieties"), undefined);
  assert.equal(cropSchema.path("originDistricts"), undefined);

  for (const category of CROP_CATEGORIES) {
    const crop = new CropModel({
      name: `${category} harvest crop`,
      category,
      season: "May to July",
      image: "https://example.com/crops/seasonal.jpg",
    });

    await crop.validate();
    assert.equal(crop.category, category);
    assert.equal(crop.season, "May to July");
    assert.equal(crop.isActive, true);
  }

  const minimalCrop = new CropModel({
    name: "Minimal Crop",
    category: "Spice",
  });
  await minimalCrop.validate();
  assert.equal(minimalCrop.isActive, true);
});

test("Crop schema rejects invalid and legacy category labels", async () => {
  const invalidCategories = [
    "Fruits",
    "Vegetables",
    "Rice & Grains",
    "Spices",
    "Fish & Seafood",
    "Honey & Natural Sweeteners",
    "fruit",
    "vegetable",
    "Other",
  ];

  for (const category of invalidCategories) {
    const crop = new CropModel({
      name: `Invalid ${category} crop`,
      category: category as never,
    });

    await assert.rejects(
      () => crop.validate(),
      (error: unknown) =>
        error instanceof Error &&
        "errors" in error &&
        "category" in (error as { errors: Record<string, unknown> }).errors
    );
  }
});

test("Crop schema rejects legacy season arrays while accepting a single string", async () => {
  const cropWithArraySeason = new CropModel({
    name: "Legacy Season Crop",
    category: "Fruit",
    season: ["May to July", "Summer"] as unknown as string,
  });

  await assert.rejects(
    () => cropWithArraySeason.validate(),
    (error: unknown) =>
      error instanceof Error &&
      "errors" in error &&
      "season" in (error as { errors: Record<string, unknown> }).errors
  );

  const cropWithStringSeason = new CropModel({
    name: "String Season Crop",
    category: "Fruit",
    season: "  May to July  ",
  });
  await cropWithStringSeason.validate();
  assert.equal(cropWithStringSeason.season, "May to July");
});

test("crop creation and update persist a String season across all six categories", async () => {
  mockSaveValidationOnly();

  for (const category of CROP_CATEGORIES) {
    const created = await createCrop({
      name: `${category} crop`,
      category,
      season: "May to July",
      description: "Fresh seasonal produce.",
    });

    assert.equal(created.category, category);
    assert.equal(created.season, "May to July");
    assert.equal(created.isActive, true);
  }

  const cropId = new Types.ObjectId();
  const existing = new CropModel({
    _id: cropId,
    name: "Existing Mango",
    category: "Fruit",
    season: "May to June",
  });

  patchMethod(
    CropModel,
    "findById",
    ((id: unknown) => ({
      async exec() {
        return String(id) === cropId.toString() ? existing : null;
      },
    })) as never
  );

  const updated = await updateCrop(cropId.toString(), {
    category: "Honey & Dairy",
    season: "June to August",
  });

  assert.equal(updated.category, "Honey & Dairy");
  assert.equal(updated.season, "June to August");
});

test("crop service rejects a non-string season before saving", async () => {
  let saveCalls = 0;
  patchMethod(
    CropModel.prototype,
    "save",
    (async function (this: CropModel) {
      saveCalls += 1;
      return this;
    }) as never
  );

  await assert.rejects(
    () =>
      createCrop({
        name: "Invalid Season Crop",
        category: "Fruit",
        season: 123 as never,
      }),
    (error: unknown) =>
      error instanceof CropServiceError &&
      error.code === "CROP_VALIDATION_ERROR" &&
      error.fieldErrors?.season !== undefined
  );
  assert.equal(saveCalls, 0);
});

test("crop service rejects an invalid category filter", async () => {
  await assert.rejects(
    () => getAllCrops({ category: "Fruits" }),
    (error: unknown) =>
      error instanceof CropServiceError &&
      error.code === "CROP_VALIDATION_ERROR"
  );
});

test("crop controllers return 400 for invalid categories and legacy season arrays", async () => {
  mockSaveValidationOnly();

  const invalidCategory = await callHandler(createCropController, {
    name: "Legacy Fruit Crop",
    category: "Fruits",
    season: "May to July",
  });
  const categoryError = invalidCategory.nextError as {
    status: number;
    message: string;
  };
  assert.equal(categoryError.status, 400);
  assert.equal(categoryError.message, "Crop validation failed.");

  const invalidSeason = await callHandler(createCropController, {
    name: "Legacy Season Crop",
    category: "Fruit",
    season: ["May to July"],
  });
  const seasonError = invalidSeason.nextError as {
    status: number;
    message: string;
  };
  assert.equal(seasonError.status, 400);
  assert.equal(seasonError.message, "Crop validation failed.");

  const validCreate = await callHandler(createCropController, {
    name: "Valid Spice Crop",
    category: "Spice",
    season: "November to January",
  });
  assert.equal(validCreate.nextError, undefined);
  assert.equal(validCreate.status, 201);

  const cropId = new Types.ObjectId();
  const existing = new CropModel({
    _id: cropId,
    name: "Editable Crop",
    category: "Fruit",
    season: "May to June",
  });
  patchMethod(
    CropModel,
    "findById",
    ((id: unknown) => ({
      async exec() {
        return String(id) === cropId.toString() ? existing : null;
      },
    })) as never
  );

  const validUpdate = await callHandler(
    updateCropController,
    {
      season: "April to June",
    },
    { id: cropId.toString() }
  );
  assert.equal(validUpdate.nextError, undefined);
  assert.equal(validUpdate.status, 200);
});
