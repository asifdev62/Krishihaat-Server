import assert from "node:assert/strict";
import { beforeEach, afterEach, after, test } from "node:test";
import mongoose, { Types } from "mongoose";
import type { NextFunction, Request, Response } from "express";
import { env } from "../src/config/env.js";
import { BatchModel } from "../src/modules/batch/batch.model.js";
import { handlePaymentSuccess } from "../src/modules/payment/payment.controller.js";
import { PaymentModel } from "../src/modules/payment/payment.model.js";
import {
  PaymentServiceError,
  processPaymentCancel,
  processPaymentFail,
  processPaymentSuccess,
} from "../src/modules/payment/payment.service.js";
import {
  SSLCommerzError,
  validateSSLCommerzPayment,
} from "../src/modules/payment/sslcommerz.js";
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

let committedState: FakeState = createEmptyState();
let transactionState: FakeState | null = null;
let activeSession: FakeSession | null = null;
let failPaymentSave = false;
let batchUpdateCalls: Array<{
  filter: Record<string, unknown>;
  update: Record<string, unknown>;
  options: Record<string, unknown>;
}> = [];

type FakeSession = {
  ended: boolean;
  withTransaction: <T>(fn: () => Promise<T>) => Promise<T>;
  endSession: () => Promise<void>;
};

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

