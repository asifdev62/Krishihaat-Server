import type { Server } from "node:http";
import type { Express } from "express";
import { createApp } from "./app.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { env, validateEnvironment } from "./config/env.js";

const SENSITIVE_ENV_NAME_PATTERN =
  /(SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|MONGODB_URL|DATABASE_URL|STORE_ID)/i;

function redactSensitiveValues(text: string): string {
  let redacted = text;

  for (const [name, value] of Object.entries(process.env)) {
    if (
      !value ||
      value.length < 4 ||
      !SENSITIVE_ENV_NAME_PATTERN.test(name)
    ) {
      continue;
    }

    redacted = redacted.split(value).join("[REDACTED]");

    if (name === "MONGODB_URL") {
      try {
        const url = new URL(value);
        for (const credential of [url.username, url.password]) {
          if (credential.length >= 3) {
            redacted = redacted.split(credential).join("[REDACTED]");
          }
        }
      } catch {
        // The full value was already redacted above.
      }
    }
  }

  return redacted;
}

function logStartupFailure(error: unknown): void {
  const errorName = error instanceof Error ? error.name : "UnknownError";
  const isProduction =
    (process.env.NODE_ENV ?? "").trim().toLowerCase() === "production";

  console.error(`KrishiHaat server failed to start (${errorName}).`);

  if (error instanceof Error) {
    console.error(
      redactSensitiveValues(`${error.name}: ${error.message}`)
    );

    if (!isProduction && error.stack) {
      console.error(redactSensitiveValues(error.stack));
    }
  }
}

function startHttpServer(app: Express): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = app.listen(env.port, () => {
      console.log("KrishiHaat server is listening.");
      resolve(server);
    });

    server.once("error", (error) => {
      reject(error);
    });
  });
}

function registerShutdownHandlers(server: Server): void {
  let isShuttingDown = false;

  const shutdown = (signal: NodeJS.Signals): void => {
    if (isShuttingDown) {
      return;
    }

    isShuttingDown = true;
    console.log(`${signal} received. Shutting down gracefully.`);

    server.close((closeError) => {
      if (closeError) {
        console.error("HTTP server failed to close cleanly.");
      }

      disconnectDatabase()
        .then(() => {
          process.exit(closeError ? 1 : 0);
        })
        .catch(() => {
          process.exit(1);
        });
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

async function bootstrap(): Promise<void> {
  validateEnvironment();
  await connectDatabase();

  try {
    const app = createApp();
    const server = await startHttpServer(app);
    registerShutdownHandlers(server);
  } catch (error) {
    await disconnectDatabase().catch(() => undefined);
    throw error;
  }
}

bootstrap().catch((error: unknown) => {
  logStartupFailure(error);
  process.exit(1);
});
