import type { Request, RequestHandler, Response } from "express";
import type { UserRole } from "../modules/user/user.model.js";
import { getRequestAuth, getRequestUser } from "../types/express.js";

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

type RoleState = {
  role: UserRole;
  isVerified: boolean;
};

function getRoleState(req: Request): RoleState | null {
  const user = getRequestUser(req);

  if (user) {
    return { role: user.role, isVerified: user.isVerified };
  }

  const auth = getRequestAuth(req);

  if (auth) {
    return { role: auth.role, isVerified: auth.isVerified };
  }

  return null;
}

export function requireRole(
  ...allowedRoles: [UserRole, ...UserRole[]]
): RequestHandler {
  const allowedRoleSet = new Set<UserRole>(allowedRoles);

  return (req, res, next) => {
    const state = getRoleState(req);

    if (!state) {
      sendUnauthorized(res);
      return;
    }

    if (!allowedRoleSet.has(state.role)) {
      sendForbidden(res);
      return;
    }

    next();
  };
}

export function requireVerifiedOperator(): RequestHandler {
  return (req, res, next) => {
    const state = getRoleState(req);

    if (!state) {
      sendUnauthorized(res);
      return;
    }

    if (state.role !== "operator" || state.isVerified !== true) {
      sendForbidden(res);
      return;
    }

    next();
  };
}

// Requirement-named role middleware exports. verifyToken loads the fresh role
// and verification state from MongoDB and attaches req.user, so a stale token
// cannot elevate access after a role change.
export const verifyUser: RequestHandler = requireRole("user");
export const verifyAdmin: RequestHandler = requireRole("admin");
export const verifyOperator: RequestHandler = requireVerifiedOperator();
