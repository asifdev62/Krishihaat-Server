import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Types } from "mongoose";
import type { NextFunction, Request, Response } from "express";
import { authenticate } from "../src/middleware/authenticate.js";
import { batchRouter } from "../src/modules/batch/batch.route.js";
import {
  createBatch,
  getAllBatches,
  getBatchById,
  updateBatch,
} from "../src/modules/batch/batch.controller.js";
import { BatchModel } from "../src/modules/batch/batch.model.js";
import { getCropById } from "../src/modules/crop/crop.controller.js";
import {
  CROP_CATEGORIES,
  CropModel,
} from "../src/modules/crop/crop.model.js";
import { getOperatorBatches } from "../src/modules/operator/operator.controller.js";
import { UserModel } from "../src/modules/user/user.model.js";

type FakeUser = {
  _id: Types.ObjectId;
  name?: string;
  email?: string;
  role?: string;
  isVerified?: boolean;
  farmName?: string;
};

type FakeCrop = {
  _id: Types.ObjectId;
  name: string;
  category: string;
  season: string;
  image: string;
  description?: string;
  isActive: boolean;
  createdAt: Date;
};

type FakeBatch = Record<string, unknown> & {
  _id: Types.ObjectId;
  cropId: Types.ObjectId;
  cropName: string;
  category: string;
  title: string;
  description: string;
  image: string;
  district: string;
  harvestDate: Date;
  totalKg: number;
  availableKg: number;
  pricePerKg: number;
  minOrderKg: number;
  deliveryCharge: number;
  status: string;
  operatorName: string;
  operatorEmail: string;
  farmName: string;
  createdAt: Date;
};

type JsonResult = {
  status: number;
  payload: unknown;
  nextError: unknown;
};

type StoredBatchDocument = {
  validate: () => Promise<void>;
  toObject: () => Record<string, unknown>;
};

const restorers: Array<() => void> = [];
let users: FakeUser[] = [];
let crops: FakeCrop[] = [];
let batches: FakeBatch[] = [];
let cropLookupCalls: string[] = [];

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

function matchesQuery(
  record: Record<string, unknown>,
  query: Record<string, unknown>
): boolean {
  return Object.entries(query).every(([key, expected]) => {
    const actual = record[key];

    if (expected instanceof RegExp) {
      return expected.test(String(actual ?? ""));
    }

    if (
      expected &&
      typeof expected === "object" &&
      !Array.isArray(expected) &&
      !(expected instanceof Types.ObjectId) &&
      !(expected instanceof Date)
    ) {
      const operations = expected as Record<string, unknown>;

      if ("$gt" in operations) {
        return (
          typeof actual === "number" &&
          typeof operations.$gt === "number" &&
          actual > operations.$gt
        );
      }

      if ("$gte" in operations) {
        return (
          typeof actual === "number" &&
          typeof operations.$gte === "number" &&
          actual >= operations.$gte
        );
      }

      if ("$in" in operations && Array.isArray(operations.$in)) {
        return operations.$in.some(
          (candidate) => String(candidate) === String(actual)
        );
      }
    }

    return String(actual) === String(expected);
  });
}

function compareSortValues(first: unknown, second: unknown): number {
  if (first instanceof Date && second instanceof Date) {
    return first.getTime() - second.getTime();
  }

  if (typeof first === "number" && typeof second === "number") {
    return first - second;
  }

  return String(first ?? "").localeCompare(String(second ?? ""));
}

function sortBatches(
  records: FakeBatch[],
  sortSpec: Record<string, 1 | -1> | undefined
): FakeBatch[] {
  if (!sortSpec) {
    return records;
  }

  return [...records].sort((first, second) => {
    for (const [key, direction] of Object.entries(sortSpec)) {
      const difference = compareSortValues(first[key], second[key]);
      if (difference !== 0) {
        return difference * direction;
      }
    }

    return String(second._id).localeCompare(String(first._id));
  });
}

function findCropById(id: unknown): FakeCrop | null {
  const cropId = String(id);
  return crops.find((crop) => crop._id.toString() === cropId) ?? null;
}

