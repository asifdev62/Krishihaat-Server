import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Types } from "mongoose";
import type { NextFunction, Request, Response } from "express";
import { authenticate } from "../src/middleware/authenticate.js";
import { BatchModel } from "../src/modules/batch/batch.model.js";
import {
  getOperatorBatches,
  getOperatorStats,
} from "../src/modules/operator/operator.controller.js";
import { operatorRouter } from "../src/modules/operator/operator.route.js";
import { OrderModel } from "../src/modules/order/order.model.js";
import { PaymentModel } from "../src/modules/payment/payment.model.js";
import { UserModel } from "../src/modules/user/user.model.js";

type FakeUser = {
  _id: Types.ObjectId;
  name?: string;
  email?: string;
  role?: string;
  isVerified?: boolean;
  farmName?: string;
};

type FakeBatch = {
  _id: Types.ObjectId;
  operatorEmail: string;
  status: string;
  title: string;
  totalKg: number;
  availableKg: number;
  pricePerKg: number;
  createdAt: Date;
};

type FakeOrder = {
  _id: Types.ObjectId;
  batchId: Types.ObjectId;
  buyerName: string;
  buyerPhone: string;
  quantityKg: number;
  totalAmount: number;
  status: string;
  paymentStatus: string;
  createdAt: Date;
};

type FakePayment = {
  _id: Types.ObjectId;
  orderId: Types.ObjectId;
  batchId: Types.ObjectId;
  amount: number;
  currency: string;
  status: "VALID" | "FAILED" | "CANCELLED";
  operatorEmail: string;
  createdAt: Date;
};

const restorers: Array<() => void> = [];
let users: FakeUser[] = [];
let batches: FakeBatch[] = [];
let orders: FakeOrder[] = [];
let payments: FakePayment[] = [];
let findCalls: Array<{ query: Record<string, unknown>; sort?: Record<string, 1 | -1> }> = [];
let aggregateCalls: Array<{ model: string; pipeline: unknown[] }> = [];
let failAggregate = false;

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

function matchesFilter(
  doc: Record<string, unknown>,
  filter: Record<string, unknown>
): boolean {
  return Object.entries(filter).every(([key, value]) => {
    if (
      typeof value === "object" &&
      value !== null &&
      "$in" in value &&
      Array.isArray((value as { $in: unknown[] }).$in)
    ) {
      const options = (value as { $in: unknown[] }).$in;
      return options.some((option) => String(option) === String(doc[key]));
    }

    return doc[key] === value;
  });
}

function runBatchStatsPipeline(
  records: FakeBatch[],
  pipeline: unknown[]
): unknown[] {
  const match = (pipeline[0] as { $match: Record<string, unknown> }).$match;
  const matched = records.filter((record) =>
    matchesFilter(record as unknown as Record<string, unknown>, match)
  );
  const stats =
    matched.length === 0
      ? []
      : [
          {
            _id: null,
            totalBatches: matched.length,
            openBatches: matched.filter((record) => record.status === "open")
              .length,
          },
        ];
  const ids = matched.map((record) => ({ _id: record._id }));
  return [{ stats, ids }];
}

function runOrderStatsPipeline(
  records: FakeOrder[],
  pipeline: unknown[]
): unknown[] {
  const match = (pipeline[0] as { $match: Record<string, unknown> }).$match;
  const matched = records.filter((record) =>
    matchesFilter(record as unknown as Record<string, unknown>, match)
  );
  if (matched.length === 0) {
    return [];
  }

  return [
    {
      _id: null,
      totalKgSold: matched.reduce((total, record) => total + record.quantityKg, 0),
    },
  ];
}

