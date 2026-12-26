import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import mongoose, { Types } from "mongoose";
import type { NextFunction, Request, Response } from "express";
import { authenticate } from "../src/middleware/authenticate.js";
import {
  deleteBatch as deleteBatchController,
  getBatchOrders as getBatchOrdersController,
  updateBatchStatus as updateBatchStatusController,
} from "../src/modules/batch/batch.controller.js";
import { batchRouter } from "../src/modules/batch/batch.route.js";
import { OrderModel } from "../src/modules/order/order.model.js";
import { BatchModel } from "../src/modules/batch/batch.model.js";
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
  cropId: Types.ObjectId;
  operatorEmail: string;
  status: string;
  title: string;
  totalKg: number;
  availableKg: number;
  pricePerKg: number;
  deliveryCharge: number;
  harvestDate: Date;
  createdAt: Date;
  [key: string]: unknown;
};

type FakeOrder = {
  _id: Types.ObjectId;
  batchId: Types.ObjectId;
  batchTitle: string;
  cropName: string;
  operatorEmail: string;
  buyerName: string;
  buyerEmail: string;
  buyerPhone: string;
  deliveryAddress: string;
  deliveryDistrict: string;
  quantityKg: number;
  pricePerKg: number;
  deliveryCharge: number;
  totalAmount: number;
  status: string;
  paymentStatus: string;
  tranId: string;
  createdAt: Date;
  [key: string]: unknown;
};

type FakePayment = {
  _id: Types.ObjectId;
  orderId: Types.ObjectId;
  batchId: Types.ObjectId;
  tranId: string;
  amount: number;
  currency: string;
  status: "VALID" | "FAILED" | "CANCELLED";
  buyerEmail: string;
  operatorEmail: string;
  cropName: string;
  createdAt: Date;
};

type FakeState = {
  batches: Map<string, FakeBatch>;
  orders: Map<string, FakeOrder>;
  payments: FakePayment[];
};

type FakeSession = {
  ended: boolean;
  withTransaction: <T>(fn: () => Promise<T>) => Promise<T>;
  endSession: () => Promise<void>;
};

const restorers: Array<() => void> = [];
let users: FakeUser[] = [];
let operatorId = new Types.ObjectId();
let committedState: FakeState = createEmptyState();
let transactionState: FakeState | null = null;
let activeSession: FakeSession | null = null;
let failOrderUpdate = false;
let sessions: FakeSession[] = [];
let updateManyCalls: Array<{
  filter: Record<string, unknown>;
  update: Record<string, unknown>;
  options: Record<string, unknown>;
}> = [];
let paymentAggregateCalls: unknown[][] = [];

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

function createEmptyState(): FakeState {
  return {
    batches: new Map(),
    orders: new Map(),
    payments: [],
  };
}

function cloneState(state: FakeState): FakeState {
  return {
    batches: new Map(
      Array.from(state.batches.entries()).map(([id, batch]) => [
        id,
        { ...batch },
      ])
    ),
    orders: new Map(
      Array.from(state.orders.entries()).map(([id, order]) => [
        id,
        { ...order },
      ])
    ),
    payments: state.payments.map((payment) => ({ ...payment })),
  };
}

function createFakeSession(): FakeSession {
  const session: FakeSession = {
    ended: false,
    async withTransaction<T>(fn: () => Promise<T>): Promise<T> {
      transactionState = cloneState(committedState);
      activeSession = session;

      try {
        const result = await fn();
        committedState = transactionState;
        return result;
      } finally {
        transactionState = null;
        activeSession = null;
      }
    },
    async endSession(): Promise<void> {
      session.ended = true;
    },
  };

  return session;
}

function getActiveState(session: unknown): FakeState {
  if (
    session !== undefined &&
    session !== null &&
    session === activeSession &&
    transactionState !== null
  ) {
    return transactionState;
  }

  return committedState;
}

