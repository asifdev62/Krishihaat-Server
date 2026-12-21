import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Types } from "mongoose";
import type { NextFunction, Request, Response } from "express";
import { authenticate } from "../src/middleware/authenticate.js";
import { handleGetAdminPayments } from "../src/modules/payment/payment.controller.js";
import { PaymentModel } from "../src/modules/payment/payment.model.js";
import { adminPaymentRouter } from "../src/modules/payment/payment.route.js";
import { PaymentServiceError, listPaymentsForAdmin } from "../src/modules/payment/payment.service.js";

type FakePayment = {
  _id: Types.ObjectId;
  orderId: Types.ObjectId;
  batchId: Types.ObjectId;
  tranId: string;
  valId: string;
  amount: number;
  currency: string;
  status: "VALID" | "FAILED" | "CANCELLED";
  cardType?: string;
  buyerEmail: string;
  operatorEmail: string;
  cropName: string;
  createdAt: Date;
  __v: number;
};

type FindCall = {
  query: Record<string, unknown>;
  projection?: Record<string, unknown>;
  sort?: Record<string, 1 | -1>;
};

type AdminPaymentRecordResponse = {
  _id: string;
  orderId: string;
  batchId: string;
  tranId: string;
  buyerEmail: string;
  operatorEmail: string;
  cropName: string;
  amount: number;
  currency: string;
  status: string;
  cardType?: string;
  createdAt: Date;
};

type AdminPaymentsPayload = {
  success: boolean;
  message: string;
  data: {
    payments: AdminPaymentRecordResponse[];
    totalValidRevenue: number;
  };
};

const restorers: Array<() => void> = [];
let payments: FakePayment[] = [];
let findCalls: FindCall[] = [];
let failPaymentFind = false;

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

function projectPayment(
  payment: FakePayment,
  projection?: Record<string, unknown>
): Record<string, unknown> {
  const source = payment as unknown as Record<string, unknown>;

  if (!projection) {
    return { ...source };
  }

  const projected: Record<string, unknown> = {};
  for (const [key, include] of Object.entries(projection)) {
    if (include && key in source) {
      projected[key] = source[key];
    }
  }

  return projected;
}

