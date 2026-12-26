import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { Types } from "mongoose";
import { env } from "../src/config/env.js";
import { BatchModel } from "../src/modules/batch/batch.model.js";
import { getHarvestCalendar } from "../src/modules/batch/batch.service.js";
import {
  buildNotificationEmailHtml,
  sendNotificationEmail,
} from "../src/modules/notification/notification.email.js";
import { NotificationModel } from "../src/modules/notification/notification.model.js";
import {
  createNotification,
  listNotificationsForUser,
  markAllNotificationsRead,
  markNotificationRead,
} from "../src/modules/notification/notification.service.js";
import {
  appendOrderStatusHistory,
  createStatusHistoryEntry,
} from "../src/modules/order/order-history.js";
import { OrderModel, type OrderDocument } from "../src/modules/order/order.model.js";
import {
  OrderServiceError,
  cancelOrder,
  payOrder,
} from "../src/modules/order/order.service.js";
import { ReviewModel } from "../src/modules/review/review.model.js";
import {
  ReviewServiceError,
  createReview,
  getBatchRatingSummaries,
  getReviewsForBatch,
} from "../src/modules/review/review.service.js";
import { UserModel } from "../src/modules/user/user.model.js";

const restorers: Array<() => void> = [];
const originalFetch = globalThis.fetch;

const envOverrides = env as unknown as {
  sslcommerzSuccessUrl: string;
  sslcommerzFailUrl: string;
  sslcommerzCancelUrl: string;
};
const originalEnv = {
  sslcommerzSuccessUrl: envOverrides.sslcommerzSuccessUrl,
  sslcommerzFailUrl: envOverrides.sslcommerzFailUrl,
  sslcommerzCancelUrl: envOverrides.sslcommerzCancelUrl,
  storeId: process.env.SSLCOMMERZ_STORE_ID,
  storePassword: process.env.SSLCOMMERZ_STORE_PASSWORD,
  sandbox: process.env.SSLCOMMERZ_IS_SANDBOX,
  resendKey: process.env.RESEND_API_KEY,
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

function jsonResponse(payload: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => payload } as Response;
}

function buildOrderDocument(overrides: Record<string, unknown> = {}) {
  const order = new OrderModel({
    batchId: new Types.ObjectId(),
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
    quantityKg: 5,
    pricePerKg: 100,
    deliveryCharge: 50,
    totalAmount: 550,
    status: "pending",
    paymentStatus: "unpaid",
    tranId: "KH-OLD-TRANSACTION",
    statusHistory: [
      createStatusHistoryEntry("pending", "Order placed. Awaiting payment."),
    ],
    ...overrides,
  });

  return order;
}

function installBuyerLookup(email = "buyer@example.com") {
  patchMethod(
    UserModel,
    "findById",
    (() => ({
      select() {
        return this;
      },
      async lean() {
        return { _id: new Types.ObjectId(), email };
      },
    })) as never
  );
}

beforeEach(() => {
  process.env.SSLCOMMERZ_STORE_ID = "test-store-id";
  process.env.SSLCOMMERZ_STORE_PASSWORD = "test-store-password";
  process.env.SSLCOMMERZ_IS_SANDBOX = "true";
  delete process.env.RESEND_API_KEY;

  envOverrides.sslcommerzSuccessUrl =
    "http://localhost:5000/api/payments/success";
  envOverrides.sslcommerzFailUrl = "http://localhost:5000/api/payments/fail";
  envOverrides.sslcommerzCancelUrl =
    "http://localhost:5000/api/payments/cancel";

  globalThis.fetch = (async () =>
    jsonResponse({
      status: "SUCCESS",
      sessionkey: "test-session-key",
      GatewayPageURL:
        "https://sandbox.sslcommerz.com/gwprocess/v4/payment.php?sessionkey=test",
    })) as typeof fetch;
});

afterEach(() => {
  while (restorers.length > 0) {
    restorers.pop()?.();
  }
  globalThis.fetch = originalFetch;
});

after(() => {
  envOverrides.sslcommerzSuccessUrl = originalEnv.sslcommerzSuccessUrl;
  envOverrides.sslcommerzFailUrl = originalEnv.sslcommerzFailUrl;
  envOverrides.sslcommerzCancelUrl = originalEnv.sslcommerzCancelUrl;

  for (const [key, value] of [
    ["SSLCOMMERZ_STORE_ID", originalEnv.storeId],
    ["SSLCOMMERZ_STORE_PASSWORD", originalEnv.storePassword],
    ["SSLCOMMERZ_IS_SANDBOX", originalEnv.sandbox],
    ["RESEND_API_KEY", originalEnv.resendKey],
  ] as const) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  globalThis.fetch = originalFetch;
});