function createFakeOrder(overrides: Partial<FakeOrder> = {}): FakeOrder {
  const batchId = new Types.ObjectId();

  return {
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
    tranId: "KH-TEST-TRAN-1",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

function createFakeBatch(
  order: FakeOrder,
  overrides: Partial<FakeBatch> = {}
): FakeBatch {
  return {
    _id: order.batchId,
    status: "open",
    availableKg: 100,
    ...overrides,
  };
}

function addOrderWithBatch(
  orderOverrides: Partial<FakeOrder> = {},
  batchOverrides: Partial<FakeBatch> | ((order: FakeOrder) => Partial<FakeBatch>) = {}
): { order: FakeOrder; batch: FakeBatch } {
  const order = createFakeOrder(orderOverrides);
  const resolvedBatchOverrides =
    typeof batchOverrides === "function"
      ? batchOverrides(order)
      : batchOverrides;
  const batch = createFakeBatch(order, resolvedBatchOverrides);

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

  const fakeBatchFindOneAndUpdate = (
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: Record<string, unknown> = {}
  ) => {
    batchUpdateCalls.push({ filter, update, options });

    return {
      async exec() {
        const state = getActiveState(options.session);
        const batch = state.batches.get(String(filter._id));

        if (!batch) {
          return null;
        }

        if (typeof filter.status === "string" && batch.status !== filter.status) {
          return null;
        }

        const availableFilter = filter.availableKg as
          | { $gte?: number }
          | undefined;
        if (
          availableFilter?.$gte !== undefined &&
          batch.availableKg < availableFilter.$gte
        ) {
          return null;
        }

        const inc = update.$inc as { availableKg?: number } | undefined;
        if (inc && typeof inc.availableKg === "number") {
          batch.availableKg += inc.availableKg;
        }

        return { ...batch };
      },
    };
  };

  patchMethod(OrderModel, "findOne", fakeOrderFindOne as never);
  patchMethod(PaymentModel, "findOne", fakePaymentFindOne as never);
  patchMethod(
    BatchModel,
    "findOneAndUpdate",
    fakeBatchFindOneAndUpdate as never
  );

  const originalPaymentSave = PaymentModel.prototype.save;
  patchMethod(
    PaymentModel.prototype,
    "save",
    (async function (this: Record<string, unknown>, options?: { session?: unknown }) {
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

function jsonResponse(payload: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => payload,
  } as Response;
}

function createValidGatewayPayload(
  order: Pick<FakeOrder, "tranId" | "totalAmount">,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    status: "VALID",
    tran_id: order.tranId,
    val_id: "VAL-TEST-123",
    amount: order.totalAmount.toFixed(2),
    currency: "BDT",
    card_type: "bKash",
    ...overrides,
  };
}

beforeEach(() => {
  process.env.SSLCOMMERZ_STORE_ID = "test-store-id";
  process.env.SSLCOMMERZ_STORE_PASSWORD = "test-store-password";
  process.env.SSLCOMMERZ_IS_SANDBOX = "true";

  committedState = createEmptyState();
  transactionState = null;
  activeSession = null;
  failPaymentSave = false;
  batchUpdateCalls = [];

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

// --- SSLCommerz validation unit tests ---

test("validateSSLCommerzPayment returns a validated payment and uses URLSearchParams", async () => {
  let requestedUrl: URL | undefined;
  let requestedMethod: string | undefined;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requestedUrl = new URL(String(input));
    requestedMethod = init?.method;

    return jsonResponse({
      status: "VALID",
      tran_id: "KH-TEST-TRAN-1",
      val_id: "VAL-TEST-123",
      amount: "1050.00",
      currency: "BDT",
      card_type: "bKash",
    });
  }) as typeof fetch;

  const result = await validateSSLCommerzPayment("VAL-TEST-123");

  assert.deepEqual(result, {
    status: "VALID",
    tran_id: "KH-TEST-TRAN-1",
    val_id: "VAL-TEST-123",
    amount: 1050,
    currency: "BDT",
    card_type: "bKash",
  });

  assert.equal(requestedUrl?.origin, "https://sandbox.sslcommerz.com");
  assert.equal(
    requestedUrl?.pathname,
    "/validator/api/validationserverAPI.php"
  );
  assert.equal(requestedUrl?.searchParams.get("val_id"), "VAL-TEST-123");
  assert.equal(requestedUrl?.searchParams.get("store_id"), "test-store-id");
  assert.equal(
    requestedUrl?.searchParams.get("store_passwd"),
    "test-store-password"
  );
  assert.equal(requestedUrl?.searchParams.get("format"), "json");
  assert.equal(requestedMethod, "GET");
});

test("validateSSLCommerzPayment accepts VALIDATED and normalizes it to VALID", async () => {
  globalThis.fetch = (async () =>
    jsonResponse({
      status: "VALIDATED",
      tran_id: "KH-TEST-TRAN-1",
      val_id: "VAL-TEST-123",
      amount: "1050.00",
      currency: "BDT",
      card_type: "bKash",
    })) as typeof fetch;

  const result = await validateSSLCommerzPayment("VAL-TEST-123");

  assert.deepEqual(result, {
    status: "VALID",
    tran_id: "KH-TEST-TRAN-1",
    val_id: "VAL-TEST-123",
    amount: 1050,
    currency: "BDT",
    card_type: "bKash",
  });
});

test("validateSSLCommerzPayment uses the production endpoint when sandbox is disabled", async () => {
  process.env.SSLCOMMERZ_IS_SANDBOX = "false";
  let requestedOrigin: string | undefined;

  globalThis.fetch = (async (input: string | URL | Request) => {
    requestedOrigin = new URL(String(input)).origin;

    return jsonResponse({
      status: "VALID",
      tran_id: "KH-TEST-TRAN-1",
      val_id: "VAL-PROD-1",
      amount: "1050.00",
      currency: "BDT",
    });
  }) as typeof fetch;

  await validateSSLCommerzPayment("VAL-PROD-1");

  assert.equal(requestedOrigin, "https://securepay.sslcommerz.com");
});

test("validateSSLCommerzPayment rejects an invalid gateway status", async () => {
  globalThis.fetch = (async () =>
    jsonResponse({
      status: "FAILED",
      tran_id: "KH-TEST-TRAN-1",
      val_id: "VAL-TEST-123",
      amount: "1050.00",
      currency: "BDT",
    })) as typeof fetch;

  await assert.rejects(
    validateSSLCommerzPayment("VAL-TEST-123"),
    (error: unknown) =>
      error instanceof SSLCommerzError &&
      error.code === "SSLCOMMERZ_VALIDATION_FAILED"
  );
});

test("validateSSLCommerzPayment rejects unexpected validation statuses", async () => {
  for (const status of ["INVALID_TRANSACTION", "CANCELLED", "VALIDATED "]) {
    globalThis.fetch = (async () =>
      jsonResponse({
        status,
        tran_id: "KH-TEST-TRAN-1",
        val_id: "VAL-TEST-123",
        amount: "1050.00",
        currency: "BDT",
      })) as typeof fetch;

    await assert.rejects(
      validateSSLCommerzPayment("VAL-TEST-123"),
      (error: unknown) =>
        error instanceof SSLCommerzError &&
        error.code === "SSLCOMMERZ_VALIDATION_FAILED"
    );
  }
});

test("validateSSLCommerzPayment rejects non-BDT currency", async () => {
  globalThis.fetch = (async () =>
    jsonResponse({
      status: "VALID",
      tran_id: "KH-TEST-TRAN-1",
      val_id: "VAL-TEST-123",
      amount: "1050.00",
      currency: "USD",
    })) as typeof fetch;

  await assert.rejects(
    validateSSLCommerzPayment("VAL-TEST-123"),
    (error: unknown) =>
      error instanceof SSLCommerzError &&
      error.code === "SSLCOMMERZ_VALIDATION_FAILED"
  );
});

test("validateSSLCommerzPayment rejects a missing val_id", async () => {
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    return jsonResponse({});
  }) as typeof fetch;

  await assert.rejects(
    validateSSLCommerzPayment("   "),
    (error: unknown) =>
      error instanceof SSLCommerzError &&
      error.code === "SSLCOMMERZ_VALIDATION_ERROR"
  );

  assert.equal(fetchCalled, false);
});

test("validateSSLCommerzPayment maps network and response failures safely", async () => {
  globalThis.fetch = (async () => {
    throw new TypeError("network down");
  }) as typeof fetch;

  await assert.rejects(
    validateSSLCommerzPayment("VAL-TEST-123"),
    (error: unknown) =>
      error instanceof SSLCommerzError &&
      error.code === "SSLCOMMERZ_NETWORK_ERROR" &&
      !error.message.includes("network down")
  );

  globalThis.fetch = (async () =>
    jsonResponse({ error: "bad" }, false, 500)) as typeof fetch;

  await assert.rejects(
    validateSSLCommerzPayment("VAL-TEST-123"),
    (error: unknown) =>
      error instanceof SSLCommerzError &&
      error.code === "SSLCOMMERZ_RESPONSE_ERROR"
  );
});

test("validateSSLCommerzPayment reports configuration errors without leaking secrets", async () => {
  delete process.env.SSLCOMMERZ_STORE_ID;

  await assert.rejects(
    validateSSLCommerzPayment("VAL-TEST-123"),
    (error: unknown) =>
      error instanceof SSLCommerzError &&
      error.code === "SSLCOMMERZ_CONFIG_ERROR" &&
      !error.message.includes("test-store-password")
  );
});

// --- Payment success service tests ---

test("processPaymentSuccess confirms order, deducts stock atomically and saves a VALID payment", async () => {
  const { order, batch } = addOrderWithBatch();
  globalThis.fetch = (async () =>
    jsonResponse(createValidGatewayPayload(order))) as typeof fetch;

  const result = await processPaymentSuccess({
    valId: "VAL-TEST-123",
    tranId: order.tranId,
  });

  assert.equal(result.alreadyProcessed, false);
  assert.equal(result.stockReduced, true);
  assert.equal(result.refundPending, false);

  const storedOrder = committedState.orders.get(String(order._id));
  assert.equal(storedOrder?.status, "confirmed");
  assert.equal(storedOrder?.paymentStatus, "paid");

  const storedBatch = committedState.batches.get(String(batch._id));
  assert.equal(storedBatch?.availableKg, 90);

  assert.equal(batchUpdateCalls.length, 1);
  assert.deepEqual(batchUpdateCalls[0].filter, {
    _id: order.batchId,
    status: "open",
    availableKg: { $gte: 10 },
  });
  assert.deepEqual(batchUpdateCalls[0].update, {
    $inc: { availableKg: -10 },
  });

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
      valId: "VAL-TEST-123",
      amount: 1050,
      currency: "BDT",
      status: "VALID",
      cardType: "bKash",
      buyerEmail: order.buyerEmail,
      operatorEmail: order.operatorEmail,
      cropName: order.cropName,
    }
  );
});