function runPaymentStatsPipeline(
  records: FakePayment[],
  pipeline: unknown[]
): unknown[] {
  const match = (pipeline[0] as { $match: Record<string, unknown> }).$match;
  const matched = records.filter((record) =>
    matchesFilter(record as unknown as Record<string, unknown>, match)
  );
  if (matched.length === 0) {
    return [];
  }

  return [
    {
      _id: null,
      totalRevenue: matched.reduce((total, record) => total + record.amount, 0),
    },
  ];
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
          return (
            users.find((user) => user._id.toString() === String(id)) ?? null
          );
        },
      };

      return chain;
    }) as never
  );

  patchMethod(
    BatchModel,
    "aggregate",
    (async (pipeline: unknown[]) => {
      aggregateCalls.push({ model: "batch", pipeline });
      if (failAggregate) {
        throw new Error("Simulated raw aggregation failure with secrets.");
      }
      return runBatchStatsPipeline(batches, pipeline);
    }) as never
  );

  patchMethod(
    OrderModel,
    "aggregate",
    (async (pipeline: unknown[]) => {
      aggregateCalls.push({ model: "order", pipeline });
      return runOrderStatsPipeline(orders, pipeline);
    }) as never
  );

  patchMethod(
    PaymentModel,
    "aggregate",
    (async (pipeline: unknown[]) => {
      aggregateCalls.push({ model: "payment", pipeline });
      return runPaymentStatsPipeline(payments, pipeline);
    }) as never
  );

  patchMethod(
    BatchModel,
    "find",
    ((query: Record<string, unknown>) => {
      const call: { query: Record<string, unknown>; sort?: Record<string, 1 | -1> } = {
        query: { ...query },
      };
      findCalls.push(call);
      let sortSpec: Record<string, 1 | -1> | undefined;
      const chain = {
        sort(spec: Record<string, 1 | -1>) {
          sortSpec = spec;
          call.sort = spec;
          return chain;
        },
        async exec() {
          const matched = batches
            .filter((batch) =>
              matchesFilter(
                batch as unknown as Record<string, unknown>,
                query
              )
            )
            .map((batch) => ({ ...batch }));

          if (sortSpec) {
            matched.sort((first, second) => {
              const dateDifference =
                second.createdAt.getTime() - first.createdAt.getTime();
              if (dateDifference !== 0) {
                return dateDifference;
              }

              return second._id.toString().localeCompare(first._id.toString());
            });
          }

          return matched;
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

function createOperatorRequest(
  userId: Types.ObjectId,
  overrides: Record<string, unknown> = {}
): Request {
  return {
    auth: {
      userId: userId.toString(),
      role: "operator",
      isVerified: true,
    },
    query: {
      operatorEmail: "victim-operator@example.com",
      email: "victim-operator@example.com",
    },
    body: {
      operatorEmail: "victim-operator@example.com",
      email: "victim-operator@example.com",
    },
    params: {},
    ...overrides,
  } as unknown as Request;
}

async function callHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>,
  req: Request
): Promise<{ status: number; payload: unknown; nextError: unknown }> {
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

function createBatch(
  operatorEmail: string,
  status: FakeBatch["status"],
  createdAt: string,
  overrides: Partial<FakeBatch> = {}
): FakeBatch {
  return {
    _id: new Types.ObjectId(),
    operatorEmail,
    status,
    title: `Batch ${status}`,
    totalKg: 100,
    availableKg: 60,
    pricePerKg: 50,
    createdAt: new Date(createdAt),
    ...overrides,
  };
}

function seedOperator(userId: Types.ObjectId): void {
  users = [
    {
      _id: userId,
      name: "Verified Operator",
      email: "Operator@Example.com",
      role: "operator",
      isVerified: true,
      farmName: "Green Farm",
    },
    {
      _id: new Types.ObjectId(),
      name: "Other Operator",
      email: "other-operator@example.com",
      role: "operator",
      isVerified: true,
      farmName: "Other Farm",
    },
  ];
}

beforeEach(() => {
  users = [];
  batches = [];
  orders = [];
  payments = [];
  findCalls = [];
  aggregateCalls = [];
  failAggregate = false;
  installMocks();
});

afterEach(() => {
  while (restorers.length > 0) {
    restorers.pop()?.();
  }
});

test("operator stats aggregate only the authenticated operator's batches and VALID payments", async () => {
  const operatorId = new Types.ObjectId();
  seedOperator(operatorId);

  const ownOpenOne = createBatch("operator@example.com", "open", "2026-03-05T00:00:00.000Z");
  const ownOpenTwo = createBatch("operator@example.com", "open", "2026-03-04T00:00:00.000Z");
  const ownDispatched = createBatch("operator@example.com", "dispatched", "2026-03-03T00:00:00.000Z");
  const ownDelivered = createBatch("operator@example.com", "delivered", "2026-03-02T00:00:00.000Z");
  const ownCancelled = createBatch("operator@example.com", "cancelled", "2026-03-01T00:00:00.000Z");
  const otherBatch = createBatch("other-operator@example.com", "open", "2026-03-06T00:00:00.000Z");
  batches = [
    ownOpenOne,
    ownOpenTwo,
    ownDispatched,
    ownDelivered,
    ownCancelled,
    otherBatch,
  ];

  orders = [
    {
      _id: new Types.ObjectId(),
      batchId: ownOpenOne._id,
      buyerName: "Buyer 1",
      buyerPhone: "01700000001",
      quantityKg: 10,
      totalAmount: 550,
      status: "confirmed",
      paymentStatus: "paid",
      createdAt: new Date(),
    },
    {
      _id: new Types.ObjectId(),
      batchId: ownOpenTwo._id,
      buyerName: "Buyer 2",
      buyerPhone: "01700000002",
      quantityKg: 15,
      totalAmount: 800,
      status: "confirmed",
      paymentStatus: "paid",
      createdAt: new Date(),
    },
    {
      _id: new Types.ObjectId(),
      batchId: ownDispatched._id,
      buyerName: "Buyer 3",
      buyerPhone: "01700000003",
      quantityKg: 5,
      totalAmount: 300,
      status: "dispatched",
      paymentStatus: "paid",
      createdAt: new Date(),
    },
    {
      _id: new Types.ObjectId(),
      batchId: ownOpenOne._id,
      buyerName: "Buyer 4",
      buyerPhone: "01700000004",
      quantityKg: 7,
      totalAmount: 400,
      status: "pending",
      paymentStatus: "unpaid",
      createdAt: new Date(),
    },
    {
      _id: new Types.ObjectId(),
      batchId: ownDelivered._id,
      buyerName: "Buyer 5",
      buyerPhone: "01700000005",
      quantityKg: 8,
      totalAmount: 450,
      status: "cancelled",
      paymentStatus: "refund_pending",
      createdAt: new Date(),
    },
    {
      _id: new Types.ObjectId(),
      batchId: otherBatch._id,
      buyerName: "Other Buyer",
      buyerPhone: "01700000006",
      quantityKg: 100,
      totalAmount: 5000,
      status: "confirmed",
      paymentStatus: "paid",
      createdAt: new Date(),
    },
  ];

  payments = [
    {
      _id: new Types.ObjectId(),
      orderId: orders[0]._id,
      batchId: ownOpenOne._id,
      amount: 1000,
      currency: "BDT",
      status: "VALID",
      operatorEmail: "operator@example.com",
      createdAt: new Date(),
    },
    {
      _id: new Types.ObjectId(),
      orderId: orders[1]._id,
      batchId: ownOpenTwo._id,
      amount: 2500.5,
      currency: "BDT",
      status: "VALID",
      operatorEmail: "operator@example.com",
      createdAt: new Date(),
    },
    {
      _id: new Types.ObjectId(),
      orderId: new Types.ObjectId(),
      batchId: ownDispatched._id,
      amount: 500,
      currency: "BDT",
      status: "FAILED",
      operatorEmail: "operator@example.com",
      createdAt: new Date(),
    },
    {
      _id: new Types.ObjectId(),
      orderId: new Types.ObjectId(),
      batchId: ownDelivered._id,
      amount: 300,
      currency: "BDT",
      status: "CANCELLED",
      operatorEmail: "operator@example.com",
      createdAt: new Date(),
    },
    {
      _id: new Types.ObjectId(),
      orderId: orders[3]._id,
      batchId: ownOpenOne._id,
      amount: 200,
      currency: "BDT",
      status: "VALID",
      operatorEmail: "operator@example.com",
      createdAt: new Date(),
    },
    {
      _id: new Types.ObjectId(),
      orderId: orders[5]._id,
      batchId: otherBatch._id,
      amount: 9999,
      currency: "BDT",
      status: "VALID",
      operatorEmail: "other-operator@example.com",
      createdAt: new Date(),
    },
  ];

  const result = await callHandler(
    getOperatorStats,
    createOperatorRequest(operatorId)
  );

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);

  const payload = result.payload as {
    success: boolean;
    message: string;
    data: {
      totalBatches: number;
      openBatches: number;
      totalKgSold: number;
      totalRevenue: number;
    };
  };
  assert.equal(payload.success, true);
  assert.equal(payload.message, "Operator statistics retrieved successfully.");
  assert.deepEqual(payload.data, {
    totalBatches: 5,
    openBatches: 2,
    totalKgSold: 30,
    totalRevenue: 3700.5,
  });

  const paymentAggregate = aggregateCalls.find(
    (call) => call.model === "payment"
  );
  assert.ok(paymentAggregate);
  const paymentMatch = (
    paymentAggregate.pipeline[0] as { $match: Record<string, unknown> }
  ).$match;
  assert.equal(paymentMatch.status, "VALID");
  const batchIds = (paymentMatch.batchId as { $in: unknown[] }).$in;
  assert.equal(batchIds.length, 5);
  assert.ok(batchIds.every((id) => batches.slice(0, 5).some((b) => b._id === id)));
});

test("operator stats return zeros when the operator has no batches", async () => {
  const operatorId = new Types.ObjectId();
  seedOperator(operatorId);
  batches = [createBatch("other-operator@example.com", "open", "2026-03-01T00:00:00.000Z")];

  const result = await callHandler(
    getOperatorStats,
    createOperatorRequest(operatorId)
  );

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);
  assert.deepEqual(
    (result.payload as { data: Record<string, number> }).data,
    {
      totalBatches: 0,
      openBatches: 0,
      totalKgSold: 0,
      totalRevenue: 0,
    }
  );
  assert.equal(
    aggregateCalls.filter((call) => call.model !== "batch").length,
    0
  );
});

test("operator stats hide database errors behind a safe 500 response", async () => {
  const operatorId = new Types.ObjectId();
  seedOperator(operatorId);
  failAggregate = true;

  const result = await callHandler(
    getOperatorStats,
    createOperatorRequest(operatorId)
  );

  const error = result.nextError as { status?: number; message?: string };
  assert.equal(error.status, 500);
  assert.equal(error.message, "Internal server error.");
  assert.ok(!error.message?.includes("secrets"));
});

test("operator batches include every status for only the authenticated operator and ignore client identity", async () => {
  const operatorId = new Types.ObjectId();
  seedOperator(operatorId);

  const ownBatches = [
    createBatch("operator@example.com", "open", "2026-03-04T00:00:00.000Z"),
    createBatch("operator@example.com", "dispatched", "2026-03-03T00:00:00.000Z"),
    createBatch("operator@example.com", "delivered", "2026-03-02T00:00:00.000Z"),
    createBatch("operator@example.com", "cancelled", "2026-03-01T00:00:00.000Z"),
  ];
  batches = [
    ...ownBatches,
    createBatch("other-operator@example.com", "open", "2026-03-05T00:00:00.000Z"),
  ];

  const result = await callHandler(
    getOperatorBatches,
    createOperatorRequest(operatorId)
  );

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);

  const payload = result.payload as {
    success: boolean;
    message: string;
    data: FakeBatch[];
  };
  assert.equal(payload.success, true);
  assert.equal(payload.message, "Operator batches retrieved successfully.");
  assert.equal(payload.data.length, 4);
  assert.deepEqual(
    payload.data.map((batch) => batch.status),
    ["open", "dispatched", "delivered", "cancelled"]
  );
  assert.ok(
    payload.data.every((batch) => batch.operatorEmail === "operator@example.com")
  );

  assert.equal(findCalls.length, 1);
  assert.deepEqual(findCalls[0].query, {
    operatorEmail: "operator@example.com",
  });
  assert.deepEqual(findCalls[0].sort, { createdAt: -1, _id: -1 });
});

test("operator controllers require verified operator authentication", async () => {
  const operatorId = new Types.ObjectId();
  seedOperator(operatorId);

  const missingAuth = await callHandler(
    getOperatorStats,
    {
      params: {},
      query: {},
      body: {},
    } as unknown as Request
  );
  assert.equal((missingAuth.nextError as { status?: number }).status, 401);

  const nonOperator = await callHandler(
    getOperatorBatches,
    {
      auth: {
        userId: operatorId.toString(),
        role: "user",
        isVerified: true,
      },
      params: {},
      query: {},
      body: {},
    } as unknown as Request
  );
  assert.equal((nonOperator.nextError as { status?: number }).status, 403);

  const unverified = await callHandler(
    getOperatorStats,
    {
      auth: {
        userId: operatorId.toString(),
        role: "operator",
        isVerified: false,
      },
      params: {},
      query: {},
      body: {},
    } as unknown as Request
  );
  assert.equal((unverified.nextError as { status?: number }).status, 403);

  users[0].isVerified = false;
  const unverifiedInDatabase = await callHandler(
    getOperatorStats,
    createOperatorRequest(operatorId)
  );
  assert.equal(
    (unverifiedInDatabase.nextError as { status?: number }).status,
    403
  );
});

test("operator routes are protected by authentication and verified-operator middleware", () => {
  type RouterStack = Array<{
    route?: {
      path: string;
      methods: Record<string, boolean>;
      stack: Array<{ handle: (...args: never[]) => unknown }>;
    };
  }>;

  const stack = (operatorRouter as unknown as { stack: RouterStack }).stack;

  for (const expected of [
    { path: "/stats", handler: getOperatorStats },
    { path: "/batches", handler: getOperatorBatches },
  ]) {
    const route = stack.find(
      (layer) => layer.route?.path === expected.path && layer.route.methods.get
    )?.route;

    assert.ok(route);
    assert.equal(route.stack.length, 3);
    assert.equal(route.stack[0].handle, authenticate);
    assert.equal(route.stack[2].handle, expected.handler);

    const operatorMiddleware = route.stack[1].handle as unknown as (
      req: Request,
      res: Response,
      next: NextFunction
    ) => void;

    let missingAuthStatus = 0;
    operatorMiddleware(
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
        assert.fail("Missing authentication must not pass operator middleware.");
      }) as NextFunction
    );
    assert.equal(missingAuthStatus, 401);

    for (const auth of [
      { role: "user", isVerified: true },
      { role: "admin", isVerified: true },
      { role: "operator", isVerified: false },
    ]) {
      let forbiddenStatus = 0;
      operatorMiddleware(
        {
          auth: {
            userId: new Types.ObjectId().toString(),
            ...auth,
          },
        } as Request,
        {
          status(code: number) {
            forbiddenStatus = code;
            return this;
          },
          json() {
            return this;
          },
        } as unknown as Response,
        (() => {
          assert.fail("Unauthorized role must not pass operator middleware.");
        }) as NextFunction
      );
      assert.equal(forbiddenStatus, 403);
    }

    let verifiedOperatorPassed = false;
    operatorMiddleware(
      {
        auth: {
          userId: new Types.ObjectId().toString(),
          role: "operator",
          isVerified: true,
        },
      } as Request,
      {} as Response,
      (() => {
        verifiedOperatorPassed = true;
      }) as NextFunction
    );
    assert.equal(verifiedOperatorPassed, true);
  }
});