test("order status history helpers append entries and omit blank notes", () => {
  const entry = createStatusHistoryEntry("confirmed", "  Payment verified.  ");
  assert.equal(entry.status, "confirmed");
  assert.equal(entry.note, "Payment verified.");
  assert.ok(entry.changedAt instanceof Date);

  const withoutNote = createStatusHistoryEntry("dispatched", "   ");
  assert.equal("note" in withoutNote, false);

  const order: { statusHistory?: ReturnType<typeof createStatusHistoryEntry>[] } = {};
  appendOrderStatusHistory(order, "pending", "Placed");
  appendOrderStatusHistory(order, "confirmed");
  assert.deepEqual(
    order.statusHistory?.map((item) => item.status),
    ["pending", "confirmed"]
  );
});

test("payOrder re-initializes payment for an unpaid pending order and records history", async () => {
  installBuyerLookup();
  const order = buildOrderDocument();
  const previousTranId = order.tranId;
  let saved = false;

  patchMethod(
    OrderModel,
    "findOne",
    (() => ({
      async exec() {
        return order;
      },
    })) as never
  );
  patchMethod(
    BatchModel,
    "findById",
    (() => ({
      select() {
        return this;
      },
      async lean() {
        return {
          status: "open",
          harvestDate: new Date("2030-06-10T00:00:00.000Z"),
          availableKg: 100,
        };
      },
    })) as never
  );
  patchMethod(OrderModel.prototype, "save", (async function (
    this: OrderDocument
  ) {
    saved = true;
    return this;
  }) as typeof OrderModel.prototype.save);

  const result = await payOrder(new Types.ObjectId(), order._id);

  assert.equal(saved, true);
  assert.notEqual(result.order.tranId, previousTranId);
  assert.equal(result.order.status, "pending");
  assert.equal(result.order.paymentStatus, "unpaid");
  assert.equal(
    result.GatewayPageURL,
    "https://sandbox.sslcommerz.com/gwprocess/v4/payment.php?sessionkey=test"
  );
  assert.deepEqual(
    result.order.statusHistory?.map((item) => item.status),
    ["pending", "pending"]
  );
  assert.equal(
    result.order.statusHistory?.[1].note,
    "Payment re-initiated by buyer."
  );
});

test("payOrder rejects paid or delivered orders without calling the gateway", async () => {
  installBuyerLookup();
  const order = buildOrderDocument({ status: "confirmed", paymentStatus: "paid" });

  patchMethod(
    OrderModel,
    "findOne",
    (() => ({
      async exec() {
        return order;
      },
    })) as never
  );

  await assert.rejects(
    () => payOrder(new Types.ObjectId(), order._id),
    (error: unknown) =>
      error instanceof OrderServiceError && error.code === "ORDER_NOT_PAYABLE"
  );
});

test("cancelOrder cancels only the buyer's unpaid pending order and records history", async () => {
  installBuyerLookup();
  const order = buildOrderDocument();
  let capturedUpdate: Record<string, unknown> | null = null;

  patchMethod(
    OrderModel,
    "findOneAndUpdate",
    ((_filter: unknown, update: Record<string, unknown>) => {
      capturedUpdate = update;
      return {
        async exec() {
          return { ...order.toObject(), status: "cancelled" };
        },
      };
    }) as never
  );

  const updated = await cancelOrder(new Types.ObjectId(), order._id);
  assert.equal(updated.status, "cancelled");
  assert.deepEqual(capturedUpdate?.$set, { status: "cancelled" });
  const pushed = capturedUpdate?.$push as {
    statusHistory: { status: string; note?: string };
  };
  assert.equal(pushed.statusHistory.status, "cancelled");
  assert.equal(pushed.statusHistory.note, "Order cancelled by buyer.");
});

