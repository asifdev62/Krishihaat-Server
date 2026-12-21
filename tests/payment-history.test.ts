import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Types } from "mongoose";
import type { NextFunction, Request, Response } from "express";
import { authenticate } from "../src/middleware/authenticate.js";
import {
  handleGetMyPayments,
  handlePaymentCancel,
  handlePaymentFail,
  handlePaymentSuccess,
} from "../src/modules/payment/payment.controller.js";
import { PaymentModel } from "../src/modules/payment/payment.model.js";
import { paymentRouter } from "../src/modules/payment/payment.route.js";
import {
  PaymentServiceError,
  getMyPayments,
} from "../src/modules/payment/payment.service.js";
import { UserModel } from "../src/modules/user/user.model.js";

type FakeUser = {
  _id: Types.ObjectId;
  email?: string;
};

type FakePayment = {
  _id: Types.ObjectId;
  orderId: Types.ObjectId;
  batchId: Types.ObjectId;
  tranId: string;
  valId?: string;
  amount: number;
  currency: string;
  status: "VALID" | "FAILED" | "CANCELLED";
  cardType?: string;
  buyerEmail: string;
  operatorEmail: string;
  cropName: string;
  createdAt: Date;
  __v?: number;
};

const restorers: Array<() => void> = [];
let users: FakeUser[] = [];
let payments: FakePayment[] = [];
let lastUserIdLookup: unknown;
let lastProjection: unknown;
let lastPaymentQuery: unknown;
let lastPaymentSort: unknown;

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

function toIdString(value: unknown): string {
  return typeof value === "string" ? value : String(value);
}