test("processPaymentSuccess accepts a first success callback with VALIDATED", async () => {
  const { order, batch } = addOrderWithBatch();
  globalThis.fetch = (async () =>
    jsonResponse(
      createValidGatewayPayload(order, { status: "VALIDATED" })
    )) as typeof fetch;

  const result = await processPaymentSuccess({
    valId: "VAL-TEST-123",
    tranId: order.tranId,
  });

  assert.equal(result.alreadyProcessed, false);
  assert.equal(result.stockReduced, true);
  assert.equal(result.refundPending, false);
  assert.equal(committedState.orders.get(String(order._id))?.status, "confirmed");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "paid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 90);
  assert.equal(committedState.payments.length, 1);
  assert.equal(committedState.payments[0].status, "VALID");
  assert.equal(committedState.payments[0].valId, "VAL-TEST-123");
});

test("processPaymentSuccess rejects an invalid payment status without changing order or stock", async () => {
  const { order, batch } = addOrderWithBatch();
  globalThis.fetch = (async () =>
    jsonResponse(
      createValidGatewayPayload(order, { status: "FAILED" })
    )) as typeof fetch;

  await assert.rejects(
    processPaymentSuccess({ valId: "VAL-TEST-123", tranId: order.tranId }),
    (error: unknown) =>
      error instanceof PaymentServiceError &&
      error.code === "PAYMENT_VALIDATION_FAILED"
  );

  assert.equal(committedState.orders.get(String(order._id))?.status, "pending");
  assert.equal(
    committedState.orders.get(String(order._id))?.paymentStatus,
    "unpaid"
  );
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(committedState.payments.length, 0);
});

