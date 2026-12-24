import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, test } from "node:test";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";

const CORS_REJECTION_MESSAGE = "Origin is not allowed by CORS.";
const allowedOrigin = env.clientOrigins[0];

if (!allowedOrigin) {
  throw new Error("CORS tests require a configured CLIENT_URL origin.");
}

let server: Server;
let baseUrl: string;

before(async () => {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
});

test("allows the configured frontend origin with credentials", async () => {
  const response = await fetch(`${baseUrl}/api/health`, {
    headers: {
      Origin: allowedOrigin,
    },
  });

  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get("access-control-allow-origin"),
    allowedOrigin
  );
  assert.equal(
    response.headers.get("access-control-allow-credentials"),
    "true"
  );
});

test("allows a preflight request from the configured frontend origin", async () => {
  const response = await fetch(`${baseUrl}/api/health`, {
    method: "OPTIONS",
    headers: {
      Origin: allowedOrigin,
      "Access-Control-Request-Method": "GET",
    },
  });

  assert.equal(response.status, 204);
  assert.equal(
    response.headers.get("access-control-allow-origin"),
    allowedOrigin
  );
});

test("rejects disallowed browser origins on regular API routes", async () => {
  for (const origin of [
    "https://evil.example",
    "https://sandbox.sslcommerz.com",
  ]) {
    const response = await fetch(`${baseUrl}/api/health`, {
      headers: {
        Origin: origin,
      },
    });

    assert.equal(response.status, 403);
    assert.equal(
      response.headers.get("access-control-allow-origin"),
      null
    );
    assert.deepEqual(await response.json(), {
      success: false,
      message: CORS_REJECTION_MESSAGE,
    });
  }
});

test("rejects preflight requests from disallowed browser origins", async () => {
  const response = await fetch(`${baseUrl}/api/health`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://evil.example",
      "Access-Control-Request-Method": "GET",
    },
  });

  assert.equal(response.status, 403);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
  assert.deepEqual(await response.json(), {
    success: false,
    message: CORS_REJECTION_MESSAGE,
  });
});

test("does not treat SSLCommerz callback POSTs as browser CORS requests", async () => {
  for (const [path, gatewayOrigin] of [
    ["/api/payments/success", "https://sandbox.sslcommerz.com"],
    ["/api/payments/fail", "https://sandbox.sslcommerz.com"],
    ["/api/payments/cancel", "https://sandbox.sslcommerz.com"],
    ["/api/payments/success", "https://securepay.sslcommerz.com"],
  ] as const) {
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        Origin: gatewayOrigin,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "",
    });

    const payload = (await response.json()) as {
      success: boolean;
      message: string;
    };

    // The request reaches the callback handler and fails input validation
    // without touching the database, instead of being rejected by CORS.
    assert.equal(response.status, 400);
    assert.notEqual(payload.message, CORS_REJECTION_MESSAGE);
    assert.equal(
      response.headers.get("access-control-allow-origin"),
      null
    );
  }
});
