import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import mongoose, { Types } from "mongoose";
import type { NextFunction, Request, Response } from "express";
import { env } from "../src/config/env.js";
import { BatchModel } from "../src/modules/batch/batch.model.js";
import { handlePaymentFail } from "../src/modules/payment/payment.controller.js";
import { PaymentModel } from "../src/modules/payment/payment.model.js";
import {
  PaymentServiceError,
  processPaymentFail,
} from "../src/modules/payment/payment.service.js";
import { OrderModel } from "../src/modules/order/order.model.js";

type FakeOrder = {
  _id: Types.ObjectId;
  batchId: Types.ObjectId;
  batchTitle: string;
  cropName: string;
  image: string;
  harvestDate: Date;
  operatorEmail: string;
  farmName: string;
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
};

type FakeBatch = {
  _id: Types.ObjectId;
  status: string;
  availableKg: number;
};

type FakePayment = {
  orderId: Types.ObjectId;
  batchId: Types.ObjectId;
  tranId: string;
  valId?: string;
  amount: number;
  currency: string;
  status: string;
  cardType?: string;
  buyerEmail: string;
  operatorEmail: string;
  cropName: string;
};

type FakeState = {
  orders: Map<string, FakeOrder>;
  batches: Map<string, FakeBatch>;
  payments: FakePayment[];
};

type FakeSession = {
  withTransaction: <T>(fn: () => Promise<T>) => Promise<T>;
  endSession: () => Promise<void>;
};

let committedState: FakeState = createEmptyState();
let transactionState: FakeState | null = null;
let activeSession: FakeSession | null = null;
let failPaymentSave = false;
let batchUpdateCalls = 0;
let transactionQueryRequests: URL[] = [];

const originalEnv = {
  SSLCOMMERZ_STORE_ID: process.env.SSLCOMMERZ_STORE_ID,
  SSLCOMMERZ_STORE_PASSWORD: process.env.SSLCOMMERZ_STORE_PASSWORD,
  SSLCOMMERZ_IS_SANDBOX: process.env.SSLCOMMERZ_IS_SANDBOX,
};

const originalFetch = globalThis.fetch;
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

function createEmptyState(): FakeState {
  return {
    orders: new Map(),
    batches: new Map(),
    payments: [],
  };
}

function cloneState(state: FakeState): FakeState {
  return {
    orders: new Map(
      Array.from(state.orders.entries()).map(([id, order]) => [
        id,
        { ...order },
      ])
    ),
    batches: new Map(
      Array.from(state.batches.entries()).map(([id, batch]) => [
        id,
        { ...batch },
      ])
    ),
    payments: state.payments.map((payment) => ({ ...payment })),
  };
}