function resetData(): void {
  committedState = createEmptyState();
  transactionState = null;
  activeSession = null;
  failOrderUpdate = false;
  sessions = [];
  updateManyCalls = [];
  paymentAggregateCalls = [];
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
    "findById",
    ((id: unknown) => {
      let querySession: unknown = null;
      const chain = {
        session(session: unknown) {
          querySession = session;
          return chain;
        },
        select() {
          return chain;
        },
        async exec() {
          const state = getActiveState(querySession);
          const batch = state.batches.get(String(id));
          return batch ? { ...batch } : null;
        },
      };

      return chain;
    }) as never
  );

  patchMethod(
    BatchModel,
    "findOneAndUpdate",
    ((
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options: Record<string, unknown> = {}
    ) => {
      return {
        async exec() {
          const state = getActiveState(options.session);
          const batch = state.batches.get(String(filter._id));
          if (!batch) {
            return null;
          }

          if (
            typeof filter.status === "string" &&
            batch.status !== filter.status
          ) {
            return null;
          }

          const set = update.$set as Record<string, unknown> | undefined;
          if (set) {
            Object.assign(batch, set);
          }

          return { ...batch };
        },
      };
    }) as never
  );

  patchMethod(
    BatchModel,
    "findOneAndDelete",
    ((filter: Record<string, unknown>) => {
      let querySession: unknown = null;
      const chain = {
        session(session: unknown) {
          querySession = session;
          return chain;
        },
        async exec() {
          const state = getActiveState(querySession);
          const batch = state.batches.get(String(filter._id));
          if (!batch) {
            return null;
          }

          if (
            typeof filter.status === "string" &&
            batch.status !== filter.status
          ) {
            return null;
          }

          state.batches.delete(String(filter._id));
          return { ...batch };
        },
      };

      return chain;
    }) as never
  );

  patchMethod(
    OrderModel,
    "find",
    ((filter: Record<string, unknown>) => {
      let projection: Record<string, unknown> | undefined;
      let sortSpec: Record<string, 1 | -1> | undefined;
      const chain = {
        session() {
          return chain;
        },
        select(selected: Record<string, unknown>) {
          projection = selected;
          return chain;
        },
        sort(spec: Record<string, 1 | -1>) {
          sortSpec = spec;
          return chain;
        },
        async lean() {
          const state = getActiveState(null);
          const matched = Array.from(state.orders.values())
            .filter(
              (order) =>
                (filter.batchId === undefined ||
                  String(order.batchId) === String(filter.batchId)) &&
                (filter.status === undefined || order.status === filter.status)
            )
            .map((order) => {
              if (!projection) {
                return { ...order };
              }

              const projected: Record<string, unknown> = {};
              for (const [key, include] of Object.entries(projection)) {
                if (include && key in order) {
                  projected[key] = order[key];
                }
              }
              return projected;
            });

          if (sortSpec) {
            matched.sort((first, second) => {
              const firstCreated = first.createdAt as Date;
              const secondCreated = second.createdAt as Date;
              const dateDifference =
                secondCreated.getTime() - firstCreated.getTime();
              if (dateDifference !== 0) {
                return dateDifference;
              }

              return String(second._id).localeCompare(String(first._id));
            });
          }

          return matched;
        },
      };

      return chain;
    }) as never
  );

  patchMethod(
    OrderModel,
    "findOne",
    ((filter: Record<string, unknown>) => {
      let querySession: unknown = null;
      const chain = {
        session(session: unknown) {
          querySession = session;
          return chain;
        },
        select() {
          return chain;
        },
        async lean() {
          const state = getActiveState(querySession);
          for (const order of state.orders.values()) {
            if (
              filter.batchId !== undefined &&
              String(order.batchId) !== String(filter.batchId)
            ) {
              continue;
            }

            if (
              typeof filter.status === "string" &&
              order.status !== filter.status
            ) {
              continue;
            }

            return { ...order };
          }

          return null;
        },
      };

      return chain;
    }) as never
  );

  patchMethod(
    OrderModel,
    "updateMany",
    ((
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options: Record<string, unknown> = {}
    ) => {
      updateManyCalls.push({ filter, update, options });

      return {
        async exec() {
          if (failOrderUpdate) {
            throw new Error(
              "Simulated order update failure with sensitive details."
            );
          }

          const state = getActiveState(options.session);
          let modifiedCount = 0;
          const set = update.$set as Record<string, unknown> | undefined;
          const push = update.$push as Record<string, unknown> | undefined;

          for (const order of state.orders.values()) {
            if (String(order.batchId) !== String(filter.batchId)) {
              continue;
            }

            if (
              typeof filter.status === "string" &&
              order.status !== filter.status
            ) {
              continue;
            }

            if (set) {
              Object.assign(order, set);
              modifiedCount += 1;
            }

            if (push) {
              for (const [key, value] of Object.entries(push)) {
                const current = (order as Record<string, unknown>)[key];
                (order as Record<string, unknown>)[key] = Array.isArray(current)
                  ? [...current, value]
                  : [value];
              }
            }
          }

          return { modifiedCount };
        },
      };
    }) as never
  );

  patchMethod(
    PaymentModel,
    "aggregate",
    (async (pipeline: unknown[]) => {
      paymentAggregateCalls.push(pipeline);
      const match = (pipeline[0] as { $match: Record<string, unknown> }).$match;
      const state = getActiveState(null);
      const matched = state.payments.filter((payment) => {
        if (
          match.batchId !== undefined &&
          String(payment.batchId) !== String(match.batchId)
        ) {
          return false;
        }

        if (match.status !== undefined && payment.status !== match.status) {
          return false;
        }

        return true;
      });

      if (matched.length === 0) {
        return [];
      }

      return [
        {
          _id: null,
          revenue: matched.reduce((total, payment) => total + payment.amount, 0),
        },
      ];
    }) as never
  );

  patchMethod(
    mongoose.connection,
    "startSession",
    (async () => {
      const session = createFakeSession();
      sessions.push(session);
      return session;
    }) as typeof mongoose.connection.startSession
  );
}

