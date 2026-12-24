import cors, { type CorsOptions } from "cors";
import express, { type Express, type RequestHandler } from "express";
import { env } from "./config/env.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { apiRouter } from "./routes/index.js";

type CorsError = Error & { status?: number };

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

export function createApp(): Express {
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

  app.use("/api", apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
