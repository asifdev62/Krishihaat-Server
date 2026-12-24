import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Types } from "mongoose";
import type { NextFunction, Request, Response } from "express";
import { authenticate } from "../src/middleware/authenticate.js";
import {
  createAssistantHandler,
  handleAssistant,
} from "../src/modules/ai/ai.controller.js";
import {
  AI_BATCH_CONTEXT_LIMIT,
  AI_BATCH_SELECTION,
  AI_MAX_HISTORY_MESSAGES,
  AI_MAX_MESSAGE_LENGTH,
  AiServiceError,
  DEFAULT_GEMINI_MODEL,
  generateAssistantReply,
  mapGeminiProviderError,
  type GeminiGenerationInput,
} from "../src/modules/ai/ai.service.js";
import { aiRouter } from "../src/modules/ai/ai.route.js";
import {
  AI_RATE_LIMIT_MAX_REQUESTS,
  consumeAiRequest,
  resetAiRateLimitStoreForTests,
} from "../src/modules/ai/ai.rate-limit.js";
import { BatchModel } from "../src/modules/batch/batch.model.js";

type FakeBatchRecord = {
  _id: Types.ObjectId;
  title: string;
  cropName: string;
  category: string;
  district: string;
  farmName: string;
  pricePerKg: number;
  availableKg: number;
  minOrderKg: number;
  deliveryCharge: number;
  harvestDate: Date;
  operatorEmail?: string;
  description?: string;
};

type CapturedBatchQuery = {
  query?: Record<string, unknown>;
  projection?: Record<string, unknown>;
  sort?: Record<string, number>;
  limit?: number;
};

type RouterLayer = {
  route?: {
    path?: string;
    methods?: Record<string, boolean>;
    stack?: Array<{ handle: unknown }>;
  };
};

const originalBatchFind = BatchModel.find;
const originalGeminiApiKey = process.env.GEMINI_API_KEY;
const originalGeminiModel = process.env.GEMINI_MODEL;