function addBatch(overrides: Partial<FakeBatch> = {}): FakeBatch {
  const batch: FakeBatch = {
    _id: new Types.ObjectId(),
    cropId: new Types.ObjectId(),
    operatorEmail: "operator@example.com",
    status: "open",
    title: "Rajshahi Mango Batch",
    totalKg: 100,
    availableKg: 70,
    pricePerKg: 100,
    deliveryCharge: 50,
    harvestDate: new Date("2030-06-10T00:00:00.000Z"),
    createdAt: new Date("2026-03-01T00:00:00.000Z"),
    ...overrides,
  };

  committedState.batches.set(batch._id.toString(), batch);
  return batch;
}

function addOrder(
  batchId: Types.ObjectId,
  overrides: Partial<FakeOrder> = {}
): FakeOrder {
  const order: FakeOrder = {
    _id: new Types.ObjectId(),
    batchId,
    batchTitle: "Rajshahi Mango Batch",
    cropName: "Himsagar Mango",
    operatorEmail: "operator@example.com",
    buyerName: "City Buyer",
    buyerEmail: "buyer@example.com",
    buyerPhone: "01700000000",
    deliveryAddress: "House 1, Road 2",
    deliveryDistrict: "Dhaka",
    quantityKg: 10,
    pricePerKg: 100,
    deliveryCharge: 50,
    totalAmount: 1050,
    status: "confirmed",
    paymentStatus: "paid",
    tranId: `KH-${new Types.ObjectId().toString()}`,
    createdAt: new Date("2026-03-02T00:00:00.000Z"),
    ...overrides,
  };

  committedState.orders.set(order._id.toString(), order);
  return order;
}