function installMocks(): void {
  patchMethod(
    UserModel,
    "findById",
    ((id: unknown) => {
      const chain = {
        select() {
          return chain;
        },
        async lean() {
          const userId = String(id);
          return users.find((user) => user._id.toString() === userId) ?? null;
        },
      };

      return chain;
    }) as never
  );

  patchMethod(
    CropModel,
    "findById",
    ((id: unknown) => {
      const lookup = () => {
        cropLookupCalls.push(String(id));
        return findCropById(id);
      };

      const chain = {
        select() {
          return chain;
        },
        async lean() {
          return lookup();
        },
        async exec() {
          return lookup();
        },
      };

      return chain;
    }) as never
  );

  patchMethod(
    BatchModel.prototype,
    "save",
    (async function (this: unknown) {
      const document = this as StoredBatchDocument;
      await document.validate();

      const raw = document.toObject();
      const stored: FakeBatch = {
        ...raw,
        _id: raw._id as Types.ObjectId,
        cropId: raw.cropId as Types.ObjectId,
        createdAt: raw.createdAt instanceof Date ? raw.createdAt : new Date(),
      } as FakeBatch;

      batches.push(stored);
      return document;
    }) as never
  );

  patchMethod(
    BatchModel,
    "find",
    ((query: Record<string, unknown> = {}) => {
      let sortSpec: Record<string, 1 | -1> | undefined;
      let skipCount = 0;
      let limitCount: number | undefined;

      const chain = {
        sort(spec: Record<string, 1 | -1>) {
          sortSpec = spec;
          return chain;
        },
        skip(count: number) {
          skipCount = count;
          return chain;
        },
        limit(count: number) {
          limitCount = count;
          return chain;
        },
        async exec() {
          const matched = sortBatches(
            batches.filter((batch) => matchesQuery(batch, query)),
            sortSpec
          );

          const skipped = matched.slice(skipCount);
          const limited =
            limitCount === undefined ? skipped : skipped.slice(0, limitCount);

          return limited.map((batch) => ({ ...batch }));
        },
      };

      return chain;
    }) as never
  );

  patchMethod(
    BatchModel,
    "countDocuments",
    ((query: Record<string, unknown> = {}) => {
      const chain = {
        async exec() {
          return batches.filter((batch) => matchesQuery(batch, query)).length;
        },
      };

      return chain;
    }) as never
  );

  patchMethod(
    BatchModel,
    "findById",
    ((id: unknown) => {
      const chain = {
        async exec() {
          const batch = batches.find(
            (record) => record._id.toString() === String(id)
          );
          return batch ? { ...batch } : null;
        },
      };

      return chain;
    }) as never
  );
}

function seedData(): {
  operatorId: Types.ObjectId;
  cropId: Types.ObjectId;
  crop: FakeCrop;
  operator: FakeUser;
} {
  const operatorId = new Types.ObjectId();
  const cropId = new Types.ObjectId();

  const crop: FakeCrop = {
    _id: cropId,
    name: "Himsagar Mango",
    category: "Fruit",
    season: "May to July",
    image: "https://example.com/crops/himsagar-mango.jpg",
    description: "Sweet and aromatic seasonal mangoes.",
    isActive: true,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  };

  const operator: FakeUser = {
    _id: operatorId,
    name: "Green Valley Growers",
    email: "Operator@Example.com",
    role: "operator",
    isVerified: true,
    farmName: "Green Valley Farm",
  };

  users = [
    operator,
    {
      _id: new Types.ObjectId(),
      name: "Other Operator",
      email: "other-operator@example.com",
      role: "operator",
      isVerified: true,
      farmName: "Other Farm",
    },
  ];
  crops = [crop];
  batches = [];

  return { operatorId, cropId, crop, operator };
}

function createBatchBody(cropId: Types.ObjectId): Record<string, unknown> {
  return {
    cropId: cropId.toString(),
    title: "Rajshahi Himsagar Mango, early harvest",
    description:
      "Hand-picked, carefully packed mangoes from a verified orchard.",
    image: "https://example.com/batches/himsagar-early-harvest.jpg",
    district: "Rajshahi",
    harvestDate: "2030-06-10T00:00:00.000Z",
    totalKg: 250,
    pricePerKg: 120,
    minOrderKg: 5,
    deliveryCharge: 60,
    // Client-supplied derived or identity fields must never override the
    // authoritative Crop and authenticated Operator records.
    cropName: "Spoofed Crop",
    category: "Spoofed Category",
    availableKg: 1,
    status: "delivered",
    operatorName: "Spoofed Operator",
    operatorEmail: "attacker@example.com",
    farmName: "Spoofed Farm",
  };
}