test("processPaymentSuccess rejects a mismatched transaction ID", async () => {
  const { order, batch } = addOrderWithBatch();
  globalThis.fetch = (async () =>
    jsonResponse(
      createValidGatewayPayload(order, { tran_id: "KH-OTHER-TRAN" })
    )) as typeof fetch;

  await assert.rejects(
    processPaymentSuccess({ valId: "VAL-TEST-123", tranId: order.tranId }),
    (error: unknown) =>
      error instanceof PaymentServiceError &&
      error.code === "PAYMENT_VALIDATION_FAILED"
  );

  assert.equal(committedState.orders.get(String(order._id))?.status, "pending");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "unpaid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(committedState.payments.length, 0);
});

test("processPaymentSuccess rejects mismatched amount or currency", async () => {
  const amountCase = addOrderWithBatch();
  globalThis.fetch = (async () =>
    jsonResponse(
      createValidGatewayPayload(amountCase.order, { amount: "999.00" })
    )) as typeof fetch;

  await assert.rejects(
    processPaymentSuccess({
      valId: "VAL-TEST-123",
      tranId: amountCase.order.tranId,
    }),
    (error: unknown) =>
      error instanceof PaymentServiceError &&
      error.code === "PAYMENT_VALIDATION_FAILED"
  );

  assert.equal(
    committedState.orders.get(String(amountCase.order._id))?.paymentStatus,
    "unpaid"
  );
  assert.equal(
    committedState.batches.get(String(amountCase.batch._id))?.availableKg,
    100
  );
  assert.equal(committedState.payments.length, 0);

  committedState = createEmptyState();
  const currencyCase = addOrderWithBatch({
    _id: new Types.ObjectId(),
    tranId: "KH-TEST-TRAN-2",
  });
  globalThis.fetch = (async () =>
    jsonResponse(
      createValidGatewayPayload(currencyCase.order, { currency: "USD" })
    )) as typeof fetch;

  await assert.rejects(
    processPaymentSuccess({
      valId: "VAL-TEST-123",
      tranId: currencyCase.order.tranId,
    }),
    (error: unknown) =>
      error instanceof PaymentServiceError &&
      error.code === "PAYMENT_VALIDATION_FAILED"
  );

  assert.equal(
    committedState.orders.get(String(currencyCase.order._id))?.paymentStatus,
    "unpaid"
  );
  assert.equal(
    committedState.batches.get(String(currencyCase.batch._id))?.availableKg,
    100
  );
  assert.equal(committedState.payments.length, 0);
});