function installPaymentHistoryMocks(): void {
  patchMethod(
    UserModel,
    "findById",
    ((id: unknown) => {
      lastUserIdLookup = id;

      return {
        select(projection: unknown) {
          lastProjection = projection;

          return {
            async lean() {
              return (
                users.find(
                  (user) => toIdString(user._id) === toIdString(id)
                ) ?? null
              );
            },
          };
        },
      };
    }) as never
  );

  patchMethod(
    PaymentModel,
    "find",
    ((query: { buyerEmail?: string }) => {
      lastPaymentQuery = query;
      let sortSpec: Record<string, 1 | -1> | null = null;

      const chain = {
        sort(spec: Record<string, 1 | -1>) {
          sortSpec = spec;
          lastPaymentSort = spec;
          return chain;
        },
        async exec() {
          const matched = payments
            .filter((payment) => payment.buyerEmail === query.buyerEmail)
            .map((payment) => ({ ...payment }));

          if (sortSpec) {
            matched.sort((a, b) => {
              const dateDifference =
                b.createdAt.getTime() - a.createdAt.getTime();
              if (dateDifference !== 0) {
                return dateDifference;
              }

              return toIdString(b._id).localeCompare(toIdString(a._id));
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

function createPayment(
  buyerEmail: string,
  status: FakePayment["status"],
  createdAt: string,
  overrides: Partial<FakePayment> = {}
): FakePayment {
  return {
    _id: new Types.ObjectId(),
    orderId: new Types.ObjectId(),
    batchId: new Types.ObjectId(),
    tranId: `TRAN-${new Types.ObjectId().toString()}`,
    valId: "VAL-INTERNAL-ONLY",
    amount: 1250,
    currency: "BDT",
    status,
    buyerEmail,
    operatorEmail: "operator@example.com",
    cropName: "Tomato",
    createdAt: new Date(createdAt),
    __v: 0,
    ...overrides,
  };
}

beforeEach(() => {
  users = [];
  payments = [];
  lastUserIdLookup = undefined;
  lastProjection = undefined;
  lastPaymentQuery = undefined;
  lastPaymentSort = undefined;
  installPaymentHistoryMocks();
});

afterEach(() => {
  while (restorers.length > 0) {
    restorers.pop()?.();
  }
});

test("authenticated buyer receives only their own payment records sorted newest first with safe fields", async () => {
  const buyerId = new Types.ObjectId();
  users.push({ _id: buyerId, email: "Buyer@Example.com" });

  const oldestFailed = createPayment(
    "buyer@example.com",
    "FAILED",
    "2026-02-01T10:00:00.000Z",
    { tranId: "TRAN-OLDEST-FAILED", valId: undefined }
  );
  const middleCancelled = createPayment(
    "buyer@example.com",
    "CANCELLED",
    "2026-02-15T10:00:00.000Z",
    { tranId: "TRAN-MIDDLE-CANCELLED", valId: undefined }
  );
  const newestValid = createPayment(
    "buyer@example.com",
    "VALID",
    "2026-03-03T10:00:00.000Z",
    { tranId: "TRAN-NEWEST-VALID", cardType: "Visa" }
  );
  const anotherBuyerPayment = createPayment(
    "other-buyer@example.com",
    "VALID",
    "2026-03-10T10:00:00.000Z",
    { tranId: "TRAN-OTHER-BUYER" }
  );

  payments.push(
    oldestFailed,
    anotherBuyerPayment,
    newestValid,
    middleCancelled
  );

  const history = await getMyPayments(buyerId.toString());

  assert.deepEqual(
    history.map((payment) => payment.tranId),
    ["TRAN-NEWEST-VALID", "TRAN-MIDDLE-CANCELLED", "TRAN-OLDEST-FAILED"]
  );
  assert.deepEqual(
    history.map((payment) => payment.status),
    ["VALID", "CANCELLED", "FAILED"]
  );
  assert.ok(
    !history.some((payment) => payment.tranId === "TRAN-OTHER-BUYER")
  );

  assert.deepEqual(lastUserIdLookup, buyerId);
  assert.deepEqual(lastProjection, { _id: 1, email: 1 });
  assert.deepEqual(lastPaymentQuery, { buyerEmail: "buyer@example.com" });
  assert.deepEqual(lastPaymentSort, { createdAt: -1, _id: -1 });

  const validRecord = history[0];
  assert.deepEqual(Object.keys(validRecord).sort(), [
    "_id",
    "amount",
    "batchId",
    "cardType",
    "createdAt",
    "cropName",
    "currency",
    "orderId",
    "status",
    "tranId",
  ]);
  assert.equal(validRecord.cardType, "Visa");
  assert.equal(validRecord.amount, 1250);
  assert.equal(validRecord.currency, "BDT");
  assert.equal(validRecord.cropName, "Tomato");
  assert.equal(
    validRecord.createdAt.toISOString(),
    "2026-03-03T10:00:00.000Z"
  );

  for (const record of history) {
    assert.ok(!("buyerEmail" in record));
    assert.ok(!("operatorEmail" in record));
    assert.ok(!("valId" in record));
    assert.ok(!("__v" in record));
  }
  assert.ok(!("cardType" in history[1]));
  assert.ok(!("cardType" in history[2]));
});

test("buyer with no payment records receives an empty array", async () => {
  const buyerId = new Types.ObjectId();
  users.push({ _id: buyerId, email: "empty-buyer@example.com" });
  payments.push(
    createPayment("someone-else@example.com", "VALID", "2026-03-01T10:00:00.000Z")
  );

  const history = await getMyPayments(buyerId);

  assert.deepEqual(history, []);
  assert.deepEqual(lastPaymentQuery, {
    buyerEmail: "empty-buyer@example.com",
  });
});

test("controller ignores client-supplied buyer identity and scopes query to the authenticated user", async () => {
  const buyerId = new Types.ObjectId();
  const victimId = new Types.ObjectId();
  users.push(
    { _id: buyerId, email: "own-buyer@example.com" },
    { _id: victimId, email: "victim@example.com" }
  );
  payments.push(
    createPayment("own-buyer@example.com", "VALID", "2026-03-01T10:00:00.000Z", {
      tranId: "TRAN-OWN",
    }),
    createPayment("victim@example.com", "VALID", "2026-03-02T10:00:00.000Z", {
      tranId: "TRAN-VICTIM",
    })
  );

  const { res, getStatus, getPayload } = createJsonResponse();
  let nextError: unknown;
  const next = ((error?: unknown) => {
    nextError = error;
  }) as NextFunction;

  const req = {
    auth: {
      userId: buyerId.toString(),
      role: "user",
      isVerified: true,
    },
    query: {
      email: "victim@example.com",
      buyerEmail: "victim@example.com",
      userId: victimId.toString(),
    },
    body: {
      email: "victim@example.com",
      buyerEmail: "victim@example.com",
      userId: victimId.toString(),
    },
    params: {},
  } as unknown as Request;

  await handleGetMyPayments(req, res, next);

  assert.equal(nextError, undefined);
  assert.equal(getStatus(), 200);
  assert.deepEqual(lastUserIdLookup, buyerId);
  assert.deepEqual(lastPaymentQuery, {
    buyerEmail: "own-buyer@example.com",
  });

  const payload = getPayload() as {
    success: boolean;
    message: string;
    data: Array<{ tranId: string }>;
  };
  assert.equal(payload.success, true);
  assert.equal(payload.message, "Payment history retrieved successfully.");
  assert.deepEqual(
    payload.data.map((payment) => payment.tranId),
    ["TRAN-OWN"]
  );
});

test("GET /my is protected by authentication and user-role middleware", () => {
  type RouterStack = Array<{
    route?: {
      path: string;
      methods: Record<string, boolean>;
      stack: Array<{ handle: (...args: never[]) => unknown }>;
    };
  }>;

  const stack = (paymentRouter as unknown as { stack: RouterStack }).stack;
  const route = stack.find(
    (layer) => layer.route?.path === "/my" && layer.route.methods.get
  )?.route;

  assert.ok(route);
  assert.equal(route.stack.length, 3);
  assert.equal(route.stack[0].handle, authenticate);
  assert.equal(route.stack[2].handle, handleGetMyPayments);

  const roleMiddleware = route.stack[1].handle as unknown as (
    req: Request,
    res: Response,
    next: NextFunction
  ) => void;

  let forbiddenStatus = 0;
  let forbiddenPayload: unknown;
  roleMiddleware(
    {
      auth: {
        userId: new Types.ObjectId().toString(),
        role: "admin",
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
      assert.fail("Admin role must not pass buyer-only middleware.");
    }) as NextFunction
  );

  assert.equal(forbiddenStatus, 403);
  assert.deepEqual(forbiddenPayload, {
    success: false,
    message: "You do not have permission to access this resource.",
  });

  let userPassed = false;
  roleMiddleware(
    {
      auth: {
        userId: new Types.ObjectId().toString(),
        role: "user",
        isVerified: true,
      },
    } as Request,
    {} as Response,
    (() => {
      userPassed = true;
    }) as NextFunction
  );
  assert.equal(userPassed, true);
});

test("payment history rejects missing authentication and invalid or unknown buyer IDs safely", async () => {
  const { res } = createJsonResponse();
  let nextError: unknown;
  const next = ((error?: unknown) => {
    nextError = error;
  }) as NextFunction;

  await handleGetMyPayments({} as Request, res, next);
  assert.equal((nextError as { status?: number }).status, 401);

  await assert.rejects(
    getMyPayments("not-a-valid-object-id"),
    (error: unknown) =>
      error instanceof PaymentServiceError &&
      error.code === "PAYMENT_USER_INVALID_ID"
  );

  await assert.rejects(
    getMyPayments(new Types.ObjectId()),
    (error: unknown) =>
      error instanceof PaymentServiceError &&
      error.code === "PAYMENT_USER_NOT_FOUND"
  );
});

test("payment history rejects an authenticated buyer account without a valid email", async () => {
  const buyerId = new Types.ObjectId();
  users.push({ _id: buyerId, email: "   " });

  await assert.rejects(
    getMyPayments(buyerId),
    (error: unknown) =>
      error instanceof PaymentServiceError &&
      error.code === "PAYMENT_INVALID_INPUT"
  );
  assert.equal(lastPaymentQuery, undefined);
});

test("public payment callbacks remain registered without authentication", () => {
  type RouterStack = Array<{
    route?: {
      path: string;
      methods: Record<string, boolean>;
      stack: Array<{ handle: (...args: never[]) => unknown }>;
    };
  }>;

  const stack = (paymentRouter as unknown as { stack: RouterStack }).stack;
  const expectedCallbacks: Array<{
    path: string;
    handler: (...args: never[]) => unknown;
  }> = [
    { path: "/success", handler: handlePaymentSuccess },
    { path: "/fail", handler: handlePaymentFail },
    { path: "/cancel", handler: handlePaymentCancel },
  ];

  for (const expected of expectedCallbacks) {
    const route = stack.find(
      (layer) =>
        layer.route?.path === expected.path && layer.route.methods.post
    )?.route;

    assert.ok(route);
    assert.equal(route.stack.length, 1);
    assert.equal(route.stack[0].handle, expected.handler);
  }
});
