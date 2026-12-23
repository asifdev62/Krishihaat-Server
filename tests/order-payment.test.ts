import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { Types } from "mongoose";
import { env } from "../src/config/env.js";
import { BatchModel } from "../src/modules/batch/batch.model.js";
import {
  OrderModel,
  type OrderDocument,
} from "../src/modules/order/order.model.js";
import {
  OrderServiceError,
  createOrder,
  type CreateOrderInput,
} from "../src/modules/order/order.service.js";
import { PaymentModel } from "../src/modules/payment/payment.model.js";
import {
  SSLCommerzError,
  initiateSSLCommerzPayment,
  type SSLCommerzInitInput,
} from "../src/modules/payment/sslcommerz.js";
import { generateTransactionId } from "../src/modules/payment/transaction-id.js";
import { UserModel } from "../src/modules/user/user.model.js";

type MockBuyer = {
  _id: Types.ObjectId;
  name: string;
  email: string;
};

type MockBatch = {
  _id: Types.ObjectId;
  title: string;
  cropName: string;
  image: string;
  harvestDate: Date;
  operatorEmail: string;
  farmName: string;
  pricePerKg: number;
  deliveryCharge: number;
  minOrderKg: number;
  availableKg: number;
  status: string;
};

type SavedOrder = {
  tranId: string;
  totalAmount: number;
  status: string;
  paymentStatus: string;
  pricePerKg: number;
  deliveryCharge: number;
  quantityKg: number;
};

let buyer: MockBuyer;
let mockBatch: MockBatch;
let savedOrders: SavedOrder[];
let fetchRequests: Array<{ url: URL; params: URLSearchParams }>;

const originalFetch = globalThis.fetch;
const restorers: Array<() => void> = [];

const envOverrides = env as unknown as {
  sslcommerzSuccessUrl: string;
  sslcommerzFailUrl: string;
  sslcommerzCancelUrl: string;
};
const originalEnvOverrides = {
  sslcommerzSuccessUrl: envOverrides.sslcommerzSuccessUrl,
  sslcommerzFailUrl: envOverrides.sslcommerzFailUrl,
  sslcommerzCancelUrl: envOverrides.sslcommerzCancelUrl,
};

const originalProcessEnv = {
  SSLCOMMERZ_STORE_ID: process.env.SSLCOMMERZ_STORE_ID,
  SSLCOMMERZ_STORE_PASSWORD: process.env.SSLCOMMERZ_STORE_PASSWORD,
  SSLCOMMERZ_IS_SANDBOX: process.env.SSLCOMMERZ_IS_SANDBOX,
};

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

function createMockBuyer(): MockBuyer {
  return {
    _id: new Types.ObjectId(),
    name: "City Buyer",
    email: "Buyer@Example.com",
  };
}

function createMockBatch(overrides: Partial<MockBatch> = {}): MockBatch {
  return {
    _id: new Types.ObjectId(),
    title: "Rajshahi Himsagar Mango",
    cropName: "Himsagar Mango",
    image: "https://example.com/mango.jpg",
    harvestDate: new Date("2030-06-10T00:00:00.000Z"),
    operatorEmail: "operator@example.com",
    farmName: "Barind Mango Growers",
    pricePerKg: 100,
    deliveryCharge: 50,
    minOrderKg: 1,
    availableKg: 100,
    status: "open",
    ...overrides,
  };
}

function createOrderInput(overrides: Partial<CreateOrderInput> = {}): CreateOrderInput {
  return {
    batchId: mockBatch._id.toHexString(),
    buyerPhone: "01700000000",
    deliveryAddress: "House 1, Road 2",
    deliveryDistrict: "Dhaka",
    quantityKg: 1,
    ...overrides,
  };
}

function createGatewayInitInput(
  overrides: Partial<SSLCommerzInitInput> = {}
): SSLCommerzInitInput {
  return {
    total_amount: 100,
    currency: "BDT",
    tran_id: generateTransactionId(),
    cus_name: "City Buyer",
    cus_email: "buyer@example.com",
    cus_phone: "01700000000",
    cus_add1: "House 1, Road 2",
    success_url: "http://localhost:5000/api/payments/success",
    fail_url: "http://localhost:5000/api/payments/fail",
    cancel_url: "http://localhost:5000/api/payments/cancel",
    ...overrides,
  };
}

function jsonResponse(payload: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => payload,
  } as Response;
}

function installFakeMongoose(): void {
  const fakeFindById = (record: () => Record<string, unknown> | null) =>
    (() => ({
      select() {
        return this;
      },
      async lean() {
        return record();
      },
    })) as never;

  patchMethod(
    UserModel,
    "findById",
    fakeFindById(() => buyer as unknown as Record<string, unknown>)
  );
  patchMethod(
    BatchModel,
    "findById",
    fakeFindById(() => mockBatch as unknown as Record<string, unknown>)
  );

  patchMethod(
    OrderModel.prototype,
    "save",
    (async function (this: OrderDocument) {
      await this.validate();

      savedOrders.push({
        tranId: this.tranId,
        totalAmount: this.totalAmount,
        status: this.status,
        paymentStatus: this.paymentStatus,
        pricePerKg: this.pricePerKg,
        deliveryCharge: this.deliveryCharge,
        quantityKg: this.quantityKg,
      });

      return this;
    }) as typeof OrderModel.prototype.save
  );
}