test("processPaymentSuccess rejects missing val_id without calling SSLCommerz", async () => {
  const { order, batch } = addOrderWithBatch();
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    return jsonResponse(createValidGatewayPayload(order));
  }) as typeof fetch;

  await assert.rejects(
    processPaymentSuccess({ valId: "   ", tranId: order.tranId }),
    (error: unknown) =>
      error instanceof PaymentServiceError &&
      error.code === "PAYMENT_INVALID_INPUT"
  );

  assert.equal(fetchCalled, false);
  assert.equal(committedState.orders.get(String(order._id))?.status, "pending");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(committedState.payments.length, 0);
});

test("processPaymentSuccess handles SSLCommerz network and response failures safely", async () => {
  const { order, batch } = addOrderWithBatch();
  globalThis.fetch = (async () => {
    throw new TypeError("socket hang up");
  }) as typeof fetch;

  await assert.rejects(
    processPaymentSuccess({ valId: "VAL-TEST-123", tranId: order.tranId }),
    (error: unknown) =>
      error instanceof PaymentServiceError &&
      error.code === "PAYMENT_GATEWAY_ERROR" &&
      !error.message.includes("socket hang up")
  );

  globalThis.fetch = (async () =>
    jsonResponse({ message: "gateway error" }, false, 502)) as typeof fetch;

  await assert.rejects(
    processPaymentSuccess({ valId: "VAL-TEST-123", tranId: order.tranId }),
    (error: unknown) =>
      error instanceof PaymentServiceError &&
      error.code === "PAYMENT_GATEWAY_ERROR"
  );

  assert.equal(committedState.orders.get(String(order._id))?.status, "pending");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(committedState.payments.length, 0);
});

test("processPaymentSuccess marks order cancelled/refund_pending and keeps VALID payment when stock is insufficient", async () => {
  const { order, batch } = addOrderWithBatch({}, { availableKg: 2 });
  globalThis.fetch = (async () =>
    jsonResponse(createValidGatewayPayload(order))) as typeof fetch;

  const result = await processPaymentSuccess({
    valId: "VAL-TEST-123",
    tranId: order.tranId,
  });

  assert.equal(result.stockReduced, false);
  assert.equal(result.refundPending, true);
  assert.equal(result.alreadyProcessed, false);

  const storedOrder = committedState.orders.get(String(order._id));
  assert.equal(storedOrder?.status, "cancelled");
  assert.equal(storedOrder?.paymentStatus, "refund_pending");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 2);
  assert.equal(committedState.payments.length, 1);
  assert.equal(committedState.payments[0].status, "VALID");
  assert.equal(committedState.payments[0].valId, "VAL-TEST-123");
});

test("duplicate success callbacks do not deduct stock twice or create duplicate payments", async () => {
  const { order, batch } = addOrderWithBatch();
  globalThis.fetch = (async () =>
    jsonResponse(createValidGatewayPayload(order))) as typeof fetch;

  await processPaymentSuccess({ valId: "VAL-TEST-123", tranId: order.tranId });

  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 90);
  assert.equal(committedState.payments.length, 1);

  const duplicate = await processPaymentSuccess({
    valId: "VAL-TEST-123",
    tranId: order.tranId,
  });

  assert.equal(duplicate.alreadyProcessed, true);
  assert.equal(duplicate.stockReduced, false);
  assert.equal(duplicate.refundPending, false);
  assert.equal(committedState.orders.get(String(order._id))?.status, "confirmed");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "paid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 90);
  assert.equal(committedState.payments.length, 1);
});

test("duplicate success callbacks with VALIDATED remain idempotent", async () => {
  const { order, batch } = addOrderWithBatch();
  let validationCalls = 0;

  globalThis.fetch = (async () => {
    validationCalls += 1;
    return jsonResponse(
      createValidGatewayPayload(order, {
        status: validationCalls === 1 ? "VALID" : "VALIDATED",
      })
    );
  }) as typeof fetch;

  const first = await processPaymentSuccess({
    valId: "VAL-TEST-123",
    tranId: order.tranId,
  });

  assert.equal(first.alreadyProcessed, false);
  assert.equal(first.stockReduced, true);
  assert.equal(first.refundPending, false);
  assert.equal(validationCalls, 1);
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 90);

  const duplicate = await processPaymentSuccess({
    valId: "VAL-TEST-123",
    tranId: order.tranId,
  });

  assert.equal(duplicate.alreadyProcessed, true);
  assert.equal(duplicate.stockReduced, false);
  assert.equal(duplicate.refundPending, false);
  assert.equal(validationCalls, 2);
  assert.equal(committedState.orders.get(String(order._id))?.status, "confirmed");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "paid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 90);
  assert.equal(committedState.payments.length, 1);
});