function createFakeSession(): FakeSession {
  const session: FakeSession = {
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
    async endSession(): Promise<void> {},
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

function addOrderWithBatch(): { order: FakeOrder; batch: FakeBatch } {
  const batchId = new Types.ObjectId();
  const order: FakeOrder = {
    _id: new Types.ObjectId(),
    batchId,
    batchTitle: "Rajshahi Himsagar Mango",
    cropName: "Himsagar Mango",
    image: "https://example.com/mango.jpg",
    harvestDate: new Date("2030-06-10T00:00:00.000Z"),
    operatorEmail: "operator@example.com",
    farmName: "Barind Mango Growers",
    buyerName: "City Buyer",
    buyerEmail: "buyer@example.com",
    buyerPhone: "01700000000",
    deliveryAddress: "House 1, Road 2",
    deliveryDistrict: "Dhaka",
    quantityKg: 10,
    pricePerKg: 100,
    deliveryCharge: 50,
    totalAmount: 1050,
    status: "pending",
    paymentStatus: "unpaid",
    tranId: "KH-FAIL-TRAN-1",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  };
  const batch: FakeBatch = {
    _id: batchId,
    status: "open",
    availableKg: 100,
  };

  committedState.orders.set(String(order._id), order);
  committedState.batches.set(String(batch._id), batch);

  return { order, batch };
}

function createFakeOrderDocument(record: FakeOrder) {
  const doc = {
    ...record,
    save: async (options?: { session?: unknown }) => {
      const target = getActiveState(options?.session);
      const stored = target.orders.get(String(doc._id));

      if (!stored) {
        throw new Error("Order not found during save.");
      }

      stored.status = doc.status;
      stored.paymentStatus = doc.paymentStatus;

      return doc;
    },
  };

  return doc;
}

function installFakeMongoose(): void {
  const fakeOrderFindOne = (filter: Record<string, unknown> = {}) => {
    let querySession: unknown = null;
    const query = {
      session(session: unknown) {
        querySession = session;
        return query;
      },
      async exec() {
        const state = getActiveState(querySession);

        if (filter._id !== undefined) {
          const record = state.orders.get(String(filter._id));
          if (
            !record ||
            (filter.tranId !== undefined && record.tranId !== filter.tranId)
          ) {
            return null;
          }

          return createFakeOrderDocument(record);
        }

        if (filter.tranId !== undefined) {
          for (const record of state.orders.values()) {
            if (record.tranId === filter.tranId) {
              return createFakeOrderDocument(record);
            }
          }
        }

        return null;
      },
    };

    return query;
  };

  const fakePaymentFindOne = (filter: Record<string, unknown> = {}) => {
    let querySession: unknown = null;
    const query = {
      session(session: unknown) {
        querySession = session;
        return query;
      },
      async exec() {
        const state = getActiveState(querySession);
        const found = state.payments.find((payment) => {
          if (
            filter.orderId !== undefined &&
            String(payment.orderId) !== String(filter.orderId)
          ) {
            return false;
          }

          if (filter.tranId !== undefined && payment.tranId !== filter.tranId) {
            return false;
          }

          if (filter.status !== undefined && payment.status !== filter.status) {
            return false;
          }

          return true;
        });

        return found ? { ...found } : null;
      },
    };

    return query;
  };

  patchMethod(OrderModel, "findOne", fakeOrderFindOne as never);
  patchMethod(PaymentModel, "findOne", fakePaymentFindOne as never);
  patchMethod(
    BatchModel,
    "findOneAndUpdate",
    ((..._args: unknown[]) => {
      batchUpdateCalls += 1;
      return { exec: async () => null };
    }) as never
  );

  const originalPaymentSave = PaymentModel.prototype.save;
  patchMethod(
    PaymentModel.prototype,
    "save",
    (async function (
      this: Record<string, unknown>,
      options?: { session?: unknown }
    ) {
      if (failPaymentSave) {
        throw new Error("Simulated payment database write failure.");
      }

      const target = getActiveState(options?.session);
      target.payments.push({
        orderId: this.orderId as Types.ObjectId,
        batchId: this.batchId as Types.ObjectId,
        tranId: this.tranId as string,
        valId: this.valId as string | undefined,
        amount: this.amount as number,
        currency: this.currency as string,
        status: this.status as string,
        cardType: this.cardType as string | undefined,
        buyerEmail: this.buyerEmail as string,
        operatorEmail: this.operatorEmail as string,
        cropName: this.cropName as string,
      });

      return this;
    }) as typeof originalPaymentSave
  );

  patchMethod(
    mongoose.connection,
    "startSession",
    (async () => createFakeSession()) as typeof mongoose.connection.startSession
  );
}

function createFailRequest(body: unknown): Request {
  return { body } as unknown as Request;
}

function createResponse() {
  const calls: { redirectLocation?: string; nextError?: unknown } = {};

  const res = {
    redirect(location: string) {
      calls.redirectLocation = location;
      return this;
    },
  } as unknown as Response;

  const next = ((error?: unknown) => {
    calls.nextError = error;
  }) as NextFunction;

  return { res, next, calls };
}

function jsonResponse(payload: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => payload,
  } as Response;
}

function createTransactionQueryResponse(
  tranId: string,
  status: string
): Response {
  return jsonResponse({
    APIConnect: "DONE",
    no_of_trans_found: 1,
    element: [{ tran_id: tranId, status, amount: "1050.00", currency: "BDT" }],
  });
}

beforeEach(() => {
  process.env.SSLCOMMERZ_STORE_ID = "test-store-id";
  process.env.SSLCOMMERZ_STORE_PASSWORD = "test-store-password";
  process.env.SSLCOMMERZ_IS_SANDBOX = "true";

  committedState = createEmptyState();
  transactionState = null;
  activeSession = null;
  failPaymentSave = false;
  batchUpdateCalls = 0;
  transactionQueryRequests = [];

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    transactionQueryRequests.push(url);
    return createTransactionQueryResponse(
      url.searchParams.get("tran_id") ?? "",
      "FAILED"
    );
  }) as typeof fetch;

  installFakeMongoose();
});