function addPayment(
  order: FakeOrder,
  overrides: Partial<FakePayment> = {}
): FakePayment {
  const payment: FakePayment = {
    _id: new Types.ObjectId(),
    orderId: order._id,
    batchId: order.batchId,
    tranId: order.tranId,
    amount: order.totalAmount,
    currency: "BDT",
    status: "VALID",
    buyerEmail: order.buyerEmail,
    operatorEmail: order.operatorEmail,
    cropName: order.cropName,
    createdAt: new Date("2026-03-03T00:00:00.000Z"),
    ...overrides,
  };

  committedState.payments.push(payment);
  return payment;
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
  batchId: string,
  body: unknown = {}
): Request {
  return {
    auth: {
      userId: operatorId.toString(),
      role: "operator",
      isVerified: true,
    },
    params: { id: batchId },
    query: {
      operatorEmail: "victim-operator@example.com",
      email: "victim-operator@example.com",
    },
    body,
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

async function callUpdateStatus(
  batchId: string,
  body: unknown
): Promise<{ status: number; payload: unknown; nextError: unknown }> {
  return callHandler(
    updateBatchStatusController,
    createOperatorRequest(batchId, body)
  );
}

async function callGetBatchOrders(
  batchId: string
): Promise<{ status: number; payload: unknown; nextError: unknown }> {
  return callHandler(
    getBatchOrdersController,
    createOperatorRequest(batchId)
  );
}

async function callDeleteBatch(
  batchId: string
): Promise<{ status: number; payload: unknown; nextError: unknown }> {
  return callHandler(deleteBatchController, createOperatorRequest(batchId));
}

beforeEach(() => {
  operatorId = new Types.ObjectId();
  users = [
    {
      _id: operatorId,
      name: "Verified Operator",
      email: "Operator@Example.com",
      role: "operator",
      isVerified: true,
      farmName: "Green Farm",
    },
  ];
  resetData();
  installMocks();
});

afterEach(() => {
  while (restorers.length > 0) {
    restorers.pop()?.();
  }
});

test("batch lifecycle routes require authentication, verified-operator checks and correct handlers", () => {
  type RouterStack = Array<{
    route?: {
      path: string;
      methods: Record<string, boolean>;
      stack: Array<{ handle: (...args: never[]) => unknown }>;
    };
  }>;

  const stack = (batchRouter as unknown as { stack: RouterStack }).stack;
  const expectations = [
    {
      path: "/:id/status",
      method: "patch" as const,
      handler: updateBatchStatusController,
    },
    {
      path: "/:id/orders",
      method: "get" as const,
      handler: getBatchOrdersController,
    },
    {
      path: "/:id",
      method: "delete" as const,
      handler: deleteBatchController,
    },
  ];

  for (const expected of expectations) {
    const route = stack.find(
      (layer) =>
        layer.route?.path === expected.path &&
        layer.route.methods[expected.method]
    )?.route;

    assert.ok(route);
    assert.equal(route.stack.length, 3);
    assert.equal(route.stack[0].handle, authenticate);
    assert.equal(route.stack[2].handle, expected.handler);
  }
});

test("open -> dispatched updates the batch and cascades confirmed orders to dispatched", async () => {
  const batch = addBatch({ status: "open" });
  const confirmed = addOrder(batch._id, {
    status: "confirmed",
    paymentStatus: "paid",
  });
  const pending = addOrder(batch._id, {
    status: "pending",
    paymentStatus: "unpaid",
  });
  const failed = addOrder(batch._id, {
    status: "failed",
    paymentStatus: "unpaid",
  });

  const result = await callUpdateStatus(batch._id.toString(), {
    status: "dispatched",
  });

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);
  const payload = result.payload as {
    success: boolean;
    message: string;
    data: { status: string };
  };
  assert.equal(payload.success, true);
  assert.equal(payload.message, "Batch status updated successfully.");
  assert.equal(payload.data.status, "dispatched");

  const storedBatch = committedState.batches.get(batch._id.toString());
  assert.equal(storedBatch?.status, "dispatched");
  assert.equal(
    committedState.orders.get(confirmed._id.toString())?.status,
    "dispatched"
  );
  assert.equal(
    committedState.orders.get(confirmed._id.toString())?.paymentStatus,
    "paid"
  );
  assert.equal(
    committedState.orders.get(pending._id.toString())?.status,
    "pending"
  );
  assert.equal(
    committedState.orders.get(pending._id.toString())?.paymentStatus,
    "unpaid"
  );
  assert.equal(
    committedState.orders.get(failed._id.toString())?.status,
    "failed"
  );

  assert.equal(updateManyCalls.length, 1);
  assert.deepEqual(updateManyCalls[0].filter, {
    batchId: batch._id,
    status: "confirmed",
  });
  assert.deepEqual(updateManyCalls[0].update.$set, {
    status: "dispatched",
  });
  assert.deepEqual(updateManyCalls[0].update.$push, {
    statusHistory: {
      status: "dispatched",
      changedAt: (updateManyCalls[0].update.$push as { statusHistory: { changedAt: unknown } }).statusHistory.changedAt,
      note: "Order dispatched by operator.",
    },
  });
  assert.ok(
    (updateManyCalls[0].update.$push as { statusHistory: { changedAt: unknown } }).statusHistory.changedAt instanceof Date
  );
  assert.equal(
    (committedState.orders.get(
      Array.from(committedState.orders.values()).find(
        (order) => order.status === "dispatched"
      )!._id.toString()
    )?.statusHistory as unknown[])?.length,
    1
  );
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].ended, true);
});

