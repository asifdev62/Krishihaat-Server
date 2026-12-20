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
}
