import type { Server } from "node:http";
import type { Express } from "express";
import { createApp } from "./app.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { env, validateEnvironment } from "./config/env.js";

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
  const errorName = error instanceof Error ? error.name : "UnknownError";
  console.error(`KrishiHaat server failed to start (${errorName}).`);
  process.exit(1);
});