test("open -> cancelled cancels confirmed orders and marks their paymentStatus refund_pending", async () => {
  const batch = addBatch({ status: "open" });
  const confirmedOne = addOrder(batch._id, {
    status: "confirmed",
    paymentStatus: "paid",
  });
  const confirmedTwo = addOrder(batch._id, {
    status: "confirmed",
    paymentStatus: "paid",
  });
  const pending = addOrder(batch._id, {
    status: "pending",
    paymentStatus: "unpaid",
  });

  const result = await callUpdateStatus(batch._id.toString(), {
    status: "cancelled",
  });

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);
  assert.equal(
    (result.payload as { data: { status: string } }).data.status,
    "cancelled"
  );
  assert.equal(
    committedState.batches.get(batch._id.toString())?.status,
    "cancelled"
  );

  for (const order of [confirmedOne, confirmedTwo]) {
    const stored = committedState.orders.get(order._id.toString());
    assert.equal(stored?.status, "cancelled");
    assert.equal(stored?.paymentStatus, "refund_pending");
  }

  const storedPending = committedState.orders.get(pending._id.toString());
  assert.equal(storedPending?.status, "pending");
  assert.equal(storedPending?.paymentStatus, "unpaid");

  assert.deepEqual(updateManyCalls[0].filter, {
    batchId: batch._id,
    status: "confirmed",
  });
  assert.deepEqual(updateManyCalls[0].update.$set, {
    status: "cancelled",
    paymentStatus: "refund_pending",
  });
  assert.equal(
    (updateManyCalls[0].update.$push as { statusHistory: { status: string } })
      .statusHistory.status,
    "cancelled"
  );
});

test("dispatched -> delivered updates the batch and dispatched orders to delivered", async () => {
  const batch = addBatch({ status: "dispatched" });
  const dispatched = addOrder(batch._id, {
    status: "dispatched",
    paymentStatus: "paid",
  });
  const confirmed = addOrder(batch._id, {
    status: "confirmed",
    paymentStatus: "paid",
  });

  const result = await callUpdateStatus(batch._id.toString(), {
    status: "delivered",
  });

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);
  assert.equal(
    committedState.batches.get(batch._id.toString())?.status,
    "delivered"
  );
  assert.equal(
    committedState.orders.get(dispatched._id.toString())?.status,
    "delivered"
  );
  assert.equal(
    committedState.orders.get(dispatched._id.toString())?.paymentStatus,
    "paid"
  );
  assert.equal(
    committedState.orders.get(confirmed._id.toString())?.status,
    "confirmed"
  );

  assert.deepEqual(updateManyCalls[0].filter, {
    batchId: batch._id,
    status: "dispatched",
  });
  assert.deepEqual(updateManyCalls[0].update.$set, {
    status: "delivered",
  });
  assert.equal(
    (updateManyCalls[0].update.$push as { statusHistory: { status: string } })
      .statusHistory.status,
    "delivered"
  );
});