test("duplicate callbacks after refund_pending do not create duplicate payments", async () => {
  const { order, batch } = addOrderWithBatch({}, { availableKg: 2 });
  globalThis.fetch = (async () =>
    jsonResponse(createValidGatewayPayload(order))) as typeof fetch;

  const first = await processPaymentSuccess({
    valId: "VAL-TEST-123",
    tranId: order.tranId,
  });
  assert.equal(first.refundPending, true);

  const second = await processPaymentSuccess({
    valId: "VAL-TEST-123",
    tranId: order.tranId,
  });

  assert.equal(second.alreadyProcessed, true);
  assert.equal(second.refundPending, true);
  assert.equal(second.stockReduced, false);
  assert.equal(committedState.orders.get(String(order._id))?.status, "cancelled");
  assert.equal(
    committedState.orders.get(String(order._id))?.paymentStatus,
    "refund_pending"
  );
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 2);
  assert.equal(committedState.payments.length, 1);
});

test("success callback after an earlier fail callback completes the order and stays idempotent", async () => {
  const { order, batch } = addOrderWithBatch();

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/validator/api/merchantTransIDvalidationAPI.php") {
      return jsonResponse({
        APIConnect: "DONE",
        no_of_trans_found: 1,
        element: [{ tran_id: order.tranId, status: "FAILED" }],
      });
    }

    return jsonResponse(createValidGatewayPayload(order));
  }) as typeof fetch;

  const failed = await processPaymentFail({ tranId: order.tranId });
  assert.equal(failed.alreadyProcessed, false);
  assert.equal(committedState.orders.get(String(order._id))?.status, "failed");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "unpaid");
  assert.equal(committedState.payments.length, 1);
  assert.equal(committedState.payments[0].status, "FAILED");

  const recovered = await processPaymentSuccess({
    valId: "VAL-TEST-123",
    tranId: order.tranId,
  });

  assert.equal(recovered.alreadyProcessed, false);
  assert.equal(recovered.stockReduced, true);
  assert.equal(recovered.refundPending, false);
  assert.equal(committedState.orders.get(String(order._id))?.status, "confirmed");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "paid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 90);
  assert.equal(committedState.payments.length, 2);
  assert.deepEqual(
    committedState.payments.map((payment) => payment.status).sort(),
    ["FAILED", "VALID"]
  );
  assert.equal(
    committedState.payments.find((payment) => payment.status === "VALID")?.valId,
    "VAL-TEST-123"
  );

  const duplicate = await processPaymentSuccess({
    valId: "VAL-TEST-123",
    tranId: order.tranId,
  });

  assert.equal(duplicate.alreadyProcessed, true);
  assert.equal(duplicate.stockReduced, false);
  assert.equal(committedState.orders.get(String(order._id))?.status, "confirmed");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "paid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 90);
  assert.equal(committedState.payments.length, 2);
});

test("success callback after an earlier cancel callback completes the order", async () => {
  const { order, batch } = addOrderWithBatch();

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/validator/api/merchantTransIDvalidationAPI.php") {
      return jsonResponse({
        APIConnect: "DONE",
        no_of_trans_found: 1,
        element: [{ tran_id: order.tranId, status: "FAILED" }],
      });
    }

    return jsonResponse(createValidGatewayPayload(order));
  }) as typeof fetch;

  const cancelled = await processPaymentCancel({ tranId: order.tranId });
  assert.equal(cancelled.alreadyProcessed, false);
  assert.equal(committedState.orders.get(String(order._id))?.status, "failed");
  assert.equal(committedState.payments.length, 1);
  assert.equal(committedState.payments[0].status, "CANCELLED");

  const recovered = await processPaymentSuccess({
    valId: "VAL-TEST-123",
    tranId: order.tranId,
  });

  assert.equal(recovered.alreadyProcessed, false);
  assert.equal(recovered.stockReduced, true);
  assert.equal(recovered.refundPending, false);
  assert.equal(committedState.orders.get(String(order._id))?.status, "confirmed");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "paid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 90);
  assert.equal(committedState.payments.length, 2);
  assert.deepEqual(
    committedState.payments.map((payment) => payment.status).sort(),
    ["CANCELLED", "VALID"]
  );
});

