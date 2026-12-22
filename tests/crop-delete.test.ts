import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import mongoose, { Types } from "mongoose";
import type { NextFunction, Request, Response } from "express";
import { deleteCrop as deleteCropController } from "../src/modules/crop/crop.controller.js";
import { CropModel } from "../src/modules/crop/crop.model.js";
import { BatchModel } from "../src/modules/batch/batch.model.js";

type FakeCrop = {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  isActive: boolean;
};

type FakeBatch = {
  _id: Types.ObjectId;
  cropId: Types.ObjectId;
  title: string;
};

type FindOneCall = {
  query: Record<string, unknown>;
};

const restorers: Array<() => void> = [];
let crops: FakeCrop[] = [];
let workingCrops: FakeCrop[] = [];
let workingBatches: FakeBatch[] = [];
let startSessionCalls = 0;
let endSessionCalls = 0;
let findByIdAndDeleteCalls = 0;
let batchFindOneCalls: FindOneCall[] = [];
let sessionUsages: unknown[] = [];
let failDelete = false;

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

function valuesEqual(first: unknown, second: unknown): boolean {
  if (first instanceof Types.ObjectId && second instanceof Types.ObjectId) {
    return first.equals(second);
  }

  if (first instanceof Types.ObjectId && typeof second === "string") {
    return first.toHexString() === second.toLowerCase();
  }

  if (typeof first === "string" && second instanceof Types.ObjectId) {
    return first.toLowerCase() === second.toHexString();
  }

  return first === second;
}

function createFakeSession(): {
  session: {
    withTransaction: (callback: () => Promise<unknown>) => Promise<unknown>;
    endSession: () => Promise<void>;
  };
} {
  const session = {
    async withTransaction(callback: () => Promise<unknown>) {
      const snapshotCrops = workingCrops.map((crop) => ({ ...crop }));
      const snapshotBatches = workingBatches.map((batch) => ({ ...batch }));

      try {
        return await callback();
      } catch (error) {
        workingCrops = snapshotCrops;
        workingBatches = snapshotBatches;
        throw error;
      }
    },
    async endSession() {
      endSessionCalls += 1;
    },
  };

  return { session };
}