function createVerifiedOperatorRequest(
  operatorId: Types.ObjectId,
  body: unknown,
  overrides: Record<string, unknown> = {}
): Request {
  return {
    auth: {
      userId: operatorId.toString(),
      role: "operator",
      isVerified: true,
    },
    params: {},
    query: {},
    body,
    ...overrides,
  } as unknown as Request;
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
  req: Request
): Promise<JsonResult> {
  const { res, getStatus, getPayload } = createJsonResponse();
  let nextError: unknown;
  const next = ((error?: unknown) => {
    nextError = error;
  }) as NextFunction;

  await handler(req, res, next);

  return {
    status: getStatus(),
    payload: getPayload(),
    nextError,
  };
}

function getNextHttpError(result: JsonResult): {
  status: number;
  message: string;
} {
  assert.ok(result.nextError, "Expected controller to pass an error to next().");
  return result.nextError as { status: number; message: string };
}

function installUpdatableBatchLookup(): void {
  patchMethod(
    BatchModel,
    "findById",
    ((id: unknown) => ({
      async exec() {
        const index = batches.findIndex(
          (record) => record._id.toString() === String(id)
        );
        if (index === -1) {
          return null;
        }

        const state: FakeBatch = { ...batches[index] };
        const document = {
          ...state,
          set(changes: Record<string, unknown>) {
            Object.assign(state, changes);
            Object.assign(document, changes);
            return document;
          },
          async save() {
            const currentIndex = batches.findIndex(
              (record) => record._id.toString() === String(state._id)
            );
            if (currentIndex >= 0) {
              batches[currentIndex] = { ...state };
            }
            return document;
          },
          toObject() {
            return { ...state };
          },
        };

        return document;
      },
    })) as never
  );
}

beforeEach(() => {
  users = [];
  crops = [];
  batches = [];
  cropLookupCalls = [];
  installMocks();
});

afterEach(() => {
  while (restorers.length > 0) {
    restorers.pop()?.();
  }
});