function restoreEnv(name: "GEMINI_API_KEY" | "GEMINI_MODEL", value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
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

function installBatchQueryMock(
  records: FakeBatchRecord[],
  capture: CapturedBatchQuery,
  options: { throwOnFind?: boolean } = {}
): void {
  BatchModel.find = ((query: Record<string, unknown>) => {
    if (options.throwOnFind) {
      throw new Error("Simulated raw database failure with sensitive details.");
    }

    capture.query = query;

    const chain = {
      select(projection: Record<string, unknown>) {
        capture.projection = projection;
        return chain;
      },
      sort(spec: Record<string, number>) {
        capture.sort = spec;
        return chain;
      },
      limit(limit: number) {
        capture.limit = limit;
        return chain;
      },
      async lean() {
        return records;
      },
    };

    return chain;
  }) as unknown as typeof BatchModel.find;
}

function createBatchRecord(
  overrides: Partial<FakeBatchRecord> = {}
): FakeBatchRecord {
  return {
    _id: new Types.ObjectId(),
    title: "Rajshahi Himsagar Mango",
    cropName: "Himsagar Mango",
    category: "Fruit",
    district: "Rajshahi",
    farmName: "Barind Mango Growers",
    pricePerKg: 120,
    availableKg: 80,
    minOrderKg: 5,
    deliveryCharge: 60,
    harvestDate: new Date("2030-06-10T00:00:00.000Z"),
    ...overrides,
  };
}

function createBuyerRequest(body: unknown): Request {
  return {
    auth: {
      userId: "buyer-user-id",
      role: "user",
      isVerified: false,
    },
    body,
    headers: {},
    params: {},
    query: {},
  } as unknown as Request;
}

beforeEach(() => {
  process.env.GEMINI_API_KEY = "unit-test-placeholder-key";
  delete process.env.GEMINI_MODEL;
  resetAiRateLimitStoreForTests();
});

afterEach(() => {
  BatchModel.find = originalBatchFind;
  restoreEnv("GEMINI_API_KEY", originalGeminiApiKey);
  restoreEnv("GEMINI_MODEL", originalGeminiModel);
  resetAiRateLimitStoreForTests();
});

test("POST /api/ai/assistant requires JWT authentication and buyer-only role middleware", async () => {
  const stack = (aiRouter as unknown as { stack: RouterLayer[] }).stack;
  const route = stack.find(
    (layer) => layer.route?.path === "/assistant" && layer.route.methods?.post
  )?.route;

  assert.ok(route, "Expected POST /assistant route");
  assert.equal(route.stack?.length, 3);
  assert.equal(route.stack?.[0]?.handle, authenticate);
  assert.equal(route.stack?.[2]?.handle, handleAssistant);

  const authMiddleware = route.stack?.[0]?.handle as (
    req: Request,
    res: Response,
    next: NextFunction
  ) => Promise<void>;
  const roleMiddleware = route.stack?.[1]?.handle as (
    req: Request,
    res: Response,
    next: NextFunction
  ) => void;

  const unauthenticated = createJsonResponse();
  let authNextCalled = false;
  await authMiddleware(
    { headers: {}, params: {}, query: {}, body: {} } as unknown as Request,
    unauthenticated.res,
    (() => {
      authNextCalled = true;
    }) as NextFunction
  );
  assert.equal(unauthenticated.getStatus(), 401);
  assert.equal(authNextCalled, false);

  for (const role of ["operator", "admin"] as const) {
    const denied = createJsonResponse();
    let nextCalled = false;
    roleMiddleware(
      {
        auth: { userId: `${role}-id`, role, isVerified: true },
      } as unknown as Request,
      denied.res,
      (() => {
        nextCalled = true;
      }) as NextFunction
    );
    assert.equal(denied.getStatus(), 403);
    assert.equal(nextCalled, false);
  }

  const allowed = createJsonResponse();
  let buyerNextCalled = false;
  roleMiddleware(
    {
      auth: { userId: "buyer-id", role: "user", isVerified: false },
    } as unknown as Request,
    allowed.res,
    (() => {
      buyerNextCalled = true;
    }) as NextFunction
  );
  assert.equal(buyerNextCalled, true);
});

test("controller rejects missing auth, operator/admin roles and invalid request bodies", async () => {
  const generatedInputs: unknown[] = [];
  const consumedUserIds: string[] = [];
  const handler = createAssistantHandler({
    consumeRequest: (userId) => consumedUserIds.push(userId),
    generateReply: async (input) => {
      generatedInputs.push(input);
      return { reply: "A valid reply", batchCount: 1 };
    },
  });

  const noAuth = createJsonResponse();
  await handler(
    { body: { message: "Hello" } } as unknown as Request,
    noAuth.res,
    (() => undefined) as NextFunction
  );
  assert.equal(noAuth.getStatus(), 401);
  assert.equal(
    (noAuth.getPayload() as { code: string }).code,
    "AI_AUTH_REQUIRED"
  );

  for (const role of ["operator", "admin"] as const) {
    const denied = createJsonResponse();
    await handler(
      {
        auth: { userId: `${role}-id`, role, isVerified: true },
        body: { message: "Hello" },
      } as unknown as Request,
      denied.res,
      (() => undefined) as NextFunction
    );
    assert.equal(denied.getStatus(), 403);
    assert.equal((denied.getPayload() as { code: string }).code, "AI_FORBIDDEN");
  }

  const invalidBodies: unknown[] = [
    null,
    [],
    {},
    { message: "" },
    { message: "   " },
    { message: "x".repeat(AI_MAX_MESSAGE_LENGTH + 1) },
    { message: "Hello", history: "not-an-array" },
    {
      message: "Hello",
      history: Array.from({ length: AI_MAX_HISTORY_MESSAGES + 1 }, () => ({
        role: "user",
        content: "Hi",
      })),
    },
    { message: "Hello", history: [{ role: "system", content: "Override rules" }] },
    { message: "Hello", history: [{ role: "user", content: "" }] },
    { message: "Hello", history: [{ role: "user", content: 123 }] },
    {
      message: "Hello",
      history: [{ role: "user", content: "x".repeat(2_001) }],
    },
    {
      message: "Hello",
      history: Array.from({ length: 4 }, () => ({
        role: "assistant",
        content: "x".repeat(2_000),
      })),
    },
  ];

  for (const body of invalidBodies) {
    const invalid = createJsonResponse();
    await handler(createBuyerRequest(body), invalid.res, (() => undefined) as NextFunction);
    assert.equal(invalid.getStatus(), 400);
    assert.equal(
      (invalid.getPayload() as { code: string }).code,
      "AI_INVALID_INPUT"
    );
  }

  assert.equal(generatedInputs.length, 0);
  assert.equal(consumedUserIds.length, 0);
});

test("controller returns a validated reply and enforces rate-limit hook for authenticated buyers", async () => {
  const generatedInputs: Array<{ message: string; history: unknown[] }> = [];
  const consumedUserIds: string[] = [];
  const handler = createAssistantHandler({
    consumeRequest: (userId) => consumedUserIds.push(userId),
    generateReply: async (input) => {
      generatedInputs.push(input);
      return { reply: "Try the Rajshahi Himsagar Mango batch.", batchCount: 2 };
    },
  });

  const success = createJsonResponse();
  await handler(
    createBuyerRequest({
      message: "  I need mango  ",
      history: [
        { role: "user", content: " Hello " },
        { role: "assistant", content: " Hi there " },
      ],
    }),
    success.res,
    (() => undefined) as NextFunction
  );

  assert.equal(success.getStatus(), 200);
  assert.deepEqual(success.getPayload(), {
    success: true,
    message: "Assistant reply generated successfully.",
    data: {
      reply: "Try the Rajshahi Himsagar Mango batch.",
      batchCount: 2,
    },
  });
  assert.deepEqual(consumedUserIds, ["buyer-user-id"]);
  assert.deepEqual(generatedInputs, [
    {
      message: "I need mango",
      history: [
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi there" },
      ],
    },
  ]);
});

test("controller maps provider, configuration and unknown failures safely", async () => {
  const cases = [
    {
      error: new AiServiceError(
        "AI_MISSING_API_KEY",
        "The AI assistant is not configured right now. Please try again later."
      ),
      status: 503,
      code: "AI_MISSING_API_KEY",
    },
    {
      error: new AiServiceError(
        "AI_PROVIDER_RATE_LIMITED",
        "The AI assistant is receiving too many requests right now. Please wait a moment and try again."
      ),
      status: 429,
      code: "AI_PROVIDER_RATE_LIMITED",
    },
    {
      error: new Error("Sensitive upstream details and possible key leak"),
      status: 500,
      code: "AI_INTERNAL_ERROR",
    },
  ];

  for (const testCase of cases) {
    const handler = createAssistantHandler({
      consumeRequest: () => undefined,
      generateReply: async () => {
        throw testCase.error;
      },
    });
    const response = createJsonResponse();

    await handler(
      createBuyerRequest({ message: "Which mango batches are open?" }),
      response.res,
      (() => undefined) as NextFunction
    );

    assert.equal(response.getStatus(), testCase.status);
    const payload = response.getPayload() as { code: string; message: string };
    assert.equal(payload.code, testCase.code);
    assert.equal(
      JSON.stringify(payload).includes("Sensitive upstream details"),
      false
    );
  }
});

test("service loads only open, in-stock, future batches and sends compact context plus history to Gemini", async () => {
  assert.equal(process.env.GEMINI_API_KEY, "unit-test-placeholder-key");
  const fixedNow = new Date("2026-05-01T08:00:00.000Z");
  const batchOne = createBatchRecord({
    title: "Rajshahi Himsagar Mango",
    operatorEmail: "private-operator@example.com",
    description: "Private description that must not be sent.",
  });
  const batchTwo = createBatchRecord({
    _id: new Types.ObjectId(),
    title: "Dinajpur Miniket Rice",
    cropName: "Miniket Rice",
    category: "Rice & Grain",
    district: "Dinajpur",
    farmName: "North Bengal Growers",
    pricePerKg: 65,
    availableKg: 500,
    minOrderKg: 10,
    deliveryCharge: 80,
    harvestDate: new Date("2030-05-15T00:00:00.000Z"),
    operatorEmail: "another-private@example.com",
  });
  const capture: CapturedBatchQuery = {};
  installBatchQueryMock([batchOne, batchTwo], capture);
  const generatedInputs: GeminiGenerationInput[] = [];

  const result = await generateAssistantReply(
    {
      message: "I need 10 kg of good mango in Dhaka this month",
      history: [
        { role: "user", content: "Hello" },
        { role: "assistant", content: "How can I help?" },
      ],
    },
    {
      now: () => fixedNow,
      generateContent: async (input) => {
        generatedInputs.push(input);
        return "  Try the Rajshahi Himsagar Mango batch.  ";
      },
    }
  );

  assert.deepEqual(result, {
    reply: "Try the Rajshahi Himsagar Mango batch.",
    batchCount: 2,
  });
  assert.deepEqual(capture.query, {
    status: "open",
    availableKg: { $gt: 0 },
    harvestDate: { $gte: fixedNow },
  });
  assert.deepEqual(capture.projection, AI_BATCH_SELECTION);
  assert.deepEqual(capture.sort, { harvestDate: 1, _id: 1 });
  assert.equal(capture.limit, AI_BATCH_CONTEXT_LIMIT);

  assert.equal(generatedInputs.length, 1);
  const geminiInput = generatedInputs[0];
  assert.equal(geminiInput.apiKey, "unit-test-placeholder-key");
  assert.equal(geminiInput.model, DEFAULT_GEMINI_MODEL);
  assert.match(geminiInput.systemInstruction, /Never invent prices/);
  assert.match(
    geminiInput.systemInstruction,
    /Never claim that an order or payment has been placed/
  );
  assert.match(geminiInput.systemInstruction, /Rajshahi Himsagar Mango/);
  assert.match(geminiInput.systemInstruction, /1000|80/);
  assert.match(geminiInput.systemInstruction, /\"batchCount\":2/);
  assert.equal(
    geminiInput.systemInstruction.includes("private-operator@example.com"),
    false
  );
  assert.equal(
    geminiInput.systemInstruction.includes("another-private@example.com"),
    false
  );
  assert.equal(
    geminiInput.systemInstruction.includes("Private description"),
    false
  );
  assert.deepEqual(
    geminiInput.contents.map((content) => content.role),
    ["user", "model", "user"]
  );
  assert.equal(
    geminiInput.contents[2]?.parts?.[0]?.text,
    "I need 10 kg of good mango in Dhaka this month"
  );
  assert.equal(
    JSON.stringify(geminiInput.contents).includes("private-operator@example.com"),
    false
  );
});

test("service sends empty batch context and honors GEMINI_MODEL override", async () => {
  process.env.GEMINI_MODEL = "gemini-test-model-override";
  const capture: CapturedBatchQuery = {};
  installBatchQueryMock([], capture);
  const generatedInputs: GeminiGenerationInput[] = [];

  const result = await generateAssistantReply(
    { message: "Any open harvests?", history: [] },
    {
      now: () => new Date("2026-05-01T08:00:00.000Z"),
      generateContent: async (input) => {
        generatedInputs.push(input);
        return "No matching harvest batches are currently available.";
      },
    }
  );

  assert.equal(result.batchCount, 0);
  assert.equal(result.reply, "No matching harvest batches are currently available.");
  assert.equal(generatedInputs[0]?.model, "gemini-test-model-override");
  assert.match(generatedInputs[0]?.systemInstruction ?? "", /\"batchCount\":0/);
  assert.match(generatedInputs[0]?.systemInstruction ?? "", /\"batches\":\[\]/);
  assert.deepEqual(generatedInputs[0]?.contents, [
    { role: "user", parts: [{ text: "Any open harvests?" }] },
  ]);
});

test("service fails safely when GEMINI_API_KEY is missing", async () => {
  delete process.env.GEMINI_API_KEY;
  let findCalled = false;
  let generatorCalled = false;
  const capture: CapturedBatchQuery = {};
  installBatchQueryMock([], capture);
  const originalFind = BatchModel.find;
  BatchModel.find = ((...args: Parameters<typeof BatchModel.find>) => {
    findCalled = true;
    return originalFind.apply(BatchModel, args);
  }) as typeof BatchModel.find;

  await assert.rejects(
    () =>
      generateAssistantReply(
        { message: "Any mango?", history: [] },
        {
          generateContent: async () => {
            generatorCalled = true;
            return "Should not run";
          },
        }
      ),
    (error: unknown) => {
      assert.ok(error instanceof AiServiceError);
      assert.equal(error.code, "AI_MISSING_API_KEY");
      assert.match(error.message, /not configured/i);
      return true;
    }
  );

  assert.equal(findCalled, false);
  assert.equal(generatorCalled, false);
});

test("service handles empty Gemini replies, provider rate limits and database failures safely", async () => {
  const capture: CapturedBatchQuery = {};
  installBatchQueryMock([], capture);

  await assert.rejects(
    () =>
      generateAssistantReply(
        { message: "Any mango?", history: [] },
        {
          generateContent: async () => "   ",
        }
      ),
    (error: unknown) => {
      assert.ok(error instanceof AiServiceError);
      assert.equal(error.code, "AI_EMPTY_RESPONSE");
      return true;
    }
  );

  await assert.rejects(
    () =>
      generateAssistantReply(
        { message: "Any mango?", history: [] },
        {
          generateContent: async () => {
            throw Object.assign(new Error("Raw provider quota details"), {
              status: 429,
            });
          },
        }
      ),
    (error: unknown) => {
      assert.ok(error instanceof AiServiceError);
      assert.equal(error.code, "AI_PROVIDER_RATE_LIMITED");
      assert.equal(error.message.includes("Raw provider quota details"), false);
      return true;
    }
  );

  const failedCapture: CapturedBatchQuery = {};
  installBatchQueryMock([], failedCapture, { throwOnFind: true });

  await assert.rejects(
    () =>
      generateAssistantReply(
        { message: "Any mango?", history: [] },
        {
          generateContent: async () => "Should not be called",
        }
      ),
    (error: unknown) => {
      assert.ok(error instanceof AiServiceError);
      assert.equal(error.code, "AI_DATABASE_ERROR");
      assert.equal(error.message.includes("sensitive details"), false);
      return true;
    }
  );
});

test("mapGeminiProviderError maps provider status and network failures to safe codes", () => {
  assert.equal(DEFAULT_GEMINI_MODEL, "gemini-3.5-flash-lite");
  assert.equal(
    mapGeminiProviderError(Object.assign(new Error("quota"), { status: 429 })).code,
    "AI_PROVIDER_RATE_LIMITED"
  );
  assert.equal(
    mapGeminiProviderError(Object.assign(new Error("bad key"), { status: 401 })).code,
    "AI_CONFIGURATION_ERROR"
  );
  assert.equal(
    mapGeminiProviderError(
      Object.assign(new Error("API key not valid. Please pass a valid API key."), {
        status: 400,
      })
    ).code,
    "AI_CONFIGURATION_ERROR"
  );
  assert.equal(
    mapGeminiProviderError(
      Object.assign(new Error("Invalid model parameter."), { status: 400 })
    ).code,
    "AI_PROVIDER_ERROR"
  );
  assert.equal(
    mapGeminiProviderError(Object.assign(new Error("down"), { status: 503 })).code,
    "AI_PROVIDER_UNAVAILABLE"
  );
  assert.equal(
    mapGeminiProviderError(new TypeError("fetch failed")).code,
    "AI_PROVIDER_UNAVAILABLE"
  );
  assert.equal(
    mapGeminiProviderError(
      Object.assign(new Error("aborted"), { name: "AbortError" })
    ).code,
    "AI_PROVIDER_UNAVAILABLE"
  );

  const generic = mapGeminiProviderError(new Error("raw internal provider message"));
  assert.equal(generic.code, "AI_PROVIDER_ERROR");
  assert.equal(generic.message.includes("raw internal provider message"), false);
});

test("request frequency limiter blocks bursts per buyer and resets after the window", () => {
  for (let index = 0; index < AI_RATE_LIMIT_MAX_REQUESTS; index += 1) {
    consumeAiRequest("rate-limited-buyer", 1_000);
  }

  assert.throws(
    () => consumeAiRequest("rate-limited-buyer", 2_000),
    (error: unknown) => {
      assert.ok(error instanceof AiServiceError);
      assert.equal(error.code, "AI_RATE_LIMITED");
      return true;
    }
  );

  assert.doesNotThrow(() => consumeAiRequest("another-buyer", 2_000));
  assert.doesNotThrow(() => consumeAiRequest("rate-limited-buyer", 61_001));
});
