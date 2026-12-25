import cors, { type CorsOptions } from "cors";
import express, {
  type Express,
  type RequestHandler,
} from "express";
import { connectDatabase } from "./config/database.js";
import { env, validateEnvironment } from "./config/env.js";
import { redactSensitiveValues } from "./config/redact.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { apiRouter } from "./routes/index.js";

type CorsError = Error & { status?: number };

export interface CreateAppOptions {
  prepareApiRequest?: RequestHandler;
}

const PAYMENT_CALLBACK_PATHS = new Set([
  "/api/payments/success",
  "/api/payments/fail",
  "/api/payments/cancel",
]);

function createCorsOptions(): CorsOptions {
  return {
    origin(origin, callback) {
      if (!origin || env.clientOrigins.includes(origin.replace(/\/+$/, ""))) {
        callback(null, true);
        return;
      }

      const error: CorsError = new Error("Origin is not allowed by CORS.");
      error.status = 403;
      callback(error);
    },
    credentials: true,
  };
}

function isPaymentCallbackRequest(method: string | undefined, path: string): boolean {
  if (method?.toUpperCase() !== "POST") {
    return false;
  }

  return PAYMENT_CALLBACK_PATHS.has(path.replace(/\/+$/, "") || "/");
}

function createCorsMiddleware(): RequestHandler {
  const corsMiddleware = cors(createCorsOptions());

  return (req, res, next) => {
    // SSLCommerz redirects the browser back with a POST form submission to
    // these public callback endpoints. That navigation carries the gateway's
    // Origin header, but it is not a browser CORS API request. Callback
    // authenticity is enforced by payment validation, not CORS.
    if (isPaymentCallbackRequest(req.method, req.path)) {
      next();
      return;
    }

    corsMiddleware(req, res, next);
  };
}

export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(createCorsMiddleware());
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  app.get("/api/health", (_req, res) => {
    res.status(200).json({
      status: "ok",
      service: "KrishiHaat API",
    });
  });

  if (options.prepareApiRequest) {
    app.use("/api", options.prepareApiRequest);
  }

  app.use("/api", apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

let serverlessInitialization: Promise<void> | null = null;

function initializeServerlessRuntime(): Promise<void> {
  if (!serverlessInitialization) {
    serverlessInitialization = (async () => {
      try {
        validateEnvironment();
        await connectDatabase();
      } catch (error) {
        serverlessInitialization = null;
        console.error("KrishiHaat server initialization failed.");

        if (error instanceof Error) {
          console.error(
            redactSensitiveValues(`${error.name}: ${error.message}`)
          );
        }

        throw error;
      }
    })();
  }

  return serverlessInitialization;
}

// Vercel's Express preset wraps the default export of src/app.ts as a
// serverless function. Validate configuration and connect to MongoDB lazily
// on the first API request so cold starts share one cached connection.
const serverlessApp = createApp({
  prepareApiRequest: (_req, _res, next) => {
    initializeServerlessRuntime().then(
      () => next(),
      (error: unknown) => next(error)
    );
  },
});

export default serverlessApp;
