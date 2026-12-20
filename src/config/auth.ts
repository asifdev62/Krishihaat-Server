import { createRemoteJWKSet, jwtVerify, type RemoteJWKSet } from "jose";
import { env } from "./env.js";

const JWKS_PATH = "/api/auth/jwks";
const ALLOWED_JWT_ALGORITHM = "EdDSA" as const;

export const authConfig = {
  issuer: env.betterAuthUrl,
  audience: env.betterAuthUrl,
  allowedAlgorithm: ALLOWED_JWT_ALGORITHM,
} as const;

let remoteJwks: RemoteJWKSet | undefined;

function getRemoteJwks(): RemoteJWKSet {
  if (remoteJwks) {
    return remoteJwks;
  }

  const baseUrl = env.betterAuthUrl.replace(/\/+$/, "");

  if (!baseUrl) {
    throw new Error("BETTER_AUTH_URL is required for JWT verification.");
  }

  let jwksUrl: URL;

  try {
    jwksUrl = new URL(`${baseUrl}${JWKS_PATH}`);
  } catch {
    throw new Error("BETTER_AUTH_URL must be a valid URL for JWT verification.");
  }

  remoteJwks = createRemoteJWKSet(jwksUrl, {
    timeoutDuration: 5_000,
    cooldownDuration: 30_000,
    cacheMaxAge: 10 * 60_000,
  });

  return remoteJwks;
}

export async function verifyAccessToken(token: string): Promise<string> {
  const { payload } = await jwtVerify(token, getRemoteJwks(), {
    issuer: authConfig.issuer,
    audience: authConfig.audience,
    algorithms: [authConfig.allowedAlgorithm],
    requiredClaims: ["sub", "exp"],
  });

  if (typeof payload.sub !== "string" || payload.sub.length === 0) {
    throw new Error("JWT subject claim is invalid.");
  }

  return payload.sub;
}