test("VALIDATED success callback after earlier fail or cancel callback completes the order", async () => {
  for (const terminal of ["failed", "cancelled"] as const) {
    committedState = createEmptyState();
    transactionState = null;
    activeSession = null;
    batchUpdateCalls = [];

    const { order, batch } = addOrderWithBatch();

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname === "/validator/api/merchantTransIDvalidationAPI.php") {
        return jsonResponse({
          APIConnect: "DONE",
          no_of_trans_found: 1,
          element: [{ tran_id: order.tranId, status: "FAILED" }],
        });
      }

      return jsonResponse(
        createValidGatewayPayload(order, { status: "VALIDATED" })
      );
    }) as typeof fetch;

    const terminalResult =
      terminal === "failed"
        ? await processPaymentFail({ tranId: order.tranId })
        : await processPaymentCancel({ tranId: order.tranId });
    assert.equal(terminalResult.alreadyProcessed, false);

    const recovered = await processPaymentSuccess({
      valId: "VAL-TEST-123",
      tranId: order.tranId,
    });

    assert.equal(recovered.alreadyProcessed, false);
    assert.equal(recovered.stockReduced, true);
    assert.equal(recovered.refundPending, false);
    assert.equal(committedState.orders.get(String(order._id))?.status, "confirmed");
    assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "paid");
    assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 90);
    assert.equal(committedState.payments.length, 2);
    assert.equal(
      committedState.payments.find((payment) => payment.status === "VALID")
        ?.valId,
      "VAL-TEST-123"
    );
  }
});

test("fail and cancel callbacks after a successful payment cannot downgrade it", async () => {
  const { order, batch } = addOrderWithBatch();

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/validator/api/merchantTransIDvalidationAPI.php") {
      return jsonResponse({
        APIConnect: "DONE",
        no_of_trans_found: 1,
        element: [
          {
            tran_id: url.searchParams.get("tran_id"),
            status: "FAILED",
          },
        ],
      });
    }

    return jsonResponse(createValidGatewayPayload(order));
  }) as typeof fetch;

  const success = await processPaymentSuccess({
    valId: "VAL-TEST-123",
    tranId: order.tranId,
  });
  assert.equal(success.alreadyProcessed, false);
  assert.equal(committedState.orders.get(String(order._id))?.status, "confirmed");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "paid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 90);
  assert.equal(committedState.payments.length, 1);
  assert.equal(committedState.payments[0].status, "VALID");

  const lateFail = await processPaymentFail({ tranId: order.tranId });
  const lateCancel = await processPaymentCancel({ tranId: order.tranId });

  assert.equal(lateFail.alreadyProcessed, true);
  assert.equal(lateCancel.alreadyProcessed, true);
  assert.equal(committedState.orders.get(String(order._id))?.status, "confirmed");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "paid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 90);
  assert.equal(committedState.payments.length, 1);
  assert.equal(committedState.payments[0].status, "VALID");
  assert.equal(committedState.payments[0].valId, "VAL-TEST-123");
});

test("an already paid order is not downgraded or charged stock again", async () => {
  const { order, batch } = addOrderWithBatch({
    status: "delivered",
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
    buyerEmail: order.buyerEmail,
    operatorEmail: order.operatorEmail,
    cropName: order.cropName,
  });

  globalThis.fetch = (async () =>
    jsonResponse(
      createValidGatewayPayload(order, { val_id: "VAL-EXISTING" })
    )) as typeof fetch;

  const result = await processPaymentSuccess({
    valId: "VAL-EXISTING",
    tranId: order.tranId,
  });

  assert.equal(result.alreadyProcessed, true);
  assert.equal(result.stockReduced, false);
  assert.equal(committedState.orders.get(String(order._id))?.status, "delivered");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "paid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(committedState.payments.length, 1);
});

