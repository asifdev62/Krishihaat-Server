import type { NextFunction, Request, Response } from "express";
import type { UserRole } from "./user.model.js";
import {
  UserServiceError,
  isUserRole,
  listUsersForAdmin,
  verifyOperatorById,
  type ListUsersFilters,
  type UserServiceErrorCode,
} from "./user.service.js";
import { getRequestAuth } from "../../types/express.js";

const USER_ERROR_STATUS: Record<UserServiceErrorCode, number> = {
  USER_INVALID_ID: 400,
  USER_NOT_FOUND: 404,
  USER_NOT_OPERATOR: 400,
  USER_SELF_MODIFICATION_FORBIDDEN: 403,
  USER_VALIDATION_ERROR: 400,
};

class UserHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "UserHttpError";
    this.status = status;
  }
}

function toHttpError(error: unknown): UserHttpError {
  if (error instanceof UserHttpError) {
    return error;
  }

  if (error instanceof UserServiceError) {
    const status = USER_ERROR_STATUS[error.code] ?? 500;
    const message =
      status >= 500 ? "Internal server error." : error.message;

    return new UserHttpError(status, message);
  }

  // Never expose raw database errors, stack traces, or internal details.
  return new UserHttpError(500, "Internal server error.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRoleFilter(value: unknown): UserRole | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new UserHttpError(
      400,
      "Query parameter 'role' must be one of: user, operator, admin."
    );
  }

  const role = value.trim();

  if (!isUserRole(role)) {
    throw new UserHttpError(
      400,
      "Query parameter 'role' must be one of: user, operator, admin."
    );
  }

  return role;
}

function parseIsVerifiedFilter(value: unknown): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new UserHttpError(
      400,
      "Query parameter 'isVerified' must be either 'true' or 'false'."
    );
  }

  const normalized = value.trim().toLowerCase();

  if (normalized === "true") {
    return true;
  }

  if (normalized === "false") {
    return false;
  }

  throw new UserHttpError(
    400,
    "Query parameter 'isVerified' must be either 'true' or 'false'."
  );
}

function getUserIdParam(req: Request): string {
  const id = req.params.id;

  if (typeof id !== "string") {
    throw new UserHttpError(400, "Invalid user ID.");
  }

  return id;
}

function parseVerificationBody(body: unknown): boolean {
  if (!isRecord(body)) {
    throw new UserHttpError(
      400,
      "Request body must contain only the boolean field 'isVerified'."
    );
  }

  const keys = Object.keys(body);

  if (keys.length !== 1 || keys[0] !== "isVerified") {
    throw new UserHttpError(
      400,
      "Only the boolean field 'isVerified' is allowed."
    );
  }

  const { isVerified } = body;

  if (typeof isVerified !== "boolean") {
    throw new UserHttpError(
      400,
      "Field 'isVerified' must be a boolean."
    );
  }

  return isVerified;
}

export async function getAllUsers(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const filters: ListUsersFilters = {
      role: parseRoleFilter(req.query.role),
      isVerified: parseIsVerifiedFilter(req.query.isVerified),
    };

    const users = await listUsersForAdmin(filters);

    res.status(200).json({
      success: true,
      message: "Users retrieved successfully.",
      data: users,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}

export async function verifyOperator(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const auth = getRequestAuth(req);

    if (!auth) {
      throw new UserHttpError(401, "Authentication is required.");
    }

    const userId = getUserIdParam(req);
    const isVerified = parseVerificationBody(req.body);
    const user = await verifyOperatorById(userId, isVerified, auth.userId);

    res.status(200).json({
      success: true,
      message: "Operator verification status updated successfully.",
      data: user,
    });
  } catch (error) {
    next(toHttpError(error));
  }
}
