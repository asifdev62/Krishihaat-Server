import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Types } from "mongoose";
import type { NextFunction, Request, Response } from "express";
import { authenticate } from "../src/middleware/authenticate.js";
import {
  getAdminBatches,
  getAdminStats,
} from "../src/modules/admin/admin.controller.js";
import { adminRouter } from "../src/modules/admin/admin.route.js";
import {
  AdminServiceError,
  listAllBatchesForAdmin,
  type AdminBatchSummary,
  type AdminStats,
} from "../src/modules/admin/admin.service.js";
import {
  BatchModel,
  type BatchStatus,
} from "../src/modules/batch/batch.model.js";
import { PaymentModel } from "../src/modules/payment/payment.model.js";
import { getAllUsers } from "../src/modules/user/user.controller.js";
import { UserModel } from "../src/modules/user/user.model.js";

type Doc = Record<string, unknown>;

type FakeUser = {
  _id: Types.ObjectId;
  name?: string;
  email?: string;
  image?: string | null;
  district?: string | null;
  role?: string;
  isVerified?: boolean;
  createdAt?: Date;
  password?: string;
  accessToken?: string;
  refreshToken?: string;
  emailVerified?: boolean;
};

type FakeBatch = {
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
  status: BatchStatus;
  operatorName: string;
  operatorEmail: string;
  farmName: string;
  createdAt: Date;
  secretInternal?: string;
};

type FakePayment = {
  _id: Types.ObjectId;
  batchId: Types.ObjectId;
  amount: number;
  status: "VALID" | "FAILED" | "CANCELLED";
};

type FindCall = {
  query: Record<string, unknown>;
  projection?: Record<string, unknown>;
  sort?: Record<string, 1 | -1>;
};

const restorers: Array<() => void> = [];
let users: FakeUser[] = [];
let batches: FakeBatch[] = [];
let payments: FakePayment[] = [];
let userFindCalls: FindCall[] = [];
let batchFindCalls: FindCall[] = [];
let failUserFind = false;
let failStatsAggregate = false;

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function valuesEqual(first: unknown, second: unknown): boolean {
  if (first instanceof Types.ObjectId && second instanceof Types.ObjectId) {
    return first.equals(second);
  }

  return first === second;
}

function matchesQuery(doc: Doc, query: Record<string, unknown>): boolean {
  return Object.entries(query).every(([key, expected]) => {
    if (key === "$or" && Array.isArray(expected)) {
      return expected.some(
        (clause) => isRecord(clause) && matchesQuery(doc, clause)
      );
    }

    if (isRecord(expected)) {
      if ("$ne" in expected) {
        return !valuesEqual(doc[key], expected.$ne);
      }

      if ("$nin" in expected && Array.isArray(expected.$nin)) {
        return !expected.$nin.some((value) => valuesEqual(doc[key], value));
      }
    }

    return valuesEqual(doc[key], expected);
  });
}

function projectDocument(
  source: Doc,
  projection?: Record<string, unknown>
): Doc {
  if (!projection) {
    return { ...source };
  }

  const projected: Doc = {};
  for (const [key, include] of Object.entries(projection)) {
    if (include && key in source) {
      projected[key] = source[key];
    }
  }

  return projected;
}

function getDottedValue(doc: Doc, path: string): unknown {
  return path.split(".").reduce<unknown>((current, segment) => {
    return isRecord(current) ? current[segment] : undefined;
  }, doc);
}