afterEach(() => {
  while (restorers.length > 0) {
    const restore = restorers.pop();
    restore?.();
  }

  globalThis.fetch = originalFetch;
});

after(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

test("valid fail callback marks order failed/unpaid, creates FAILED payment, leaves stock unchanged and redirects safely", async () => {
  const { order, batch } = addOrderWithBatch();
  const { res, next, calls } = createResponse();

  await handlePaymentFail(
    createFailRequest({
      tran_id: order.tranId,
      // Callback-supplied values that must be ignored:
      amount: "1.00",
      currency: "USD",
      status: "VALID",
      card_type: "FakeCard",
      success_url: "https://evil.example/success",
      fail_url: "https://evil.example/fail",
    }),
    res,
    next
  );

  assert.equal(calls.nextError, undefined);

  assert.equal(transactionQueryRequests.length, 1);
  const queryUrl = transactionQueryRequests[0];
  assert.equal(queryUrl.origin, "https://sandbox.sslcommerz.com");
  assert.equal(
    queryUrl.pathname,
    "/validator/api/merchantTransIDvalidationAPI.php"
  );
  assert.equal(queryUrl.searchParams.get("tran_id"), order.tranId);
  assert.equal(queryUrl.searchParams.get("store_id"), "test-store-id");
  assert.equal(
    queryUrl.searchParams.get("store_passwd"),
    "test-store-password"
  );
  assert.equal(queryUrl.searchParams.get("format"), "json");

  const expectedUrl = new URL("/payment/fail", env.clientOrigins[0]);
  expectedUrl.searchParams.set("orderId", String(order._id));
  assert.equal(calls.redirectLocation, expectedUrl.toString());

  const storedOrder = committedState.orders.get(String(order._id));
  assert.equal(storedOrder?.status, "failed");
  assert.equal(storedOrder?.paymentStatus, "unpaid");

  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(batchUpdateCalls, 0);

  assert.equal(committedState.payments.length, 1);
  const payment = committedState.payments[0];
  assert.deepEqual(
    {
      orderId: String(payment.orderId),
      batchId: String(payment.batchId),
      tranId: payment.tranId,
      valId: payment.valId,
      amount: payment.amount,
      currency: payment.currency,
      status: payment.status,
      cardType: payment.cardType,
      buyerEmail: payment.buyerEmail,
      operatorEmail: payment.operatorEmail,
      cropName: payment.cropName,
    },
    {
      orderId: String(order._id),
      batchId: String(order.batchId),
      tranId: order.tranId,
      valId: undefined,
      amount: order.totalAmount,
      currency: "BDT",
      status: "FAILED",
      cardType: undefined,
      buyerEmail: order.buyerEmail,
      operatorEmail: order.operatorEmail,
      cropName: order.cropName,
    }
  );
});

test("unverified fail callback is rejected safely without changing order state", async () => {
  const scenarios: Array<{
    name: string;
    buildPayload: (tranId: string) => unknown;
    expectedStatus: number;
  }> = [
    {
      name: "provider status is pending",
      buildPayload: (tranId) => ({
        APIConnect: "DONE",
        no_of_trans_found: 1,
        element: [{ tran_id: tranId, status: "PENDING" }],
      }),
      expectedStatus: 400,
    },
    {
      name: "provider status is valid",
      buildPayload: (tranId) => ({
        APIConnect: "DONE",
        no_of_trans_found: 1,
        element: [{ tran_id: tranId, status: "VALID" }],
      }),
      expectedStatus: 400,
    },
    {
      name: "provider status is validated",
      buildPayload: (tranId) => ({
        APIConnect: "DONE",
        no_of_trans_found: 1,
        element: [{ tran_id: tranId, status: "VALIDATED" }],
      }),
      expectedStatus: 400,
    },
    {
      name: "provider transaction id does not match",
      buildPayload: () => ({
        APIConnect: "DONE",
        no_of_trans_found: 1,
        element: [{ tran_id: "KH-OTHER-TRAN", status: "FAILED" }],
      }),
      expectedStatus: 400,
    },
    {
      name: "provider returns no matching transactions",
      buildPayload: () => ({
        APIConnect: "DONE",
        no_of_trans_found: 0,
        element: [],
      }),
      expectedStatus: 400,
    },
    {
      name: "provider API authentication fails",
      buildPayload: () => ({
        APIConnect: "FAILED",
        no_of_trans_found: 0,
        element: [],
      }),
      expectedStatus: 502,
    },
  ];

  for (const scenario of scenarios) {
    const { order, batch } = addOrderWithBatch();
    globalThis.fetch = (async () =>
      jsonResponse(scenario.buildPayload(order.tranId))) as typeof fetch;

    const { res, next, calls } = createResponse();
    await handlePaymentFail(
      createFailRequest({ tran_id: order.tranId }),
      res,
      next
    );

    assert.equal(calls.redirectLocation, undefined);
    const error = calls.nextError as
      | { status?: number; message?: string }
      | undefined;
    assert.equal(error?.status, scenario.expectedStatus);
    assert.equal(error?.message?.includes("test-store-password"), false);

    const storedOrder = committedState.orders.get(String(order._id));
    assert.equal(storedOrder?.status, "pending");
    assert.equal(storedOrder?.paymentStatus, "unpaid");
    assert.equal(
      committedState.batches.get(String(batch._id))?.availableKg,
      100
    );
    assert.equal(committedState.payments.length, 0);
    assert.equal(batchUpdateCalls, 0);
  }
});

test("fail callback maps transaction query network failures to safe errors", async () => {
  const { order, batch } = addOrderWithBatch();
  globalThis.fetch = (async () => {
    throw new TypeError("secret network failure detail");
  }) as typeof fetch;

  const { res, next, calls } = createResponse();
  await handlePaymentFail(
    createFailRequest({ tran_id: order.tranId }),
    res,
    next
  );

  assert.equal(calls.redirectLocation, undefined);
  const error = calls.nextError as
    | { status?: number; message?: string }
    | undefined;
  assert.equal(error?.status, 502);
  assert.equal(error?.message, "Internal server error.");
  assert.equal(error?.message?.includes("secret network failure detail"), false);

  const storedOrder = committedState.orders.get(String(order._id));
  assert.equal(storedOrder?.status, "pending");
  assert.equal(storedOrder?.paymentStatus, "unpaid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(committedState.payments.length, 0);
  assert.equal(batchUpdateCalls, 0);
});

test("fail callback rejects missing or invalid tran_id safely", async () => {
  const { order, batch } = addOrderWithBatch();

  for (const body of [
    { amount: "1050.00", currency: "BDT" },
    { tran_id: "" },
    { tran_id: "   " },
    { tran_id: 12345 },
    { tran_id: ["KH-FAIL-TRAN-1"] },
  ]) {
    const { res, next, calls } = createResponse();
    await handlePaymentFail(createFailRequest(body), res, next);

    assert.equal(calls.redirectLocation, undefined);
    assert.equal((calls.nextError as { status?: number } | undefined)?.status, 400);
  }

  await assert.rejects(
    processPaymentFail({ tranId: "   " }),
    (error: unknown) =>
      error instanceof PaymentServiceError &&
      error.code === "PAYMENT_INVALID_INPUT"
  );

  assert.equal(committedState.orders.get(String(order._id))?.status, "pending");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "unpaid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(committedState.payments.length, 0);
  assert.equal(batchUpdateCalls, 0);
});

test("fail callback returns a safe not-found response when the order does not exist", async () => {
  const { res, next, calls } = createResponse();

  await handlePaymentFail(
    createFailRequest({ tran_id: "KH-DOES-NOT-EXIST" }),
    res,
    next
  );

  assert.equal(calls.redirectLocation, undefined);
  assert.equal((calls.nextError as { status?: number } | undefined)?.status, 404);
  assert.equal(committedState.payments.length, 0);
  assert.equal(batchUpdateCalls, 0);
});

test("duplicate fail callbacks are idempotent and do not create duplicate FAILED payment records", async () => {
  const { order, batch } = addOrderWithBatch();

  const first = await processPaymentFail({ tranId: order.tranId });

  assert.equal(first.alreadyProcessed, false);
  assert.equal(committedState.orders.get(String(order._id))?.status, "failed");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "unpaid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(committedState.payments.length, 1);
  assert.equal(committedState.payments[0].status, "FAILED");

  const second = await processPaymentFail({ tranId: order.tranId });

  assert.equal(second.alreadyProcessed, true);
  assert.equal(committedState.orders.get(String(order._id))?.status, "failed");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "unpaid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(committedState.payments.length, 1);
  assert.equal(batchUpdateCalls, 0);
});

test("already paid/confirmed order remains unchanged and its VALID payment is not overwritten", async () => {
  const { order, batch } = addOrderWithBatch();
  committedState.orders.set(String(order._id), {
    ...order,
    status: "confirmed",
    paymentStatus: "paid",
  });
  committedState.payments.push({
    orderId: order._id,
    batchId: order.batchId,
    tranId: order.tranId,
    valId: "VAL-EXISTING",
    amount: order.totalAmount,
    currency: "BDT",
    status: "VALID",
    cardType: "bKash",
    buyerEmail: order.buyerEmail,
    operatorEmail: order.operatorEmail,
    cropName: order.cropName,
  });

  const result = await processPaymentFail({ tranId: order.tranId });

  assert.equal(result.alreadyProcessed, true);
  assert.equal(committedState.orders.get(String(order._id))?.status, "confirmed");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "paid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(batchUpdateCalls, 0);
  assert.equal(committedState.payments.length, 1);
  assert.equal(committedState.payments[0].status, "VALID");
  assert.equal(committedState.payments[0].valId, "VAL-EXISTING");
  assert.equal(committedState.payments[0].cardType, "bKash");
});

test("existing VALID payment is not overwritten and no FAILED payment is created", async () => {
  const { order, batch } = addOrderWithBatch();
  committedState.payments.push({
    orderId: order._id,
    batchId: order.batchId,
    tranId: order.tranId,
    valId: "VAL-EXISTING",
    amount: order.totalAmount,
    currency: "BDT",
    status: "VALID",
    buyerEmail: order.buyerEmail,
    operatorEmail: order.operatorEmail,
    cropName: order.cropName,
  });

  const result = await processPaymentFail({ tranId: order.tranId });

  assert.equal(result.alreadyProcessed, true);
  assert.equal(committedState.orders.get(String(order._id))?.status, "pending");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "unpaid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(batchUpdateCalls, 0);
  assert.equal(committedState.payments.length, 1);
  assert.equal(committedState.payments[0].status, "VALID");
  assert.equal(committedState.payments[0].valId, "VAL-EXISTING");
});

test("fail callback transaction rolls back the order update when payment creation fails", async () => {
  const { order, batch } = addOrderWithBatch();
  failPaymentSave = true;

  await assert.rejects(
    processPaymentFail({ tranId: order.tranId }),
    (error: unknown) =>
      error instanceof PaymentServiceError &&
      error.code === "PAYMENT_DATABASE_ERROR" &&
      !error.message.includes("Simulated payment database write failure")
  );

  assert.equal(committedState.orders.get(String(order._id))?.status, "pending");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "unpaid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(committedState.payments.length, 0);
  assert.equal(batchUpdateCalls, 0);
});

test("fail callback rejects malformed transaction query responses without changing state", async () => {
  const scenarios: Array<{
    name: string;
    response: () => Promise<Response>;
    expectedStatus: number;
  }> = [
    {
      name: "HTTP error response",
      response: async () => jsonResponse({ error: "down" }, false, 503),
      expectedStatus: 502,
    },
    {
      name: "invalid JSON response",
      response: async () =>
        ({
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError("bad json secret");
          },
        }) as unknown as Response,
      expectedStatus: 502,
    },
    {
      name: "non-object JSON response",
      response: async () => jsonResponse("invalid"),
      expectedStatus: 502,
    },
    {
      name: "missing APIConnect confirmation",
      response: async () =>
        jsonResponse({ element: [{ tran_id: "KH-FAIL-TRAN-1", status: "FAILED" }] }),
      expectedStatus: 502,
    },
    {
      name: "malformed element collection",
      response: async () =>
        jsonResponse({
          APIConnect: "DONE",
          no_of_trans_found: 1,
          element: { tran_id: "KH-FAIL-TRAN-1", status: "FAILED" },
        }),
      expectedStatus: 400,
    },
    {
      name: "unsupported transaction status",
      response: async () =>
        jsonResponse({
          APIConnect: "DONE",
          no_of_trans_found: 1,
          element: [{ tran_id: "KH-FAIL-TRAN-1", status: "UNATTEMPTED" }],
        }),
      expectedStatus: 400,
    },
    {
      name: "transaction query amount does not match the order",
      response: async () =>
        jsonResponse({
          APIConnect: "DONE",
          no_of_trans_found: 1,
          element: [
            {
              tran_id: "KH-FAIL-TRAN-1",
              status: "FAILED",
              amount: "1.00",
              currency: "BDT",
            },
          ],
        }),
      expectedStatus: 400,
    },
    {
      name: "transaction query currency does not match BDT",
      response: async () =>
        jsonResponse({
          APIConnect: "DONE",
          no_of_trans_found: 1,
          element: [
            {
              tran_id: "KH-FAIL-TRAN-1",
              status: "FAILED",
              amount: "1050.00",
              currency: "USD",
            },
          ],
        }),
      expectedStatus: 400,
    },
  ];

  for (const scenario of scenarios) {
    committedState = createEmptyState();
    const { order, batch } = addOrderWithBatch();
    globalThis.fetch = (async () => scenario.response()) as typeof fetch;

    const { res, next, calls } = createResponse();
    await handlePaymentFail(
      createFailRequest({ tran_id: order.tranId }),
      res,
      next
    );

    assert.equal(calls.redirectLocation, undefined, scenario.name);
    assert.equal(
      (calls.nextError as { status?: number } | undefined)?.status,
      scenario.expectedStatus,
      scenario.name
    );
    assert.equal(
      committedState.orders.get(String(order._id))?.status,
      "pending",
      scenario.name
    );
    assert.equal(
      committedState.orders.get(String(order._id))?.paymentStatus,
      "unpaid",
      scenario.name
    );
    assert.equal(
      committedState.batches.get(String(batch._id))?.availableKg,
      100,
      scenario.name
    );
    assert.equal(committedState.payments.length, 0, scenario.name);
    assert.equal(batchUpdateCalls, 0, scenario.name);
  }
});

test("fail callback cannot downgrade when transaction query also reports a successful attempt", async () => {
  const { order, batch } = addOrderWithBatch();
  globalThis.fetch = (async () =>
    jsonResponse({
      APIConnect: "DONE",
      no_of_trans_found: 2,
      element: [
        { tran_id: order.tranId, status: "FAILED" },
        { tran_id: order.tranId, status: "VALIDATED" },
      ],
    })) as typeof fetch;

  const { res, next, calls } = createResponse();
  await handlePaymentFail(
    createFailRequest({ tran_id: order.tranId }),
    res,
    next
  );

  assert.equal(calls.redirectLocation, undefined);
  assert.equal((calls.nextError as { status?: number } | undefined)?.status, 400);
  assert.equal(committedState.orders.get(String(order._id))?.status, "pending");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "unpaid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(committedState.payments.length, 0);
  assert.equal(batchUpdateCalls, 0);
});
