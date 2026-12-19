import cors, { type CorsOptions } from "cors";
import express, { type Express } from "express";
import { env } from "./config/env.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { apiRouter } from "./routes/index.js";

type CorsError = Error & { status?: number };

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

export function createApp(): Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(cors(createCorsOptions()));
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