test("verified operator creates a batch from an existing active crop and retrieves it through operator and public APIs", async () => {
  const { operatorId, cropId, crop, operator } = seedData();
  const request = createVerifiedOperatorRequest(
    operatorId,
    createBatchBody(cropId)
  );

  const created = await callHandler(createBatch, request);

  assert.equal(created.nextError, undefined);
  assert.equal(created.status, 201);

  const createPayload = created.payload as {
    success: boolean;
    message: string;
    data: Record<string, unknown>;
  };
  assert.equal(createPayload.success, true);
  assert.equal(createPayload.message, "Batch created successfully.");

  const batch = createPayload.data;
  assert.ok(batch._id instanceof Types.ObjectId);
  assert.ok(batch.cropId instanceof Types.ObjectId);
  assert.equal(batch.cropId.toString(), cropId.toString());
  assert.equal(batch.cropName, crop.name);
  assert.equal(batch.category, crop.category);
  assert.equal(batch.title, "Rajshahi Himsagar Mango, early harvest");
  assert.equal(
    batch.description,
    "Hand-picked, carefully packed mangoes from a verified orchard."
  );
  assert.equal(
    batch.image,
    "https://example.com/batches/himsagar-early-harvest.jpg"
  );
  assert.equal(batch.district, "Rajshahi");
  assert.equal(
    (batch.harvestDate as Date).toISOString(),
    "2030-06-10T00:00:00.000Z"
  );
  assert.equal(batch.totalKg, 250);
  assert.equal(batch.availableKg, 250);
  assert.equal(batch.pricePerKg, 120);
  assert.equal(batch.minOrderKg, 5);
  assert.equal(batch.deliveryCharge, 60);
  assert.equal(batch.status, "open");
  assert.equal(batch.operatorName, operator.name);
  assert.equal(batch.operatorEmail, "operator@example.com");
  assert.equal(batch.farmName, operator.farmName);

  assert.equal(cropLookupCalls.length, 1);
  assert.equal(cropLookupCalls[0], cropId.toString());
  assert.equal(batches.length, 1);

  const stored = batches[0];
  assert.ok(stored.cropId instanceof Types.ObjectId);
  assert.equal(stored.cropId.toString(), cropId.toString());
  assert.equal(stored.cropName, crop.name);
  assert.equal(stored.category, crop.category);
  assert.equal(stored.availableKg, 250);
  assert.equal(stored.status, "open");
  assert.equal(stored.operatorEmail, "operator@example.com");

  const createdId = (batch._id as Types.ObjectId).toString();

  // An unrelated operator's batch must not appear in this operator's list.
  batches.push({
    ...stored,
    _id: new Types.ObjectId(),
    title: "Other Operator Batch",
    operatorEmail: "other-operator@example.com",
    operatorName: "Other Operator",
    farmName: "Other Farm",
    createdAt: new Date("2030-01-01T00:00:00.000Z"),
  });

  const myBatches = await callHandler(
    getOperatorBatches,
    createVerifiedOperatorRequest(operatorId, undefined, {
      query: { operatorEmail: "other-operator@example.com" },
      body: { operatorEmail: "other-operator@example.com" },
    })
  );

  assert.equal(myBatches.nextError, undefined);
  assert.equal(myBatches.status, 200);

  const myBatchesPayload = myBatches.payload as {
    success: boolean;
    message: string;
    data: FakeBatch[];
  };
  assert.equal(myBatchesPayload.success, true);
  assert.equal(
    myBatchesPayload.message,
    "Operator batches retrieved successfully."
  );
  assert.equal(myBatchesPayload.data.length, 1);
  assert.equal(myBatchesPayload.data[0]._id.toString(), createdId);
  assert.equal(myBatchesPayload.data[0].operatorEmail, "operator@example.com");
  assert.equal(myBatchesPayload.data[0].cropId.toString(), cropId.toString());

  const publicList = await callHandler(getAllBatches, {
    params: {},
    query: {},
    body: {},
  } as unknown as Request);

  assert.equal(publicList.nextError, undefined);
  assert.equal(publicList.status, 200);

  const publicListPayload = publicList.payload as {
    success: boolean;
    data: { batches: FakeBatch[]; total: number };
  };
  assert.equal(publicListPayload.success, true);
  assert.equal(publicListPayload.data.total, 2);
  assert.equal(publicListPayload.data.batches.length, 2);
  const listedCreated = publicListPayload.data.batches.find(
    (entry) => entry._id.toString() === createdId
  );
  assert.ok(listedCreated);
  assert.equal(listedCreated.cropId.toString(), cropId.toString());

  const publicDetails = await callHandler(getBatchById, {
    params: { id: createdId },
    query: {},
    body: {},
  } as unknown as Request);

  assert.equal(publicDetails.nextError, undefined);
  assert.equal(publicDetails.status, 200);

  const publicDetailsPayload = publicDetails.payload as {
    success: boolean;
    message: string;
    data: FakeBatch;
  };
  assert.equal(publicDetailsPayload.success, true);
  assert.equal(publicDetailsPayload.message, "Batch retrieved successfully.");
  assert.equal(publicDetailsPayload.data._id.toString(), createdId);
  assert.equal(publicDetailsPayload.data.cropName, crop.name);
  assert.equal(publicDetailsPayload.data.category, crop.category);

  const publicCrop = await callHandler(getCropById, {
    params: { id: cropId.toString() },
    query: {},
    body: {},
  } as unknown as Request);

  assert.equal(publicCrop.nextError, undefined);
  assert.equal(publicCrop.status, 200);
  assert.equal(
    (publicCrop.payload as { data: FakeCrop }).data._id.toString(),
    cropId.toString()
  );
});

test("batch creation copies every valid crop category onto the created batch", async () => {
  const { operatorId, cropId } = seedData();

  for (const category of CROP_CATEGORIES) {
    crops[0].category = category;

    const result = await callHandler(
      createBatch,
      createVerifiedOperatorRequest(operatorId, createBatchBody(cropId))
    );

    assert.equal(result.nextError, undefined);
    assert.equal(result.status, 201);
    const payload = result.payload as {
      data: { category: string };
    };
    assert.equal(payload.data.category, category);
  }

  assert.equal(batches.length, CROP_CATEGORIES.length);
});

test("create batch rejects malformed crop IDs with a safe 400 error before querying crops", async () => {
  const { operatorId, cropId } = seedData();
  const invalidCropIds: unknown[] = [
    "",
    "not-a-crop-id",
    "1234",
    cropId.toString().slice(1),
    ` ${cropId.toString()} `,
    123,
    null,
    { $ne: null },
    [cropId.toString()],
  ];

  for (const invalidCropId of invalidCropIds) {
    const result = await callHandler(
      createBatch,
      createVerifiedOperatorRequest(operatorId, {
        ...createBatchBody(cropId),
        cropId: invalidCropId,
      })
    );

    const error = getNextHttpError(result);
    assert.equal(error.status, 400);
    assert.equal(error.message, "Invalid crop ID.");
    assert.equal(batches.length, 0);
    assert.equal(cropLookupCalls.length, 0);
  }
});