beforeEach(() => {
  process.env.SSLCOMMERZ_STORE_ID = "test-store-id";
  process.env.SSLCOMMERZ_STORE_PASSWORD = "test-store-password";
  process.env.SSLCOMMERZ_IS_SANDBOX = "true";

  envOverrides.sslcommerzSuccessUrl =
    "http://localhost:5000/api/payments/success";
  envOverrides.sslcommerzFailUrl =
    "http://localhost:5000/api/payments/fail";
  envOverrides.sslcommerzCancelUrl =
    "http://localhost:5000/api/payments/cancel";

  buyer = createMockBuyer();
  mockBatch = createMockBatch();
  savedOrders = [];
  fetchRequests = [];

  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit
  ) => {
    const url = new URL(String(input));
    const params = new URLSearchParams(String(init?.body ?? ""));
    fetchRequests.push({ url, params });

    return jsonResponse({
      status: "SUCCESS",
      sessionkey: "test-session-key",
      GatewayPageURL:
        "https://sandbox.sslcommerz.com/gwprocess/v4/payment.php?sessionkey=test",
    });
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
  envOverrides.sslcommerzSuccessUrl = originalEnvOverrides.sslcommerzSuccessUrl;
  envOverrides.sslcommerzFailUrl = originalEnvOverrides.sslcommerzFailUrl;
  envOverrides.sslcommerzCancelUrl = originalEnvOverrides.sslcommerzCancelUrl;

  for (const [key, value] of Object.entries(originalProcessEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  globalThis.fetch = originalFetch;
});

test("generateTransactionId always produces a unique KH-prefixed ID of at most 30 characters", () => {
  const ids = new Set<string>();

  for (let index = 0; index < 1000; index += 1) {
    const tranId = generateTransactionId();
    assert.ok(tranId.startsWith("KH-"));
    assert.ok(tranId.length <= 30);
    assert.ok(tranId.length > 3);
    assert.match(tranId, /^KH-[0-9A-F]+$/);
    ids.add(tranId);
  }

  assert.equal(ids.size, 1000);
});

test("order creation sends the exact generated tran_id and BDT amount to SSLCommerz Sandbox", async () => {
  mockBatch = createMockBatch({ pricePerKg: 10, deliveryCharge: 0 });
  const input = createOrderInput({ quantityKg: 1 });

  const result = await createOrder(buyer._id.toHexString(), input);

  assert.equal(savedOrders.length, 1);
  assert.ok(result.order.tranId.startsWith("KH-"));
  assert.ok(result.order.tranId.length <= 30);
  assert.equal(savedOrders[0].tranId, result.order.tranId);
  assert.equal(savedOrders[0].totalAmount, 10);

  assert.equal(fetchRequests.length, 1);
  assert.equal(fetchRequests[0].url.origin, "https://sandbox.sslcommerz.com");
  assert.equal(fetchRequests[0].url.pathname, "/gwprocess/v4/api.php");
  assert.equal(fetchRequests[0].params.get("tran_id"), result.order.tranId);
  assert.equal(fetchRequests[0].params.get("total_amount"), "10.00");
  assert.equal(fetchRequests[0].params.get("currency"), "BDT");
});

test("order total of 10.00 BDT is accepted and persisted", async () => {
  mockBatch = createMockBatch({ pricePerKg: 10, deliveryCharge: 0 });

  const result = await createOrder(
    buyer._id.toHexString(),
    createOrderInput({ quantityKg: 1 })
  );

  assert.equal(result.order.totalAmount, 10);
  assert.equal(savedOrders.length, 1);
  assert.equal(fetchRequests[0].params.get("total_amount"), "10.00");
});

test("order total of 500000.00 BDT is accepted and persisted", async () => {
  mockBatch = createMockBatch({ pricePerKg: 500000, deliveryCharge: 0 });

  const result = await createOrder(
    buyer._id.toHexString(),
    createOrderInput({ quantityKg: 1 })
  );

  assert.equal(result.order.totalAmount, 500000);
  assert.equal(savedOrders.length, 1);
  assert.equal(fetchRequests[0].params.get("total_amount"), "500000.00");
});

test("invalid or out-of-range order totals are rejected before persistence and gateway initialization", async () => {
  const invalidBatches: Array<{
    name: string;
    overrides: Partial<MockBatch>;
  }> = [
    { name: "9.99 BDT", overrides: { pricePerKg: 9.99, deliveryCharge: 0 } },
    {
      name: "500000.01 BDT",
      overrides: { pricePerKg: 500000.01, deliveryCharge: 0 },
    },
    { name: "zero", overrides: { pricePerKg: 0, deliveryCharge: 0 } },
    { name: "negative price", overrides: { pricePerKg: -10, deliveryCharge: 0 } },
    { name: "NaN price", overrides: { pricePerKg: Number.NaN, deliveryCharge: 0 } },
    {
      name: "Infinity delivery charge",
      overrides: { pricePerKg: 10, deliveryCharge: Number.POSITIVE_INFINITY },
    },
  ];

  for (const scenario of invalidBatches) {
    savedOrders = [];
    fetchRequests = [];
    mockBatch = createMockBatch(scenario.overrides);

    await assert.rejects(
      () =>
        createOrder(
          buyer._id.toHexString(),
          createOrderInput({ quantityKg: 1 })
        ),
      (error: unknown) =>
        error instanceof OrderServiceError &&
        error.code === "ORDER_VALIDATION_ERROR" &&
        error.message.includes("10.00") &&
        error.message.includes("500000.00"),
      scenario.name
    );

    assert.equal(savedOrders.length, 0, scenario.name);
    assert.equal(fetchRequests.length, 0, scenario.name);
  }
});

test("client-supplied price, total, status, and tran_id cannot override server-calculated values", async () => {
  mockBatch = createMockBatch({ pricePerKg: 100, deliveryCharge: 50 });
  const forgedInput = {
    ...createOrderInput({ quantityKg: 1 }),
    pricePerKg: 1,
    totalAmount: 1,
    deliveryCharge: 0,
    status: "paid",
    paymentStatus: "paid",
    tranId: "KH-CLIENT-FORGED",
  } as unknown as CreateOrderInput;

  const result = await createOrder(buyer._id.toHexString(), forgedInput);

  assert.equal(result.order.totalAmount, 150);
  assert.equal(result.order.status, "pending");
  assert.equal(result.order.paymentStatus, "unpaid");
  assert.notEqual(result.order.tranId, "KH-CLIENT-FORGED");
  assert.equal(savedOrders[0].totalAmount, 150);
  assert.equal(fetchRequests[0].params.get("total_amount"), "150.00");
  assert.equal(fetchRequests[0].params.get("tran_id"), result.order.tranId);
});

test("gateway initialization itself rejects out-of-range amounts and overlong transaction IDs", async () => {
  const invalidInputs: Array<{ name: string; overrides: Partial<SSLCommerzInitInput> }> = [
    { name: "9.99 BDT", overrides: { total_amount: 9.99 } },
    { name: "500000.01 BDT", overrides: { total_amount: 500000.01 } },
    { name: "zero amount", overrides: { total_amount: 0 } },
    { name: "negative amount", overrides: { total_amount: -1 } },
    { name: "NaN amount", overrides: { total_amount: Number.NaN } },
    {
      name: "Infinity amount",
      overrides: { total_amount: Number.POSITIVE_INFINITY },
    },
    { name: "31-character tran_id", overrides: { tran_id: "A".repeat(31) } },
  ];

  for (const scenario of invalidInputs) {
    await assert.rejects(
      () => initiateSSLCommerzPayment(createGatewayInitInput(scenario.overrides)),
      (error: unknown) =>
        error instanceof SSLCommerzError &&
        error.code === "SSLCOMMERZ_VALIDATION_ERROR",
      scenario.name
    );
  }

  assert.equal(fetchRequests.length, 0);
});

test("transaction ID schemas reject new overlong IDs while preserving recognized legacy order IDs", async () => {
  const orderBase = {
    batchId: mockBatch._id,
    batchTitle: mockBatch.title,
    cropName: mockBatch.cropName,
    image: mockBatch.image,
    harvestDate: mockBatch.harvestDate,
    operatorEmail: mockBatch.operatorEmail,
    farmName: mockBatch.farmName,
    buyerName: buyer.name,
    buyerEmail: buyer.email.toLowerCase(),
    buyerPhone: "01700000000",
    deliveryAddress: "House 1, Road 2",
    deliveryDistrict: "Dhaka",
    quantityKg: 1,
    pricePerKg: 100,
    deliveryCharge: 50,
    totalAmount: 150,
    status: "pending",
    paymentStatus: "unpaid",
  } as const;

  const modernOrder = new OrderModel({
    ...orderBase,
    tranId: generateTransactionId(),
  });
  await assert.doesNotReject(() => modernOrder.validate());

  const legacyOrder = new OrderModel({
    ...orderBase,
    tranId: `KH-${"A".repeat(32)}`,
  });
  await assert.doesNotReject(() => legacyOrder.validate());

  const overlongOrder = new OrderModel({
    ...orderBase,
    tranId: "A".repeat(31),
  });
  await assert.rejects(() => overlongOrder.validate(), /tranId/);

  const paymentBase = {
    orderId: new Types.ObjectId(),
    batchId: mockBatch._id,
    amount: 150,
    currency: "BDT",
    status: "VALID",
    buyerEmail: buyer.email.toLowerCase(),
    operatorEmail: mockBatch.operatorEmail,
    cropName: mockBatch.cropName,
  } as const;

  const legacyPayment = new PaymentModel({
    ...paymentBase,
    tranId: `KH-${"B".repeat(32)}`,
  });
  await assert.doesNotReject(() => legacyPayment.validate());

  const overlongPayment = new PaymentModel({
    ...paymentBase,
    tranId: "A".repeat(31),
  });
  await assert.rejects(() => overlongPayment.validate(), /tranId/);
});