function evaluateExpression(expression: unknown, doc: Doc): unknown {
  if (typeof expression === "string" && expression.startsWith("$")) {
    return getDottedValue(doc, expression.slice(1));
  }

  if (Array.isArray(expression)) {
    return expression.map((item) => evaluateExpression(item, doc));
  }

  if (!isRecord(expression)) {
    return expression;
  }

  if ("$eq" in expression && Array.isArray(expression.$eq)) {
    const [left, right] = expression.$eq;
    return valuesEqual(
      evaluateExpression(left, doc),
      evaluateExpression(right, doc)
    );
  }

  if ("$and" in expression && Array.isArray(expression.$and)) {
    return expression.$and.every((item) =>
      Boolean(evaluateExpression(item, doc))
    );
  }

  if ("$cond" in expression && Array.isArray(expression.$cond)) {
    const [condition, whenTrue, whenFalse] = expression.$cond;
    return evaluateExpression(condition, doc)
      ? evaluateExpression(whenTrue, doc)
      : evaluateExpression(whenFalse, doc);
  }

  if ("$ifNull" in expression && Array.isArray(expression.$ifNull)) {
    const [value, fallback] = expression.$ifNull;
    const resolved = evaluateExpression(value, doc);
    return resolved === null || resolved === undefined
      ? evaluateExpression(fallback, doc)
      : resolved;
  }

  return expression;
}

function compareSortValues(first: unknown, second: unknown): number {
  if (typeof first === "number" && typeof second === "number") {
    return first - second;
  }

  return String(first ?? "").localeCompare(String(second ?? ""));
}

function runGroupStage(
  input: Doc[],
  specification: Record<string, unknown>
): Doc[] {
  const groups = new Map<
    string,
    { key: unknown; documents: Doc[] }
  >();

  for (const doc of input) {
    const key = evaluateExpression(specification._id, doc);
    const mapKey = JSON.stringify(key) ?? "undefined";
    const existing = groups.get(mapKey);

    if (existing) {
      existing.documents.push(doc);
    } else {
      groups.set(mapKey, { key, documents: [doc] });
    }
  }

  return Array.from(groups.values()).map(({ key, documents }) => {
    const result: Doc = { _id: key };

    for (const [field, accumulator] of Object.entries(specification)) {
      if (field === "_id") {
        continue;
      }

      if (isRecord(accumulator) && "$sum" in accumulator) {
        result[field] = documents.reduce((total, doc) => {
          const value = evaluateExpression(accumulator.$sum, doc);
          return typeof value === "number" ? total + value : total;
        }, 0);
      }
    }

    return result;
  });
}

function runPipeline(
  collection: Doc[],
  pipeline: unknown[],
  lookups: Record<string, Doc[]> = {}
): Doc[] {
  let documents = collection.map((doc) => ({ ...doc }));

  for (const rawStage of pipeline) {
    if (!isRecord(rawStage)) {
      continue;
    }

    for (const [operator, rawSpecification] of Object.entries(rawStage)) {
      const specification = isRecord(rawSpecification)
        ? rawSpecification
        : {};

      if (operator === "$match") {
        documents = documents.filter((doc) =>
          matchesQuery(doc, specification)
        );
      } else if (operator === "$group") {
        documents = runGroupStage(documents, specification);
      } else if (operator === "$lookup") {
        const from = String(specification.from);
        const localField = String(specification.localField);
        const foreignField = String(specification.foreignField);
        const as = String(specification.as);
        const foreignDocuments = lookups[from] ?? [];

        documents = documents.map((doc) => {
          const matches = foreignDocuments.filter((foreignDoc) =>
            valuesEqual(foreignDoc[foreignField], doc[localField])
          );

          return {
            ...doc,
            [as]: matches.map((match) => ({ ...match })),
          };
        });
      } else if (operator === "$unwind") {
        const path =
          typeof rawSpecification === "string"
            ? rawSpecification.replace(/^\$/, "")
            : String(specification.path).replace(/^\$/, "");
        const preserveNullAndEmptyArrays =
          isRecord(rawSpecification) &&
          rawSpecification.preserveNullAndEmptyArrays === true;

        documents = documents.flatMap((doc) => {
          const value = getDottedValue(doc, path);

          if (Array.isArray(value)) {
            if (value.length === 0) {
              if (!preserveNullAndEmptyArrays) {
                return [];
              }

              const copy = { ...doc };
              delete copy[path];
              return [copy];
            }

            return value.map((entry) => ({
              ...doc,
              [path]: entry,
            }));
          }

          if (value === null || value === undefined) {
            if (!preserveNullAndEmptyArrays) {
              return [];
            }

            const copy = { ...doc };
            delete copy[path];
            return [copy];
          }

          return [doc];
        });
      } else if (operator === "$sort") {
        const entries = Object.entries(specification);
        documents = [...documents].sort((first, second) => {
          for (const [field, direction] of entries) {
            const difference = compareSortValues(
              first[field],
              second[field]
            );

            if (difference !== 0) {
              return direction === -1 ? -difference : difference;
            }
          }

          return 0;
        });
      } else if (operator === "$project") {
        documents = documents.map((doc) => {
          const projected: Doc = {};

          for (const [field, include] of Object.entries(specification)) {
            if (field === "_id" && include === 0) {
              continue;
            }

            if (include === 1) {
              projected[field] = doc[field];
            } else if (
              typeof include === "string" &&
              include.startsWith("$")
            ) {
              projected[field] = getDottedValue(doc, include.slice(1));
            } else if (include) {
              projected[field] = doc[field];
            }
          }

          return projected;
        });
      } else if (operator === "$facet") {
        const facetResult: Doc = {};

        for (const [facetName, facetPipeline] of Object.entries(
          specification
        )) {
          assert.ok(Array.isArray(facetPipeline));
          facetResult[facetName] = runPipeline(
            documents,
            facetPipeline,
            lookups
          );
        }

        documents = [facetResult];
      }
    }
  }

  return documents;
}

