import type { NextFunction, Request, Response } from "express";

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({
    success: false,
    message: "Route not found.",
  });
}

export function errorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  if (res.headersSent) {
    next(error);
    return;
  }

  const status =
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number" &&
    error.status >= 400 &&
    error.status < 600
      ? error.status
      : 500;

  const message =
    status >= 500
      ? "Internal server error."
      : error instanceof Error
        ? error.message
        : "Request failed.";

  if (status >= 500) {
    console.error("An unexpected request error occurred.");
  }

  res.status(status).json({
    success: false,
    message,
  });
}