test("invalid batch status transitions are rejected with 409 and leave data unchanged", async () => {
  const invalidTransitions = [
    { from: "open", to: "delivered" },
    { from: "open", to: "open" },
    { from: "dispatched", to: "open" },
    { from: "dispatched", to: "cancelled" },
    { from: "delivered", to: "dispatched" },
    { from: "cancelled", to: "open" },
  ];

  for (const transition of invalidTransitions) {
    resetData();
    const batch = addBatch({ status: transition.from });
    const confirmed = addOrder(batch._id, {
      status: "confirmed",
      paymentStatus: "paid",
    });

    const result = await callUpdateStatus(batch._id.toString(), {
      status: transition.to,
    });

    const error = result.nextError as { status?: number; message?: string };
    assert.equal(error.status, 409);
    assert.match(error.message ?? "", /Cannot change batch status/);
    assert.equal(
      committedState.batches.get(batch._id.toString())?.status,
      transition.from
    );
    assert.equal(
      committedState.orders.get(confirmed._id.toString())?.status,
      "confirmed"
    );
    assert.equal(
      committedState.orders.get(confirmed._id.toString())?.paymentStatus,
      "paid"
    );
    assert.equal(updateManyCalls.length, 0);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].ended, true);
  }
});

test("invalid status payloads, batch IDs and missing batches are validated", async () => {
  const batch = addBatch({ status: "open" });

  for (const body of [
    {},
    { status: "archived" },
    { status: 42 },
    null,
  ]) {
    const result = await callUpdateStatus(batch._id.toString(), body);
    const error = result.nextError as { status?: number };
    assert.equal(error.status, 400);
  }

  const invalidId = await callUpdateStatus("not-a-valid-id", {
    status: "dispatched",
  });
  assert.equal((invalidId.nextError as { status?: number }).status, 400);

  const missingBatch = await callUpdateStatus(new Types.ObjectId().toString(), {
    status: "dispatched",
  });
  assert.equal((missingBatch.nextError as { status?: number }).status, 404);
  assert.equal(sessions.length, 0);
  assert.equal(committedState.batches.get(batch._id.toString())?.status, "open");
});

test("batch lifecycle controllers enforce ownership, authentication and verification", async () => {
  const foreignBatch = addBatch({
    status: "open",
    operatorEmail: "someone-else@example.com",
  });

  const notOwner = await callUpdateStatus(foreignBatch._id.toString(), {
    status: "dispatched",
  });
  assert.equal((notOwner.nextError as { status?: number }).status, 403);
  assert.equal(
    committedState.batches.get(foreignBatch._id.toString())?.status,
    "open"
  );

  const notOwnerOrders = await callGetBatchOrders(foreignBatch._id.toString());
  assert.equal((notOwnerOrders.nextError as { status?: number }).status, 403);

  const notOwnerDelete = await callDeleteBatch(foreignBatch._id.toString());
  assert.equal((notOwnerDelete.nextError as { status?: number }).status, 403);
  assert.ok(committedState.batches.has(foreignBatch._id.toString()));

  const missingAuth = await callHandler(updateBatchStatusController, {
    params: { id: foreignBatch._id.toString() },
    body: { status: "dispatched" },
    query: {},
  } as unknown as Request);
  assert.equal((missingAuth.nextError as { status?: number }).status, 401);

  const unverified = await callHandler(updateBatchStatusController, {
    auth: {
      userId: operatorId.toString(),
      role: "operator",
      isVerified: false,
    },
    params: { id: foreignBatch._id.toString() },
    body: { status: "dispatched" },
    query: {},
  } as unknown as Request);
  assert.equal((unverified.nextError as { status?: number }).status, 403);
});

test("batch status transition rolls back the batch when the order cascade fails", async () => {
  const batch = addBatch({ status: "open" });
  const confirmed = addOrder(batch._id, {
    status: "confirmed",
    paymentStatus: "paid",
  });
  failOrderUpdate = true;

  const result = await callUpdateStatus(batch._id.toString(), {
    status: "dispatched",
  });

  const error = result.nextError as { status?: number; message?: string };
  assert.equal(error.status, 500);
  assert.equal(error.message, "Internal server error.");
  assert.ok(!error.message?.includes("sensitive"));
  assert.equal(
    committedState.batches.get(batch._id.toString())?.status,
    "open"
  );
  assert.equal(
    committedState.orders.get(confirmed._id.toString())?.status,
    "confirmed"
  );
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].ended, true);
});