function installMocks(): void {
  patchMethod(
    UserModel,
    "aggregate",
    (async (pipeline: unknown[]) => {
      if (failStatsAggregate) {
        throw new Error("Simulated raw database failure with sensitive details.");
      }

      return runPipeline(users as unknown as Doc[], pipeline);
    }) as never
  );

  patchMethod(
    BatchModel,
    "aggregate",
    (async (pipeline: unknown[]) => {
      if (failStatsAggregate) {
        throw new Error("Simulated raw database failure with sensitive details.");
      }

      return runPipeline(batches as unknown as Doc[], pipeline);
    }) as never
  );

  patchMethod(
    PaymentModel,
    "aggregate",
    (async (pipeline: unknown[]) => {
      if (failStatsAggregate) {
        throw new Error("Simulated raw database failure with sensitive details.");
      }

      return runPipeline(payments as unknown as Doc[], pipeline, {
        [BatchModel.collection.name]: batches as unknown as Doc[],
      });
    }) as never
  );

  patchMethod(
    UserModel,
    "find",
    ((query: Record<string, unknown>) => {
      if (failUserFind) {
        throw new Error("Simulated raw database failure with sensitive details.");
      }

      const call: FindCall = { query: { ...query } };
      userFindCalls.push(call);

      const chain = {
        select(projection: Record<string, unknown>) {
          call.projection = projection;
          return chain;
        },
        sort(spec: Record<string, 1 | -1>) {
          call.sort = spec;
          return chain;
        },
        async lean() {
          const matched = users.filter((user) =>
            matchesQuery(user as unknown as Doc, query)
          );

          if (call.sort) {
            const entries = Object.entries(call.sort);
            matched.sort((first, second) => {
              for (const [field, direction] of entries) {
                const firstValue = (first as unknown as Doc)[field];
                const secondValue = (second as unknown as Doc)[field];
                const difference =
                  firstValue instanceof Date &&
                  secondValue instanceof Date
                    ? firstValue.getTime() - secondValue.getTime()
                    : compareSortValues(firstValue, secondValue);

                if (difference !== 0) {
                  return direction === -1 ? -difference : difference;
                }
              }

              return 0;
            });
          }

          return matched.map((user) =>
            projectDocument(
              user as unknown as Doc,
              call.projection
            )
          );
        },
      };

      return chain;
    }) as never
  );

  patchMethod(
    BatchModel,
    "find",
    ((query: Record<string, unknown>) => {
      const call: FindCall = { query: { ...query } };
      batchFindCalls.push(call);

      const chain = {
        select(projection: Record<string, unknown>) {
          call.projection = projection;
          return chain;
        },
        sort(spec: Record<string, 1 | -1>) {
          call.sort = spec;
          return chain;
        },
        async lean() {
          const matched = batches.filter((batch) =>
            matchesQuery(batch as unknown as Doc, query)
          );

          if (call.sort) {
            const entries = Object.entries(call.sort);
            matched.sort((first, second) => {
              for (const [field, direction] of entries) {
                const firstValue = (first as unknown as Doc)[field];
                const secondValue = (second as unknown as Doc)[field];
                const difference =
                  firstValue instanceof Date &&
                  secondValue instanceof Date
                    ? firstValue.getTime() - secondValue.getTime()
                    : compareSortValues(firstValue, secondValue);

                if (difference !== 0) {
                  return direction === -1 ? -difference : difference;
                }
              }

              return 0;
            });
          }

          return matched.map((batch) =>
            projectDocument(
              batch as unknown as Doc,
              call.projection
            )
          );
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

function createRequest(options: {
  query?: Record<string, unknown>;
  params?: Record<string, string>;
} = {}): Request {
  return {
    auth: {
      userId: new Types.ObjectId().toString(),
      role: "admin",
      isVerified: true,
    },
    query: options.query ?? {},
    params: options.params ?? {},
    body: {},
  } as unknown as Request;
}

async function callHandler(
  handler: (
    req: Request,
    res: Response,
    next: NextFunction
  ) => Promise<void>,
  query: Record<string, unknown> = {}
): Promise<{
  status: number;
  payload: unknown;
  nextError: unknown;
}> {
  const { res, getStatus, getPayload } = createJsonResponse();
  let nextError: unknown;
  const next = ((error?: unknown) => {
    nextError = error;
  }) as NextFunction;

  await handler(createRequest({ query }), res, next);

  return {
    status: getStatus(),
    payload: getPayload(),
    nextError,
  };
}

function createUser(overrides: Partial<FakeUser> = {}): FakeUser {
  return {
    _id: new Types.ObjectId(),
    name: "Test User",
    email: "test@example.com",
    image: null,
    district: "Rajshahi",
    role: "user",
    isVerified: false,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

function createBatch(
  overrides: Partial<FakeBatch> = {}
): FakeBatch {
  const cropId = overrides.cropId ?? new Types.ObjectId();
  const createdAt =
    overrides.createdAt ?? new Date("2026-01-01T00:00:00.000Z");

  return {
    _id: new Types.ObjectId(),
    cropId,
    cropName: "Mango",
    category: "Fruit",
    title: "Fresh Mangoes",
    description: "Sweet mangoes from Rajshahi.",
    image: "https://example.com/mango.jpg",
    district: "Rajshahi",
    harvestDate: new Date("2026-06-01T00:00:00.000Z"),
    totalKg: 100,
    availableKg: 60,
    pricePerKg: 120,
    minOrderKg: 5,
    deliveryCharge: 50,
    status: "open",
    operatorName: "Rahim Uddin",
    operatorEmail: "rahim@example.com",
    farmName: "Rahim Farm",
    createdAt,
    ...overrides,
  };
}

function createPayment(
  batchId: Types.ObjectId,
  amount: number,
  status: FakePayment["status"]
): FakePayment {
  return {
    _id: new Types.ObjectId(),
    batchId,
    amount,
    status,
  };
}

beforeEach(() => {
  users = [];
  batches = [];
  payments = [];
  userFindCalls = [];
  batchFindCalls = [];
  failUserFind = false;
  failStatsAggregate = false;
  installMocks();
});

afterEach(() => {
  restorers.splice(0).reverse().forEach((restore) => restore());
});

test("GET /api/admin/stats returns aggregated counts, VALID-only revenue, and revenue by category", async () => {
  users = [
    createUser({ role: "admin", isVerified: true }),
    createUser({ role: "operator", isVerified: true }),
    createUser({ role: "operator", isVerified: false }),
    createUser({ role: "operator", isVerified: false }),
    createUser({ role: "user", isVerified: false }),
    createUser({ role: undefined, isVerified: false }),
  ];
  const fruitBatch = createBatch({ category: "Fruit", status: "open" });
  const vegetableBatch = createBatch({
    category: "Vegetables",
    status: "dispatched",
  });
  const cancelledBatch = createBatch({
    category: "Fruit",
    status: "cancelled",
  });
  batches = [fruitBatch, vegetableBatch, cancelledBatch];
  payments = [
    createPayment(fruitBatch._id, 100, "VALID"),
    createPayment(fruitBatch._id, 50, "VALID"),
    createPayment(vegetableBatch._id, 75, "VALID"),
    createPayment(vegetableBatch._id, 900, "FAILED"),
    createPayment(cancelledBatch._id, 500, "CANCELLED"),
  ];

  const result = await callHandler(getAdminStats);

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);

  const payload = result.payload as {
    success: boolean;
    message: string;
    data: AdminStats;
  };

  assert.equal(payload.success, true);
  assert.equal(payload.message, "Admin statistics retrieved successfully.");
  assert.equal(payload.data.totalUsers, 6);
  assert.equal(payload.data.totalOperators, 3);
  assert.equal(payload.data.pendingOperatorVerifications, 2);
  assert.equal(payload.data.totalBatches, 3);
  assert.equal(payload.data.totalRevenue, 225);
  assert.deepEqual(payload.data.chart, {
    type: "revenueByCategory",
    currency: "BDT",
    data: [
      { category: "Fruit", revenue: 150, paymentCount: 2 },
      { category: "Vegetables", revenue: 75, paymentCount: 1 },
    ],
  });
});

test("GET /api/admin/stats returns zeros and an empty chart when collections are empty", async () => {
  const result = await callHandler(getAdminStats);

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);

  const payload = result.payload as {
    success: boolean;
    data: AdminStats;
  };

  assert.deepEqual(payload.data, {
    totalUsers: 0,
    totalOperators: 0,
    pendingOperatorVerifications: 0,
    totalBatches: 0,
    totalRevenue: 0,
    chart: {
      type: "revenueByCategory",
      currency: "BDT",
      data: [],
    },
  });
});

test("GET /api/admin/stats maps database failures to safe 500 errors", async () => {
  failStatsAggregate = true;

  const result = await callHandler(getAdminStats);
  const error = result.nextError as { status?: number; message?: string };

  assert.equal(error.status, 500);
  assert.equal(error.message, "Internal server error.");
  assert.ok(!error.message?.includes("sensitive"));
});

test("GET /api/admin/batches returns all statuses sorted newest first with admin-safe fields", async () => {
  const oldest = createBatch({
    status: "open",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  });
  const dispatched = createBatch({
    status: "dispatched",
    createdAt: new Date("2026-02-01T00:00:00.000Z"),
  });
  const delivered = createBatch({
    status: "delivered",
    createdAt: new Date("2026-03-01T00:00:00.000Z"),
  });
  const newestCancelled = createBatch({
    status: "cancelled",
    createdAt: new Date("2026-04-01T00:00:00.000Z"),
    secretInternal: "must-not-leak",
  });
  batches = [delivered, oldest, newestCancelled, dispatched];

  const result = await callHandler(getAdminBatches);

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);

  const payload = result.payload as {
    success: boolean;
    message: string;
    data: AdminBatchSummary[];
  };

  assert.equal(payload.success, true);
  assert.equal(payload.message, "Batches retrieved successfully.");
  assert.equal(payload.data.length, 4);
  assert.deepEqual(
    payload.data.map((batch) => batch.status),
    ["cancelled", "delivered", "dispatched", "open"]
  );
  assert.equal(batchFindCalls.length, 1);
  assert.deepEqual(batchFindCalls[0].query, {});
  assert.deepEqual(batchFindCalls[0].sort, {
    createdAt: -1,
    _id: -1,
  });

  const newest = payload.data[0];
  assert.equal(newest._id, newestCancelled._id.toHexString());
  assert.equal(newest.cropId, newestCancelled.cropId.toHexString());
  assert.equal(newest.cropName, "Mango");
  assert.equal(newest.category, "Fruit");
  assert.equal(newest.title, "Fresh Mangoes");
  assert.equal(newest.image, "https://example.com/mango.jpg");
  assert.equal(newest.operatorName, "Rahim Uddin");
  assert.equal(newest.operatorEmail, "rahim@example.com");
  assert.equal(newest.harvestDate.getTime(), newestCancelled.harvestDate.getTime());
  assert.equal(newest.totalKg, 100);
  assert.equal(newest.availableKg, 60);
  assert.equal(newest.pricePerKg, 120);
  assert.equal(newest.status, "cancelled");
  assert.equal(newest.createdAt.getTime(), newestCancelled.createdAt.getTime());
  assert.equal("secretInternal" in newest, false);
  assert.equal("description" in newest, false);
  assert.equal("farmName" in newest, false);
});

test("GET /api/admin/batches supports optional status filtering and rejects invalid statuses", async () => {
  batches = [
    createBatch({ status: "open" }),
    createBatch({ status: "dispatched" }),
    createBatch({ status: "delivered" }),
    createBatch({ status: "cancelled" }),
  ];

  const filtered = await callHandler(getAdminBatches, {
    status: "delivered",
  });

  assert.equal(filtered.nextError, undefined);
  assert.equal(filtered.status, 200);
  const filteredPayload = filtered.payload as {
    data: AdminBatchSummary[];
  };
  assert.equal(filteredPayload.data.length, 1);
  assert.equal(filteredPayload.data[0].status, "delivered");
  assert.deepEqual(batchFindCalls[0].query, { status: "delivered" });

  const invalid = await callHandler(getAdminBatches, {
    status: "paid",
  });
  const error = invalid.nextError as { status?: number; message?: string };

  assert.equal(error.status, 400);
  assert.equal(
    error.message,
    "Query parameter 'status' must be one of: open, dispatched, delivered, cancelled."
  );
  assert.equal(batchFindCalls.length, 1);

  await assert.rejects(
    listAllBatchesForAdmin({ status: "invalid" as never }),
    (serviceError: unknown) =>
      serviceError instanceof AdminServiceError &&
      serviceError.code === "ADMIN_VALIDATION_ERROR"
  );
});

test("GET /api/admin/users returns district and excludes sensitive authentication fields", async () => {
  const districtUser = createUser({
    _id: new Types.ObjectId("64b000000000000000000001"),
    name: "District Operator",
    email: "operator@example.com",
    image: "https://example.com/avatar.jpg",
    district: "Rajshahi",
    role: "operator",
    isVerified: true,
    createdAt: new Date("2026-03-01T00:00:00.000Z"),
    password: "hashed-password",
    accessToken: "secret-access-token",
    refreshToken: "secret-refresh-token",
    emailVerified: true,
  });
  const noDistrictUser = createUser({
    _id: new Types.ObjectId("64b000000000000000000002"),
    name: "No District",
    email: "nodistrict@example.com",
    district: undefined,
    role: "user",
    isVerified: false,
    createdAt: new Date("2026-02-01T00:00:00.000Z"),
    password: "another-hash",
  });
  users = [districtUser, noDistrictUser];

  const result = await callHandler(getAllUsers);

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);
  assert.equal(userFindCalls.length, 1);

  const projection = userFindCalls[0].projection ?? {};
  assert.equal(projection.district, 1);
  assert.equal(projection.password, undefined);
  assert.equal(projection.accessToken, undefined);
  assert.equal(projection.refreshToken, undefined);
  assert.equal(projection.emailVerified, undefined);

  const payload = result.payload as {
    success: boolean;
    data: Array<Record<string, unknown>>;
  };

  assert.equal(payload.success, true);
  assert.equal(payload.data.length, 2);
  assert.equal(payload.data[0].district, "Rajshahi");
  assert.equal(payload.data[1].district, null);
  assert.deepEqual(Object.keys(payload.data[0]).sort(), [
    "_id",
    "createdAt",
    "district",
    "email",
    "image",
    "isVerified",
    "name",
    "role",
  ]);

  const serialized = JSON.stringify(payload);
  assert.ok(!serialized.includes("hashed-password"));
  assert.ok(!serialized.includes("another-hash"));
  assert.ok(!serialized.includes("secret-access-token"));
  assert.ok(!serialized.includes("secret-refresh-token"));
  assert.ok(!serialized.includes("emailVerified"));
  assert.ok(!serialized.includes("password"));
});

test("GET /api/admin/users maps database failures to safe 500 errors", async () => {
  failUserFind = true;

  const result = await callHandler(getAllUsers);
  const error = result.nextError as { status?: number; message?: string };

  assert.equal(error.status, 500);
  assert.equal(error.message, "Internal server error.");
  assert.ok(!error.message?.includes("sensitive"));
});

test("GET /api/admin/stats and GET /api/admin/batches require authenticated admin access", () => {
  type RouterStack = Array<{
    route?: {
      path: string;
      methods: Record<string, boolean>;
      stack: Array<{ handle: (...args: never[]) => unknown }>;
    };
  }>;

  const stack = (adminRouter as unknown as { stack: RouterStack }).stack;

  const assertProtected = (
    path: string,
    handler: (...args: never[]) => unknown
  ): void => {
    const route = stack.find(
      (layer) => layer.route?.path === path && layer.route.methods.get
    )?.route;

    assert.ok(route, `Expected GET route for ${path}`);
    assert.equal(route.stack.length, 3);
    assert.equal(route.stack[0].handle, authenticate);
    assert.equal(route.stack[2].handle, handler);

    const roleMiddleware = route.stack[1].handle as unknown as (
      req: Request,
      res: Response,
      next: NextFunction
    ) => void;

    let missingAuthStatus = 0;
    roleMiddleware(
      {} as Request,
      {
        status(code: number) {
          missingAuthStatus = code;
          return this;
        },
        json() {
          return this;
        },
      } as unknown as Response,
      (() => {
        assert.fail("Missing authentication must not pass admin middleware.");
      }) as NextFunction
    );
    assert.equal(missingAuthStatus, 401);

    for (const role of ["user", "operator"] as const) {
      let forbiddenStatus = 0;
      let forbiddenPayload: unknown;
      roleMiddleware(
        {
          auth: {
            userId: new Types.ObjectId().toString(),
            role,
            isVerified: true,
          },
        } as Request,
        {
          status(code: number) {
            forbiddenStatus = code;
            return this;
          },
          json(body: unknown) {
            forbiddenPayload = body;
            return this;
          },
        } as unknown as Response,
        (() => {
          assert.fail(`${role} role must not pass admin-only middleware.`);
        }) as NextFunction
      );

      assert.equal(forbiddenStatus, 403);
      assert.deepEqual(forbiddenPayload, {
        success: false,
        message: "You do not have permission to access this resource.",
      });
    }

    let adminPassed = false;
    roleMiddleware(
      {
        auth: {
          userId: new Types.ObjectId().toString(),
          role: "admin",
          isVerified: true,
        },
      } as Request,
      {} as Response,
      (() => {
        adminPassed = true;
      }) as NextFunction
    );
    assert.equal(adminPassed, true);
  };

  assertProtected("/stats", getAdminStats);
  assertProtected("/batches", getAdminBatches);
});
