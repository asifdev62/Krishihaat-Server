import type { RequestHandler, Response } from "express";
import type { UserRole } from "../modules/user/user.model.js";
import { getRequestAuth } from "../types/express.js";

function sendUnauthorized(res: Response): void {
  res.status(401).json({
    success: false,
    message: "Authentication is required.",
  });
}

function sendForbidden(res: Response): void {
  res.status(403).json({
    success: false,
    message: "You do not have permission to access this resource.",
  });
}

export function requireRole(
  ...allowedRoles: [UserRole, ...UserRole[]]
): RequestHandler {
  const allowedRoleSet = new Set<UserRole>(allowedRoles);

  return (req, res, next) => {
    const auth = getRequestAuth(req);

    if (!auth) {
      sendUnauthorized(res);
      return;
    }

    if (!allowedRoleSet.has(auth.role)) {
      sendForbidden(res);
      return;
    }

    next();
  };
}

export function requireVerifiedOperator(): RequestHandler {
  return (req, res, next) => {
    const auth = getRequestAuth(req);

    if (!auth) {
      sendUnauthorized(res);
      return;
    }

    if (auth.role !== "operator" || auth.isVerified !== true) {
      sendForbidden(res);
      return;
    }

    next();
  };
}