test("processPaymentSuccess rolls back order and stock changes when a database write fails", async () => {
  const { order, batch } = addOrderWithBatch();
  failPaymentSave = true;

  globalThis.fetch = (async () =>
    jsonResponse(createValidGatewayPayload(order))) as typeof fetch;

  await assert.rejects(
    processPaymentSuccess({ valId: "VAL-TEST-123", tranId: order.tranId }),
    (error: unknown) =>
      error instanceof PaymentServiceError &&
      error.code === "PAYMENT_DATABASE_ERROR" &&
      !error.message.includes("Simulated payment database write failure")
  );

  assert.equal(committedState.orders.get(String(order._id))?.status, "pending");
  assert.equal(
    committedState.orders.get(String(order._id))?.paymentStatus,
    "unpaid"
  );
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 100);
  assert.equal(committedState.payments.length, 0);
});

// --- Success callback controller tests ---

test("handlePaymentSuccess redirects to configured frontend and ignores callback-submitted payment fields", async () => {
  const { order, batch } = addOrderWithBatch();
  globalThis.fetch = (async () =>
    jsonResponse(createValidGatewayPayload(order))) as typeof fetch;

  let redirectLocation: string | undefined;
  let nextError: unknown;

  const req = {
    body: {
      val_id: "VAL-TEST-123",
      tran_id: order.tranId,
      // All of these must be ignored:
      amount: "1.00",
      currency: "USD",
      status: "FAILED",
      success_url: "https://evil.example/phish",
    },
  } as unknown as Request;

  const res = {
    redirect(location: string) {
      redirectLocation = location;
      return this;
    },
  } as unknown as Response;

  const next = ((error?: unknown) => {
    nextError = error;
  }) as NextFunction;

  await handlePaymentSuccess(req, res, next);

  assert.equal(nextError, undefined);

  const expectedUrl = new URL("/payment/success", env.clientOrigins[0]);
  expectedUrl.searchParams.set("orderId", String(order._id));
  assert.equal(redirectLocation, expectedUrl.toString());

  assert.equal(committedState.orders.get(String(order._id))?.status, "confirmed");
  assert.equal(committedState.orders.get(String(order._id))?.paymentStatus, "paid");
  assert.equal(committedState.batches.get(String(batch._id))?.availableKg, 90);
  assert.equal(committedState.payments.length, 1);
  assert.equal(committedState.payments[0].amount, 1050);
  assert.equal(committedState.payments[0].currency, "BDT");
});

test("handlePaymentSuccess still redirects to success page when stock is unavailable", async () => {
  const { order } = addOrderWithBatch({}, { availableKg: 0 });
  globalThis.fetch = (async () =>
    jsonResponse(createValidGatewayPayload(order))) as typeof fetch;

  let redirectLocation: string | undefined;
  let nextError: unknown;

  const req = {
    body: {
      val_id: "VAL-TEST-123",
      tran_id: order.tranId,
    },
  } as unknown as Request;

  const res = {
    redirect(location: string) {
      redirectLocation = location;
      return this;
    },
  } as unknown as Response;

  const next = ((error?: unknown) => {
    nextError = error;
  }) as NextFunction;

  await handlePaymentSuccess(req, res, next);

  assert.equal(nextError, undefined);

  const expectedUrl = new URL("/payment/success", env.clientOrigins[0]);
  expectedUrl.searchParams.set("orderId", String(order._id));
  assert.equal(redirectLocation, expectedUrl.toString());
  assert.equal(committedState.orders.get(String(order._id))?.status, "cancelled");
  assert.equal(
    committedState.orders.get(String(order._id))?.paymentStatus,
    "refund_pending"
  );
});

test("handlePaymentSuccess rejects missing callback values safely", async () => {
  let nextError: unknown;
  let redirectCalled = false;

  const req = {
    body: { tran_id: "KH-TEST-TRAN-1" },
  } as unknown as Request;

  const res = {
    redirect() {
      redirectCalled = true;
    },
  } as unknown as Response;

  const next = ((error?: unknown) => {
    nextError = error;
  }) as NextFunction;

  await handlePaymentSuccess(req, res, next);

  assert.equal(redirectCalled, false);
  assert.equal(
    (nextError as { status?: number } | undefined)?.status,
    400
  );
  assert.equal(committedState.payments.length, 0);
});
