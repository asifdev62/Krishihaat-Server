import dotenv from "dotenv";

dotenv.config({ quiet: true });

function parseOrigins(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

function parsePort(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535
    ? parsed
    : 5000;
}

const configuredOrigins = parseOrigins(process.env.CLIENT_URL);
const betterAuthUrl = process.env.BETTER_AUTH_URL?.trim() ?? "";
const sslcommerzSuccessUrl =
  process.env.SSLCOMMERZ_SUCCESS_URL?.trim() ?? "";
const sslcommerzFailUrl = process.env.SSLCOMMERZ_FAIL_URL?.trim() ?? "";
const sslcommerzCancelUrl =
  process.env.SSLCOMMERZ_CANCEL_URL?.trim() ?? "";

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export const env = {
  nodeEnv: process.env.NODE_ENV?.trim() || "development",
  port: parsePort(process.env.PORT),
  clientOrigins:
    configuredOrigins.length > 0
      ? configuredOrigins
      : ["http://localhost:3000"],
  betterAuthUrl,
  sslcommerzSuccessUrl,
  sslcommerzFailUrl,
  sslcommerzCancelUrl,
} as const;

export function validateEnvironment(): void {
  const mongodbUrl = process.env.MONGODB_URL;

  if (!mongodbUrl || mongodbUrl.trim().length === 0) {
    throw new Error("MONGODB_URL is required in the environment.");
  }

  if (!env.betterAuthUrl) {
    throw new Error("BETTER_AUTH_URL is required in the environment.");
  }

  if (!isValidHttpUrl(env.betterAuthUrl)) {
    throw new Error("BETTER_AUTH_URL must be a valid HTTP or HTTPS URL.");
  }

  const sslcommerzCallbackUrls = [
    ["SSLCOMMERZ_SUCCESS_URL", env.sslcommerzSuccessUrl],
    ["SSLCOMMERZ_FAIL_URL", env.sslcommerzFailUrl],
    ["SSLCOMMERZ_CANCEL_URL", env.sslcommerzCancelUrl],
  ] as const;

  for (const [name, url] of sslcommerzCallbackUrls) {
    if (!url) {
      throw new Error(`${name} is required in the environment.`);
    }

    if (!isValidHttpUrl(url)) {
      throw new Error(`${name} must be a valid HTTP or HTTPS URL.`);
    }
  }
}