function installAdminPaymentMocks(): void {
  patchMethod(
    PaymentModel,
    "find",
    ((query: Record<string, unknown>) => {
      if (failPaymentFind) {
        throw new Error("Simulated raw database failure with sensitive details.");
      }

      const call: FindCall = { query: { ...query } };
      findCalls.push(call);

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
          const matched = payments.filter((payment) =>
            Object.entries(query).every(
              ([key, value]) =>
                (payment as unknown as Record<string, unknown>)[key] === value
            )
          );

          if (call.sort) {
            matched.sort((a, b) => {
              const dateDifference =
                b.createdAt.getTime() - a.createdAt.getTime();
              if (dateDifference !== 0) {
                return dateDifference;
              }

              return toIdString(b._id).localeCompare(toIdString(a._id));
            });
          }

          return matched.map((payment) =>
            projectPayment(payment, call.projection)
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

function createAdminRequest(query: Record<string, unknown> = {}): Request {
  return {
    auth: {
      userId: new Types.ObjectId().toString(),
      role: "admin",
      isVerified: true,
    },
    query,
    body: {},
    params: {},
  } as unknown as Request;
}

async function callAdminPayments(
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

  await handleGetAdminPayments(createAdminRequest(query), res, next);

  return {
    status: getStatus(),
    payload: getPayload(),
    nextError,
  };
}

function createPayment(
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
    amount: 1000,
    currency: "BDT",
    status,
    buyerEmail: "buyer@example.com",
    operatorEmail: "operator@example.com",
    cropName: "Rice",
    createdAt: new Date(createdAt),
    __v: 0,
    ...overrides,
  };
}

function seedAdminPayments(): void {
  payments = [
    createPayment("FAILED", "2026-03-04T10:00:00.000Z", {
      tranId: "TRAN-FAILED",
      amount: 1500,
      buyerEmail: "failed-buyer@example.com",
      operatorEmail: "operator-b@example.com",
      cropName: "Tomato",
    }),
    createPayment("VALID", "2026-03-05T10:00:00.000Z", {
      tranId: "TRAN-VALID-NEWEST",
      amount: 3000,
      cardType: "Visa",
      buyerEmail: "valid-buyer-1@example.com",
      operatorEmail: "operator-a@example.com",
      cropName: "Rice",
    }),
    createPayment("CANCELLED", "2026-03-03T10:00:00.000Z", {
      tranId: "TRAN-CANCELLED",
      amount: 900,
      buyerEmail: "cancelled-buyer@example.com",
      operatorEmail: "operator-c@example.com",
      cropName: "Potato",
    }),
    createPayment("VALID", "2026-03-01T10:00:00.000Z", {
      tranId: "TRAN-VALID-OLDEST",
      amount: 800,
      buyerEmail: "valid-buyer-2@example.com",
      operatorEmail: "operator-a@example.com",
      cropName: "Chilli",
    }),
    createPayment("VALID", "2026-03-02T10:00:00.000Z", {
      tranId: "TRAN-VALID-MIDDLE",
      amount: 1200,
      cardType: "Mastercard",
      buyerEmail: "valid-buyer-3@example.com",
      operatorEmail: "operator-a@example.com",
      cropName: "Rice",
    }),
  ];
}

beforeEach(() => {
  payments = [];
  findCalls = [];
  failPaymentFind = false;
  installAdminPaymentMocks();
});

afterEach(() => {
  while (restorers.length > 0) {
    restorers.pop()?.();
  }
});

test("admin can retrieve all payment records with safe dashboard fields and ignores client identity", async () => {
  seedAdminPayments();

  const result = await callAdminPayments({
    email: "other-buyer@example.com",
    buyerEmail: "other-buyer@example.com",
    operatorEmail: "other-operator@example.com",
    userId: new Types.ObjectId().toString(),
  });

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);

  const payload = result.payload as AdminPaymentsPayload;
  assert.equal(payload.success, true);
  assert.equal(payload.message, "Payments retrieved successfully.");
  assert.equal(payload.data.payments.length, 5);
  assert.equal(payload.data.totalValidRevenue, 5000);

  assert.equal(findCalls.length, 2);
  assert.deepEqual(findCalls[0].query, {});
  assert.deepEqual(findCalls[0].sort, { createdAt: -1, _id: -1 });
  assert.equal(findCalls[0].projection?.valId, undefined);
  assert.equal(findCalls[0].projection?.__v, undefined);
  assert.deepEqual(findCalls[1].query, { status: "VALID" });
  assert.deepEqual(findCalls[1].projection, { amount: 1, _id: 0 });

  const validRecord = payload.data.payments.find(
    (payment) => payment.tranId === "TRAN-VALID-NEWEST"
  );
  assert.ok(validRecord);
  assert.deepEqual(Object.keys(validRecord).sort(), [
    "_id",
    "amount",
    "batchId",
    "buyerEmail",
    "cardType",
    "createdAt",
    "cropName",
    "currency",
    "operatorEmail",
    "orderId",
    "status",
    "tranId",
  ]);
  assert.equal(validRecord.amount, 3000);
  assert.equal(validRecord.currency, "BDT");
  assert.equal(validRecord.cardType, "Visa");
  assert.equal(validRecord.buyerEmail, "valid-buyer-1@example.com");
  assert.equal(validRecord.operatorEmail, "operator-a@example.com");
  assert.equal(validRecord.cropName, "Rice");

  const failedRecord = payload.data.payments.find(
    (payment) => payment.tranId === "TRAN-FAILED"
  );
  assert.ok(failedRecord);
  assert.ok(!("cardType" in failedRecord));

  for (const payment of payload.data.payments) {
    assert.ok(!("valId" in payment));
    assert.ok(!("__v" in payment));
  }
});

test("admin payment records are sorted newest first", async () => {
  seedAdminPayments();

  const result = await callAdminPayments();
  const payload = result.payload as AdminPaymentsPayload;

  assert.deepEqual(
    payload.data.payments.map((payment) => payment.tranId),
    [
      "TRAN-VALID-NEWEST",
      "TRAN-FAILED",
      "TRAN-CANCELLED",
      "TRAN-VALID-MIDDLE",
      "TRAN-VALID-OLDEST",
    ]
  );
  assert.equal(payload.data.payments[0].status, "VALID");
  assert.equal(payload.data.payments[1].status, "FAILED");
  assert.equal(payload.data.payments[2].status, "CANCELLED");
});

test("optional status filters return matching records while totalValidRevenue remains all VALID revenue", async () => {
  seedAdminPayments();

  const expectedCounts: Record<string, number> = {
    VALID: 3,
    FAILED: 1,
    CANCELLED: 1,
  };

  for (const status of ["VALID", "FAILED", "CANCELLED"] as const) {
    findCalls = [];
    const result = await callAdminPayments({ status });

    assert.equal(result.nextError, undefined);
    assert.equal(result.status, 200);

    const payload = result.payload as AdminPaymentsPayload;
    assert.equal(payload.data.payments.length, expectedCounts[status]);
    assert.ok(
      payload.data.payments.every((payment) => payment.status === status)
    );
    assert.equal(payload.data.totalValidRevenue, 5000);
    assert.deepEqual(findCalls[0].query, { status });
    assert.deepEqual(findCalls[1].query, { status: "VALID" });
  }
});

test("invalid status filters return a safe 400 response without querying payments", async () => {
  seedAdminPayments();

  const invalidValues: unknown[] = [
    "PAID",
    "valid",
    "",
    "   ",
    ["VALID", "FAILED"],
  ];

  for (const status of invalidValues) {
    findCalls = [];
    const result = await callAdminPayments({ status });

    assert.equal(findCalls.length, 0);
    const error = result.nextError as { status?: number; message?: string };
    assert.equal(error.status, 400);
    assert.equal(
      error.message,
      "Query parameter 'status' must be one of: VALID, FAILED, CANCELLED."
    );
  }

  await assert.rejects(
    listPaymentsForAdmin({
      status: "PAID" as never,
    }),
    (error: unknown) =>
      error instanceof PaymentServiceError &&
      error.code === "PAYMENT_INVALID_INPUT"
  );
});

test("admin payment history returns an empty collection and zero revenue when no payments exist", async () => {
  const result = await callAdminPayments();

  assert.equal(result.nextError, undefined);
  assert.equal(result.status, 200);

  const payload = result.payload as AdminPaymentsPayload;
  assert.deepEqual(payload.data.payments, []);
  assert.equal(payload.data.totalValidRevenue, 0);
  assert.equal(findCalls.length, 2);
});

test("GET /api/admin/payments is protected by authentication and admin-role middleware", () => {
  type RouterStack = Array<{
    route?: {
      path: string;
      methods: Record<string, boolean>;
      stack: Array<{ handle: (...args: never[]) => unknown }>;
    };
  }>;

  const stack = (adminPaymentRouter as unknown as { stack: RouterStack }).stack;
  const route = stack.find(
    (layer) => layer.route?.path === "/" && layer.route.methods.get
  )?.route;

  assert.ok(route);
  assert.equal(route.stack.length, 3);
  assert.equal(route.stack[0].handle, authenticate);
  assert.equal(route.stack[2].handle, handleGetAdminPayments);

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
});

test("admin payment listing maps database failures to safe 500 errors", async () => {
  failPaymentFind = true;

  const result = await callAdminPayments();
  const error = result.nextError as { status?: number; message?: string };

  assert.equal(error.status, 500);
  assert.equal(error.message, "Internal server error.");
  assert.ok(!error.message?.includes("sensitive"));
});