test("batch orders include safe buyer details and accurate summary totals", async () => {
  const batch = addBatch({
    status: "open",
    availableKg: 25,
  });
  const otherBatch = addBatch({
    status: "open",
    operatorEmail: "other-operator@example.com",
  });

  const paidConfirmed = addOrder(batch._id, {
    buyerName: "Ayesha Buyer",
    buyerEmail: "ayesha@example.com",
    buyerPhone: "01711111111",
    deliveryDistrict: "Dhaka",
    deliveryAddress: "House 1, Dhanmondi",
    quantityKg: 10,
    totalAmount: 1050,
    status: "confirmed",
    paymentStatus: "paid",
    createdAt: new Date("2026-03-01T10:00:00.000Z"),
  });
  const paidDispatched = addOrder(batch._id, {
    buyerName: "Rahim Buyer",
    buyerEmail: "rahim@example.com",
    buyerPhone: "01722222222",
    deliveryDistrict: "Chattogram",
    deliveryAddress: "Road 5, Agrabad",
    quantityKg: 5,
    totalAmount: 550,
    status: "dispatched",
    paymentStatus: "paid",
    createdAt: new Date("2026-03-02T10:00:00.000Z"),
  });
  const pendingOrder = addOrder(batch._id, {
    buyerName: "Pending Buyer",
    buyerEmail: "pending@example.com",
    buyerPhone: "01733333333",
    deliveryDistrict: "Khulna",
    deliveryAddress: "Road 6, Sonadanga",
    quantityKg: 7,
    totalAmount: 750,
    status: "pending",
    paymentStatus: "unpaid",
    createdAt: new Date("2026-03-03T10:00:00.000Z"),
  });
  const refundOrder = addOrder(batch._id, {
    buyerName: "Refund Buyer",
    buyerEmail: "refund@example.com",
    buyerPhone: "01744444444",
    deliveryDistrict: "Sylhet",
    deliveryAddress: "Road 7, Zindabazar",
    quantityKg: 3,
    totalAmount: 350,
    status: "cancelled",
    paymentStatus: "refund_pending",
    createdAt: new Date("2026-03-04T10:00:00.000Z"),
  });
  const otherOrder = addOrder(otherBatch._id, {
    quantityKg: 99,
    totalAmount: 9950,
    status: "confirmed",
    paymentStatus: "paid",
  });

  addPayment(paidConfirmed, { amount: 1050, status: "VALID" });
  addPayment(paidDispatched, { amount: 550, status: "VALID" });
  addPayment(pendingOrder, { amount: 999, status: "FAILED" });
  addPayment(refundOrder, { amount: 888, status: "CANCELLED" });
  addPayment(otherOrder, { amount: 4444, status: "VALID" });

  const result = await callGetBatchOrders(batch._id.toString());

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);

  const payload = result.payload as {
    success: boolean;
    message: string;
    data: {
      orders: Array<Record<string, unknown>>;
      summary: {
        totalOrders: number;
        totalKgSold: number;
        remainingKg: number;
        revenue: number;
      };
    };
  };
  assert.equal(payload.success, true);
  assert.equal(payload.message, "Batch orders retrieved successfully.");
  assert.equal(payload.data.orders.length, 4);
  assert.deepEqual(payload.data.summary, {
    totalOrders: 4,
    totalKgSold: 15,
    remainingKg: 25,
    revenue: 1600,
  });

  assert.deepEqual(
    payload.data.orders.map((order) => order._id),
    [
      refundOrder._id.toString(),
      pendingOrder._id.toString(),
      paidDispatched._id.toString(),
      paidConfirmed._id.toString(),
    ]
  );

  const firstOrder = payload.data.orders[0];
  assert.deepEqual(Object.keys(firstOrder).sort(), [
    "_id",
    "buyerName",
    "buyerPhone",
    "createdAt",
    "deliveryAddress",
    "deliveryDistrict",
    "paymentStatus",
    "quantityKg",
    "status",
    "totalAmount",
  ]);
  assert.equal(firstOrder.buyerName, "Refund Buyer");
  assert.equal(firstOrder.buyerPhone, "01744444444");
  assert.equal(firstOrder.deliveryDistrict, "Sylhet");
  assert.equal(firstOrder.deliveryAddress, "Road 7, Zindabazar");
  for (const order of payload.data.orders) {
    assert.ok(!("buyerEmail" in order));
    assert.ok(!("operatorEmail" in order));
    assert.ok(!("tranId" in order));
    assert.ok(!("valId" in order));
  }

  assert.equal(paymentAggregateCalls.length, 1);
  const paymentMatch = (
    paymentAggregateCalls[0][0] as { $match: Record<string, unknown> }
  ).$match;
  assert.equal(paymentMatch.status, "VALID");
  assert.equal(String(paymentMatch.batchId), batch._id.toString());
});