test("cancelOrder reports not-cancellable for confirmed orders and not-found for other buyers", async () => {
  installBuyerLookup();
  const orderId = new Types.ObjectId();

  patchMethod(
    OrderModel,
    "findOneAndUpdate",
    (() => ({
      async exec() {
        return null;
      },
    })) as never
  );

  patchMethod(
    OrderModel,
    "findOne",
    (() => ({
      async exec() {
        return { _id: orderId, status: "confirmed", paymentStatus: "paid" };
      },
    })) as never
  );

  await assert.rejects(
    () => cancelOrder(new Types.ObjectId(), orderId),
    (error: unknown) =>
      error instanceof OrderServiceError &&
      error.code === "ORDER_NOT_CANCELLABLE"
  );

  patchMethod(
    OrderModel,
    "findOne",
    (() => ({
      async exec() {
        return null;
      },
    })) as never
  );

  await assert.rejects(
    () => cancelOrder(new Types.ObjectId(), orderId),
    (error: unknown) =>
      error instanceof OrderServiceError && error.code === "ORDER_NOT_FOUND"
  );
});

test("createNotification is a silent no-op without a database connection", async () => {
  const result = await createNotification({
    userEmail: "buyer@example.com",
    type: "order_confirmed",
    title: "Order confirmed",
    message: "Your order is confirmed.",
  });
  assert.equal(result, null);
});

test("notification list, mark-read, and mark-all-read map records safely", async () => {
  const id = new Types.ObjectId();
  const createdAt = new Date("2026-01-01T00:00:00.000Z");
  let updateManyFilter: Record<string, unknown> | null = null;

  patchMethod(
    NotificationModel,
    "find",
    (() => {
      const chain = {
        sort() {
          return chain;
        },
        limit() {
          return chain;
        },
        async lean() {
          return [
            {
              _id: id,
              userEmail: "buyer@example.com",
              type: "order_confirmed",
              title: "Order confirmed",
              message: "Payment verified.",
              orderId: new Types.ObjectId(),
              readAt: null,
              createdAt,
            },
          ];
        },
      };
      return chain;
    }) as never
  );
  patchMethod(
    NotificationModel,
    "countDocuments",
    (() => ({ async exec() { return 1; } })) as never
  );
  patchMethod(
    NotificationModel,
    "findOneAndUpdate",
    (() => ({
      async lean() {
        return {
          _id: id,
          userEmail: "buyer@example.com",
          type: "order_confirmed",
          title: "Order confirmed",
          message: "Payment verified.",
          readAt: new Date(),
          createdAt,
        };
      },
    })) as never
  );
  patchMethod(
    NotificationModel,
    "updateMany",
    ((filter: Record<string, unknown>) => {
      updateManyFilter = filter;
      return { async exec() { return { modifiedCount: 1 }; } };
    }) as never
  );

  const list = await listNotificationsForUser("Buyer@Example.com");
  assert.equal(list.unreadCount, 1);
  assert.equal(list.notifications.length, 1);
  assert.equal(list.notifications[0]._id, id.toString());
  assert.equal(list.notifications[0].readAt, null);

  const read = await markNotificationRead("buyer@example.com", id.toString());
  assert.ok(read.readAt instanceof Date);

  const modified = await markAllNotificationsRead("buyer@example.com");
  assert.equal(modified, 1);
  assert.deepEqual(updateManyFilter, {
    userEmail: "buyer@example.com",
    readAt: null,
  });
});

test("notification email is skipped without RESEND_API_KEY and escapes HTML", async () => {
  let called = false;
  globalThis.fetch = (async () => {
    called = true;
    return jsonResponse({ id: "email-1" });
  }) as typeof fetch;

  const sent = await sendNotificationEmail({
    to: "buyer@example.com",
    title: "Order <confirmed>",
    message: "Payment verified & confirmed.",
    type: "order_confirmed",
  });

  assert.equal(sent, false);
  assert.equal(called, false);

  const html = buildNotificationEmailHtml({
    title: "Order <confirmed>",
    message: "Payment verified & confirmed.",
  });
  assert.match(html, /Order &lt;confirmed&gt;/);
  assert.match(html, /Payment verified &amp; confirmed\./);
});

test("review validation rejects invalid ratings and ineligible orders", async () => {
  await assert.rejects(
    () =>
      createReview(new Types.ObjectId(), {
        orderId: new Types.ObjectId().toString(),
        rating: 4.5,
      }),
    (error: unknown) =>
      error instanceof ReviewServiceError && error.code === "REVIEW_INVALID_INPUT"
  );

  installBuyerLookup();
  patchMethod(
    OrderModel,
    "findOne",
    (() => ({
      select() {
        return this;
      },
      async lean() {
        return {
          _id: new Types.ObjectId(),
          batchId: new Types.ObjectId(),
          buyerName: "City Buyer",
          operatorEmail: "operator@example.com",
          cropName: "Himsagar Mango",
          status: "dispatched",
          paymentStatus: "paid",
        };
      },
    })) as never
  );

  await assert.rejects(
    () =>
      createReview(new Types.ObjectId(), {
        orderId: new Types.ObjectId().toString(),
        rating: 5,
        comment: "Great mangoes",
      }),
    (error: unknown) =>
      error instanceof ReviewServiceError && error.code === "REVIEW_NOT_ELIGIBLE"
  );
});