function installCropDeleteMocks(): void {
  patchMethod(
    mongoose.connection,
    "startSession",
    (async () => {
      startSessionCalls += 1;
      return createFakeSession().session;
    }) as never
  );

  patchMethod(
    CropModel,
    "findById",
    ((id: unknown) => {
      const chain = {
        session(session: unknown) {
          sessionUsages.push(session);
          return chain;
        },
        select() {
          return chain;
        },
        async lean() {
          const found = workingCrops.find((crop) =>
            valuesEqual(crop._id, id)
          );

          return found ? { _id: found._id } : null;
        },
      };

      return chain;
    }) as never
  );

  patchMethod(
    CropModel,
    "findByIdAndDelete",
    ((id: unknown) => {
      findByIdAndDeleteCalls += 1;

      const chain = {
        session(session: unknown) {
          sessionUsages.push(session);
          return chain;
        },
        async exec() {
          if (failDelete) {
            throw new Error("Simulated raw database failure with sensitive details.");
          }

          const index = workingCrops.findIndex((crop) =>
            valuesEqual(crop._id, id)
          );

          if (index === -1) {
            return null;
          }

          const [deleted] = workingCrops.splice(index, 1);
          return deleted;
        },
      };

      return chain;
    }) as never
  );

  patchMethod(
    BatchModel,
    "findOne",
    ((query: Record<string, unknown>) => {
      batchFindOneCalls.push({ query: { ...query } });

      const chain = {
        session(session: unknown) {
          sessionUsages.push(session);
          return chain;
        },
        select() {
          return chain;
        },
        async lean() {
          const found = workingBatches.find((batch) =>
            valuesEqual(batch.cropId, query.cropId)
          );

          return found ? { _id: found._id } : null;
        },
      };

      return chain;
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

function createRequest(id: string): Request {
  return {
    auth: {
      userId: new Types.ObjectId().toString(),
      role: "admin",
      isVerified: true,
    },
    params: { id },
    query: {},
    body: {},
  } as unknown as Request;
}

async function callDeleteCrop(id: string): Promise<{
  status: number;
  payload: unknown;
  nextError: unknown;
}> {
  const { res, getStatus, getPayload } = createJsonResponse();
  let nextError: unknown;
  const next = ((error?: unknown) => {
    nextError = error;
  }) as NextFunction;

  await deleteCropController(createRequest(id), res, next);

  return {
    status: getStatus(),
    payload: getPayload(),
    nextError,
  };
}

function createCrop(name: string): FakeCrop {
  return {
    _id: new Types.ObjectId(),
    name,
    slug: name.toLowerCase().replace(/\s+/g, "-"),
    isActive: true,
  };
}

function createBatch(cropId: Types.ObjectId): FakeBatch {
  return {
    _id: new Types.ObjectId(),
    cropId,
    title: "Reference Batch",
  };
}

beforeEach(() => {
  crops = [];
  workingCrops = [];
  workingBatches = [];
  startSessionCalls = 0;
  endSessionCalls = 0;
  findByIdAndDeleteCalls = 0;
  batchFindOneCalls = [];
  sessionUsages = [];
  failDelete = false;
  installCropDeleteMocks();
});

afterEach(() => {
  restorers.splice(0).reverse().forEach((restore) => restore());
});

test("DELETE /api/crops/:id returns 409 and keeps the crop when a batch references it", async () => {
  const crop = createCrop("Mango");
  crops = [crop];
  workingCrops = crops.map((entry) => ({ ...entry }));
  workingBatches = [createBatch(crop._id)];

  const result = await callDeleteCrop(crop._id.toHexString());
  const error = result.nextError as { status?: number; message?: string };

  assert.equal(error.status, 409);
  assert.equal(
    error.message,
    "Cannot delete a crop that is in use by existing batches."
  );
  assert.equal(findByIdAndDeleteCalls, 0);
  assert.equal(batchFindOneCalls.length, 1);
  assert.equal(
    valuesEqual(batchFindOneCalls[0].query.cropId, crop._id),
    true
  );
  assert.ok(
    workingCrops.some((entry) => entry._id.equals(crop._id)),
    "Referenced crop must remain in the collection."
  );
  assert.equal(startSessionCalls, 1);
  assert.equal(endSessionCalls, 1);
  assert.ok(sessionUsages.length >= 2);
  assert.ok(sessionUsages.every((session) => session === sessionUsages[0]));
});

test("DELETE /api/crops/:id deletes an unused crop and preserves the existing response", async () => {
  const unusedCrop = createCrop("Potato");
  const otherCrop = createCrop("Tomato");
  crops = [unusedCrop, otherCrop];
  workingCrops = crops.map((entry) => ({ ...entry }));
  workingBatches = [createBatch(otherCrop._id)];

  const result = await callDeleteCrop(unusedCrop._id.toHexString());

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);
  assert.deepEqual(result.payload, {
    success: true,
    message: "Crop deleted successfully.",
    data: unusedCrop,
  });
  assert.equal(findByIdAndDeleteCalls, 1);
  assert.equal(batchFindOneCalls.length, 1);
  assert.equal(
    workingCrops.some((entry) => entry._id.equals(unusedCrop._id)),
    false
  );
  assert.ok(
    workingCrops.some((entry) => entry._id.equals(otherCrop._id)),
    "Unrelated crops must not be modified."
  );
  assert.equal(startSessionCalls, 1);
  assert.equal(endSessionCalls, 1);
  assert.ok(sessionUsages.length >= 3);
  assert.ok(sessionUsages.every((session) => session === sessionUsages[0]));
});

test("DELETE /api/crops/:id returns 404 for a missing crop", async () => {
  const missingId = new Types.ObjectId();
  workingCrops = [createCrop("Existing Crop")];

  const result = await callDeleteCrop(missingId.toHexString());
  const error = result.nextError as { status?: number; message?: string };

  assert.equal(error.status, 404);
  assert.equal(error.message, "Crop not found.");
  assert.equal(batchFindOneCalls.length, 0);
  assert.equal(findByIdAndDeleteCalls, 0);
  assert.equal(startSessionCalls, 1);
  assert.equal(endSessionCalls, 1);
});

test("DELETE /api/crops/:id rejects an invalid crop ID without starting a transaction", async () => {
  const result = await callDeleteCrop("not-a-valid-object-id");
  const error = result.nextError as { status?: number; message?: string };

  assert.equal(error.status, 400);
  assert.equal(error.message, "Invalid crop ID.");
  assert.equal(startSessionCalls, 0);
  assert.equal(endSessionCalls, 0);
  assert.equal(findByIdAndDeleteCalls, 0);
});

test("DELETE /api/crops/:id maps deletion database failures to safe 500 errors", async () => {
  const unusedCrop = createCrop("Spinach");
  workingCrops = [{ ...unusedCrop }];
  failDelete = true;

  const result = await callDeleteCrop(unusedCrop._id.toHexString());
  const error = result.nextError as { status?: number; message?: string };

  assert.equal(error.status, 500);
  assert.equal(error.message, "Internal server error.");
  assert.ok(!error.message?.includes("sensitive"));
  assert.equal(startSessionCalls, 1);
  assert.equal(endSessionCalls, 1);
});
