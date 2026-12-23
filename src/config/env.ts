import dotenv from "dotenv";

dotenv.config({ quiet: true });

const DEFAULT_NODE_ENV = "development";
const DEFAULT_DEVELOPMENT_CLIENT_ORIGINS = ["http://localhost:3000"];
const LOCALHOST_IPV4_PATTERN = /^127(?:\.\d{1,3}){3}$/;

export interface ServerEnvironment {
  readonly nodeEnv: string;
  readonly port: number;
  readonly clientOrigins: string[];
  readonly betterAuthUrl: string;
  readonly sslcommerzSuccessUrl: string;
  readonly sslcommerzFailUrl: string;
  readonly sslcommerzCancelUrl: string;
}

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

function parseNodeEnv(value: string | undefined): string {
  return value?.trim() || DEFAULT_NODE_ENV;
}

function isProductionEnvironment(nodeEnv: string): boolean {
  return nodeEnv.trim().toLowerCase() === "production";
}

function parseHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

function isLocalhostHostname(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");

  return (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "::1" ||
    normalized === "0:0:0:0:0:0:0:1" ||
    normalized === "::ffff:7f00:1" ||
    normalized === "0.0.0.0" ||
    normalized === "::" ||
    normalized.startsWith("::ffff:127.") ||
    LOCALHOST_IPV4_PATTERN.test(normalized)
  );
}

function validateConfiguredUrl(
  name: string,
  value: string,
  nodeEnv: string
): URL {
  if (!value) {
    throw new Error(`${name} is required in the environment.`);
  }

  const url = parseHttpUrl(value);
  if (!url) {
    throw new Error(`${name} must be a valid HTTP or HTTPS URL.`);
  }

  if (isProductionEnvironment(nodeEnv)) {
    if (isLocalhostHostname(url.hostname)) {
      throw new Error(`${name} must not use localhost in production.`);
    }

    if (url.protocol !== "https:") {
      throw new Error(`${name} must use HTTPS in production.`);
    }
  }

  return url;
}

function validateClientOrigin(origin: string, nodeEnv: string): void {
  const url = validateConfiguredUrl("CLIENT_URL", origin, nodeEnv);

  if (
    url.pathname !== "/" ||
    url.search.length > 0 ||
    url.hash.length > 0 ||
    url.username.length > 0 ||
    url.password.length > 0
  ) {
    throw new Error(
      "CLIENT_URL entries must be origins without paths, queries, fragments, or credentials."
    );
  }
}

export function createEnv(
  source: NodeJS.ProcessEnv = process.env
): ServerEnvironment {
  const nodeEnv = parseNodeEnv(source.NODE_ENV);
  const configuredClientOrigins = parseOrigins(source.CLIENT_URL);
  const clientOrigins =
    configuredClientOrigins.length > 0
      ? configuredClientOrigins
      : isProductionEnvironment(nodeEnv)
        ? []
        : [...DEFAULT_DEVELOPMENT_CLIENT_ORIGINS];

  return {
    nodeEnv,
    port: parsePort(source.PORT),
    clientOrigins,
    betterAuthUrl: source.BETTER_AUTH_URL?.trim() ?? "",
    sslcommerzSuccessUrl: source.SSLCOMMERZ_SUCCESS_URL?.trim() ?? "",
    sslcommerzFailUrl: source.SSLCOMMERZ_FAIL_URL?.trim() ?? "",
    sslcommerzCancelUrl: source.SSLCOMMERZ_CANCEL_URL?.trim() ?? "",
  };
}

export const env = createEnv(process.env);

export function validateEnvironment(
  source: NodeJS.ProcessEnv = process.env
): void {
  const config = createEnv(source);
  const mongodbUrl = source.MONGODB_URL;

  if (!mongodbUrl || mongodbUrl.trim().length === 0) {
    throw new Error("MONGODB_URL is required in the environment.");
  }

  if (!config.betterAuthUrl) {
    throw new Error("BETTER_AUTH_URL is required in the environment.");
  }

  if (!parseHttpUrl(config.betterAuthUrl)) {
    throw new Error("BETTER_AUTH_URL must be a valid HTTP or HTTPS URL.");
  }

  if (config.clientOrigins.length === 0) {
    throw new Error("CLIENT_URL is required in the environment.");
  }

  for (const origin of config.clientOrigins) {
    validateClientOrigin(origin, config.nodeEnv);
  }

  const sslcommerzCallbackUrls = [
    ["SSLCOMMERZ_SUCCESS_URL", config.sslcommerzSuccessUrl],
    ["SSLCOMMERZ_FAIL_URL", config.sslcommerzFailUrl],
    ["SSLCOMMERZ_CANCEL_URL", config.sslcommerzCancelUrl],
  ] as const;

  for (const [name, url] of sslcommerzCallbackUrls) {
    validateConfiguredUrl(name, url, config.nodeEnv);
  }
}