test("createReview saves a review for a delivered paid order", async () => {
  installBuyerLookup();
  const orderId = new Types.ObjectId();
  const batchId = new Types.ObjectId();
  let savedReview: Record<string, unknown> | null = null;

  patchMethod(
    OrderModel,
    "findOne",
    (() => ({
      select() {
        return this;
      },
      async lean() {
        return {
          _id: orderId,
          batchId,
          buyerName: "City Buyer",
          operatorEmail: "operator@example.com",
          cropName: "Himsagar Mango",
          status: "delivered",
          paymentStatus: "paid",
        };
      },
    })) as never
  );
  patchMethod(
    ReviewModel,
    "findOne",
    (() => ({
      select() {
        return this;
      },
      async lean() {
        return null;
      },
    })) as never
  );
  patchMethod(ReviewModel.prototype, "save", (async function (
    this: Record<string, unknown>
  ) {
    savedReview = {
      orderId: String(this.orderId),
      batchId: String(this.batchId),
      rating: this.rating,
      comment: this.comment,
    };
    return this;
  }) as never);

  const review = await createReview(new Types.ObjectId(), {
    orderId: orderId.toString(),
    rating: 5,
    comment: "  Fresh and sweet  ",
  });

  assert.deepEqual(savedReview, {
    orderId: orderId.toString(),
    batchId: batchId.toString(),
    rating: 5,
    comment: "Fresh and sweet",
  });
  assert.equal(review.rating, 5);
});

test("getReviewsForBatch returns rounded average and newest-first summary", async () => {
  const batchId = new Types.ObjectId();
  const createdAt = new Date("2026-01-02T00:00:00.000Z");

  patchMethod(
    ReviewModel,
    "find",
    (() => {
      const chain = {
        sort() {
          return chain;
        },
        async lean() {
          return [
            {
              _id: new Types.ObjectId(),
              orderId: new Types.ObjectId(),
              batchId,
              buyerName: "A",
              rating: 5,
              comment: "Excellent",
              createdAt,
            },
            {
              _id: new Types.ObjectId(),
              orderId: new Types.ObjectId(),
              batchId,
              buyerName: "B",
              rating: 4,
              comment: "",
              createdAt,
            },
          ];
        },
      };
      return chain;
    }) as never
  );

  const result = await getReviewsForBatch(batchId.toString());
  assert.deepEqual(result.summary, { averageRating: 4.5, totalReviews: 2 });
  assert.equal(result.reviews.length, 2);
  assert.equal(result.reviews[0].comment, "Excellent");

  await assert.rejects(
    () => getReviewsForBatch("not-an-id"),
    (error: unknown) =>
      error instanceof ReviewServiceError && error.code === "REVIEW_INVALID_ID"
  );
});

test("getBatchRatingSummaries returns an empty map without a database connection", async () => {
  const summaries = await getBatchRatingSummaries([new Types.ObjectId()]);
  assert.equal(summaries.size, 0);
});

test("getHarvestCalendar validates month format and queries open batches in range", async () => {
  await assert.rejects(
    () => getHarvestCalendar("June 2030"),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      (error as { code: string }).code === "BATCH_VALIDATION_ERROR"
  );

  let capturedQuery: Record<string, unknown> | null = null;
  const fakeBatch = { _id: new Types.ObjectId(), title: "Mango" };
  patchMethod(
    BatchModel,
    "find",
    ((query: Record<string, unknown>) => {
      capturedQuery = query;
      const chain = {
        sort() {
          return chain;
        },
        async exec() {
          return [fakeBatch];
        },
      };
      return chain;
    }) as never
  );

  const result = await getHarvestCalendar("2030-06");
  assert.equal(result.month, "2030-06");
  assert.equal(result.batches.length, 1);
  assert.equal(capturedQuery?.status, "open");
  const harvestDate = capturedQuery?.harvestDate as { $gte: Date; $lt: Date };
  assert.equal(harvestDate.$gte.toISOString(), "2030-06-01T00:00:00.000Z");
  assert.equal(harvestDate.$lt.toISOString(), "2030-07-01T00:00:00.000Z");
});