test("batch order details reject invalid IDs, missing batches and non-owners", async () => {
  const invalidId = await callGetBatchOrders("invalid-id");
  assert.equal((invalidId.nextError as { status?: number }).status, 400);

  const missing = await callGetBatchOrders(new Types.ObjectId().toString());
  assert.equal((missing.nextError as { status?: number }).status, 404);

  const foreignBatch = addBatch({
    operatorEmail: "someone-else@example.com",
  });
  const forbidden = await callGetBatchOrders(foreignBatch._id.toString());
  assert.equal((forbidden.nextError as { status?: number }).status, 403);
});

test("deleting a batch with confirmed orders is rejected with 409", async () => {
  const batch = addBatch({ status: "open" });
  const confirmed = addOrder(batch._id, {
    status: "confirmed",
    paymentStatus: "paid",
  });

  const result = await callDeleteBatch(batch._id.toString());

  const error = result.nextError as { status?: number; message?: string };
  assert.equal(error.status, 409);
  assert.equal(error.message, "Cannot delete a batch that has confirmed orders.");
  assert.ok(committedState.batches.has(batch._id.toString()));
  assert.ok(committedState.orders.has(confirmed._id.toString()));
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].ended, true);
});

test("open batch without confirmed orders can be deleted even when other order records exist", async () => {
  const batch = addBatch({ status: "open" });
  addOrder(batch._id, { status: "pending", paymentStatus: "unpaid" });
  addOrder(batch._id, { status: "failed", paymentStatus: "unpaid" });
  addOrder(batch._id, { status: "cancelled", paymentStatus: "refund_pending" });

  const result = await callDeleteBatch(batch._id.toString());

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);
  const payload = result.payload as {
    success: boolean;
    message: string;
    data: { _id: string };
  };
  assert.equal(payload.success, true);
  assert.equal(payload.message, "Batch deleted successfully.");
  assert.equal(String(payload.data._id), batch._id.toString());
  assert.equal(committedState.batches.has(batch._id.toString()), false);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].ended, true);
});

test("non-open batches cannot be deleted regardless of their orders", async () => {
  for (const status of ["dispatched", "delivered", "cancelled"]) {
    resetData();
    const batch = addBatch({ status });
    const result = await callDeleteBatch(batch._id.toString());
    const error = result.nextError as { status?: number; message?: string };
    assert.equal(error.status, 409);
    assert.equal(error.message, "Only open batches can be deleted.");
    assert.ok(committedState.batches.has(batch._id.toString()));
  }
});

test("delete validates IDs and missing batches, and preserves ownership checks", async () => {
  const invalidId = await callDeleteBatch("not-an-object-id");
  assert.equal((invalidId.nextError as { status?: number }).status, 400);

  const missing = await callDeleteBatch(new Types.ObjectId().toString());
  assert.equal((missing.nextError as { status?: number }).status, 404);

  const foreignBatch = addBatch({
    operatorEmail: "someone-else@example.com",
  });
  const forbidden = await callDeleteBatch(foreignBatch._id.toString());
  assert.equal((forbidden.nextError as { status?: number }).status, 403);
  assert.ok(committedState.batches.has(foreignBatch._id.toString()));
});