test("create batch rejects a nonexistent crop and an inactive crop without saving", async () => {
  const { operatorId, cropId } = seedData();

  const missingCropResult = await callHandler(
    createBatch,
    createVerifiedOperatorRequest(
      operatorId,
      createBatchBody(new Types.ObjectId())
    )
  );

  const missingError = getNextHttpError(missingCropResult);
  assert.equal(missingError.status, 404);
  assert.equal(missingError.message, "Crop not found.");
  assert.equal(batches.length, 0);
  assert.equal(cropLookupCalls.length, 1);

  cropLookupCalls = [];
  crops[0].isActive = false;

  const inactiveCropResult = await callHandler(
    createBatch,
    createVerifiedOperatorRequest(operatorId, createBatchBody(cropId))
  );

  const inactiveError = getNextHttpError(inactiveCropResult);
  assert.equal(inactiveError.status, 400);
  assert.equal(inactiveError.message, "Cannot create a batch for an inactive crop.");
  assert.equal(batches.length, 0);
  assert.equal(cropLookupCalls.length, 1);
});

test("create batch rejects unauthenticated, non-operator and unverified operator requests", async () => {
  const { operatorId, cropId } = seedData();
  const body = createBatchBody(cropId);

  const cases: Array<{
    request: Request;
    expectedStatus: number;
    expectedMessage: string;
  }> = [
    {
      request: {
        params: {},
        query: {},
        body,
      } as unknown as Request,
      expectedStatus: 401,
      expectedMessage: "Authentication is required.",
    },
    {
      request: {
        auth: {
          userId: operatorId.toString(),
          role: "user",
          isVerified: true,
        },
        params: {},
        query: {},
        body,
      } as unknown as Request,
      expectedStatus: 403,
      expectedMessage: "Only verified operators can perform this action.",
    },
    {
      request: {
        auth: {
          userId: operatorId.toString(),
          role: "admin",
          isVerified: true,
        },
        params: {},
        query: {},
        body,
      } as unknown as Request,
      expectedStatus: 403,
      expectedMessage: "Only verified operators can perform this action.",
    },
    {
      request: {
        auth: {
          userId: operatorId.toString(),
          role: "operator",
          isVerified: false,
        },
        params: {},
        query: {},
        body,
      } as unknown as Request,
      expectedStatus: 403,
      expectedMessage: "Only verified operators can perform this action.",
    },
  ];

  for (const testCase of cases) {
    const result = await callHandler(createBatch, testCase.request);
    const error = getNextHttpError(result);
    assert.equal(error.status, testCase.expectedStatus);
    assert.equal(error.message, testCase.expectedMessage);
    assert.equal(batches.length, 0);
    assert.equal(cropLookupCalls.length, 0);
  }

  // Token claims may be stale: the database user must still be a verified
  // operator with a usable name and farm name.
  users[0].isVerified = false;

  const unverifiedDatabaseUser = await callHandler(
    createBatch,
    createVerifiedOperatorRequest(operatorId, body)
  );
  const databaseError = getNextHttpError(unverifiedDatabaseUser);
  assert.equal(databaseError.status, 403);
  assert.equal(databaseError.message, "Only verified operators can perform this action.");
  assert.equal(batches.length, 0);
  assert.equal(cropLookupCalls.length, 0);
});

test("create batch rejects missing, invalid, past and current harvest dates before saving", async () => {
  const { operatorId, cropId } = seedData();
  const missingHarvestDateBody = createBatchBody(cropId);
  delete missingHarvestDateBody.harvestDate;

  const invalidHarvestDates: unknown[] = [
    missingHarvestDateBody.harvestDate,
    null,
    "",
    "   ",
    "not-a-date",
    "2030-13-40T00:00:00.000Z",
    new Date("invalid"),
    new Date("2020-01-01T00:00:00.000Z"),
    "2020-01-01T00:00:00.000Z",
    new Date(),
    1893456000000,
    [],
    {},
  ];

  for (const harvestDate of invalidHarvestDates) {
    const result = await callHandler(
      createBatch,
      createVerifiedOperatorRequest(operatorId, {
        ...createBatchBody(cropId),
        harvestDate,
      })
    );

    const error = getNextHttpError(result);
    assert.equal(error.status, 400);
    assert.equal(error.message, "Batch validation failed.");
    assert.equal(batches.length, 0);
    assert.equal(cropLookupCalls.length, 0);
  }
});

