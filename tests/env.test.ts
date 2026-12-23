import assert from "node:assert/strict";
import { test } from "node:test";
import { createEnv, validateEnvironment } from "../src/config/env.js";

const validProductionEnv: NodeJS.ProcessEnv = {
  NODE_ENV: "production",
  MONGODB_URL: "mongodb://localhost:27017/krishihaat-test",
  BETTER_AUTH_URL: "https://auth.example.com",
  CLIENT_URL: "https://app.example.com",
  SSLCOMMERZ_SUCCESS_URL: "https://api.example.com/api/payments/success",
  SSLCOMMERZ_FAIL_URL: "https://api.example.com/api/payments/fail",
  SSLCOMMERZ_CANCEL_URL: "https://api.example.com/api/payments/cancel",
};

const callbackEnvNames = [
  "SSLCOMMERZ_SUCCESS_URL",
  "SSLCOMMERZ_FAIL_URL",
  "SSLCOMMERZ_CANCEL_URL",
] as const;

test("validateEnvironment accepts valid production HTTPS URLs", () => {
  assert.doesNotThrow(() => validateEnvironment(validProductionEnv));
});

test("validateEnvironment requires CLIENT_URL in production", () => {
  const withoutClientUrl = { ...validProductionEnv };
  delete withoutClientUrl.CLIENT_URL;

  assert.throws(
    () => validateEnvironment(withoutClientUrl),
    /CLIENT_URL is required in the environment\./
  );
  assert.throws(
    () => validateEnvironment({ ...validProductionEnv, CLIENT_URL: " , " }),
    /CLIENT_URL is required in the environment\./
  );
});

test("validateEnvironment rejects HTTP URLs in production", () => {
  assert.throws(
    () =>
      validateEnvironment({
        ...validProductionEnv,
        CLIENT_URL: "http://app.example.com",
      }),
    /CLIENT_URL must use HTTPS in production\./
  );

  for (const name of callbackEnvNames) {
    assert.throws(
      () =>
        validateEnvironment({
          ...validProductionEnv,
          [name]: "http://api.example.com/api/payments/callback",
        }),
      new RegExp(`${name} must use HTTPS in production\\.`)
    );
  }
});

test("validateEnvironment rejects localhost URLs in production", () => {
  for (const clientUrl of [
    "https://localhost:3000",
    "https://127.0.0.1:3000",
    "https://[::1]:3000",
    "http://localhost:3000",
  ]) {
    assert.throws(
      () => validateEnvironment({ ...validProductionEnv, CLIENT_URL: clientUrl }),
      /CLIENT_URL must not use localhost in production\./
    );
  }

  for (const name of callbackEnvNames) {
    assert.throws(
      () =>
        validateEnvironment({
          ...validProductionEnv,
          [name]: "https://localhost:5000/api/payments/callback",
        }),
      new RegExp(`${name} must not use localhost in production\\.`)
    );
  }
});

test("validateEnvironment accepts valid local development HTTP localhost URLs", () => {
  const developmentEnv: NodeJS.ProcessEnv = {
    ...validProductionEnv,
    NODE_ENV: "development",
    CLIENT_URL: "http://localhost:3000",
    SSLCOMMERZ_SUCCESS_URL: "http://localhost:5000/api/payments/success",
    SSLCOMMERZ_FAIL_URL: "http://localhost:5000/api/payments/fail",
    SSLCOMMERZ_CANCEL_URL: "http://localhost:5000/api/payments/cancel",
  };

  assert.doesNotThrow(() => validateEnvironment(developmentEnv));
});

test("validateEnvironment supports multiple comma-separated frontend origins", () => {
  const multiOriginEnv: NodeJS.ProcessEnv = {
    ...validProductionEnv,
    CLIENT_URL: "https://app.example.com, https://admin.example.com/",
  };

  assert.doesNotThrow(() => validateEnvironment(multiOriginEnv));
  assert.deepEqual(createEnv(multiOriginEnv).clientOrigins, [
    "https://app.example.com",
    "https://admin.example.com",
  ]);
});

test("createEnv keeps the local development frontend default when CLIENT_URL is absent", () => {
  const developmentEnv: NodeJS.ProcessEnv = {
    ...validProductionEnv,
    NODE_ENV: "development",
    CLIENT_URL: "",
  };

  assert.doesNotThrow(() => validateEnvironment(developmentEnv));
  assert.deepEqual(createEnv(developmentEnv).clientOrigins, [
    "http://localhost:3000",
  ]);
});