test("update batch rejects invalid, past and current harvest dates without changing the batch", async () => {
  const { operatorId, cropId } = seedData();
  const created = await callHandler(
    createBatch,
    createVerifiedOperatorRequest(operatorId, createBatchBody(cropId))
  );
  const createdPayload = created.payload as {
    data: { _id: Types.ObjectId };
  };
  const batchId = createdPayload.data._id.toString();
  const originalHarvestDate = "2030-06-10T00:00:00.000Z";

  installUpdatableBatchLookup();

  const invalidHarvestDates: unknown[] = [
    null,
    "",
    "not-a-date",
    "2030-13-40T00:00:00.000Z",
    new Date("invalid"),
    new Date("2020-01-01T00:00:00.000Z"),
    "2020-01-01T00:00:00.000Z",
    new Date(),
    1893456000000,
  ];

  for (const harvestDate of invalidHarvestDates) {
    const result = await callHandler(
      updateBatch,
      createVerifiedOperatorRequest(
        operatorId,
        { harvestDate },
        { params: { id: batchId } }
      )
    );

    const error = getNextHttpError(result);
    assert.equal(error.status, 400);
    assert.equal(error.message, "Batch validation failed.");
    assert.equal(batches.length, 1);
    assert.equal(
      (batches[0].harvestDate as Date).toISOString(),
      originalHarvestDate
    );
  }
});

test("update batch accepts a valid future harvest date", async () => {
  const { operatorId, cropId } = seedData();
  const created = await callHandler(
    createBatch,
    createVerifiedOperatorRequest(operatorId, createBatchBody(cropId))
  );
  const createdPayload = created.payload as {
    data: { _id: Types.ObjectId };
  };
  const batchId = createdPayload.data._id.toString();

  installUpdatableBatchLookup();

  const result = await callHandler(
    updateBatch,
    createVerifiedOperatorRequest(
      operatorId,
      { harvestDate: "2031-01-15T00:00:00.000Z" },
      { params: { id: batchId } }
    )
  );

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);
  const payload = result.payload as {
    success: boolean;
    message: string;
    data: { harvestDate: Date };
  };
  assert.equal(payload.success, true);
  assert.equal(payload.message, "Batch updated successfully.");
  assert.equal(
    payload.data.harvestDate.toISOString(),
    "2031-01-15T00:00:00.000Z"
  );
  assert.equal(
    (batches[0].harvestDate as Date).toISOString(),
    "2031-01-15T00:00:00.000Z"
  );
});

test("POST /api/batches is protected by authentication and verified-operator middleware", () => {
  type RouterStack = Array<{
    route?: {
      path: string;
      methods: Record<string, boolean>;
      stack: Array<{ handle: (...args: never[]) => unknown }>;
    };
  }>;

  const stack = (batchRouter as unknown as { stack: RouterStack }).stack;
  const route = stack.find(
    (layer) => layer.route?.path === "/" && layer.route.methods.post
  )?.route;

  assert.ok(route);
  assert.equal(route.stack.length, 3);
  assert.equal(route.stack[0].handle, authenticate);
  assert.equal(route.stack[2].handle, createBatch);

  const operatorMiddleware = route.stack[1].handle as unknown as (
    req: Request,
    res: Response,
    next: NextFunction
  ) => void;

  function invokeMiddleware(auth: Request["auth"] | undefined): {
    status: number;
    passed: boolean;
  } {
    let status = 0;
    let passed = false;

    const res = {
      status(code: number) {
        status = code;
        return res;
      },
      json() {
        return res;
      },
    } as unknown as Response;

    operatorMiddleware(
      { auth } as Request,
      res,
      (() => {
        passed = true;
      }) as NextFunction
    );

    return { status, passed };
  }

  assert.deepEqual(invokeMiddleware(undefined), { status: 401, passed: false });
  assert.deepEqual(
    invokeMiddleware({ userId: new Types.ObjectId().toString(), role: "user", isVerified: true }),
    { status: 403, passed: false }
  );
  assert.deepEqual(
    invokeMiddleware({ userId: new Types.ObjectId().toString(), role: "admin", isVerified: true }),
    { status: 403, passed: false }
  );
  assert.deepEqual(
    invokeMiddleware({ userId: new Types.ObjectId().toString(), role: "operator", isVerified: false }),
    { status: 403, passed: false }
  );
  assert.deepEqual(
    invokeMiddleware({ userId: new Types.ObjectId().toString(), role: "operator", isVerified: true }),
    { status: 0, passed: true }
  );
});
