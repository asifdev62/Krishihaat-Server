import type { NextFunction, Request, Response } from "express";
import { Types } from "mongoose";
import { verifyAccessToken } from "../config/auth.js";
import { findAuthenticatedUserById } from "../modules/user/user.service.js";
import { setRequestAuth, setRequestUser } from "../types/express.js";

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }

  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  return match ? match[1] : null;
}

function sendUnauthorized(res: Response): void {
  res.status(401).json({
    success: false,
    message: "Authentication failed.",
  });
}

export async function authenticate(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractBearerToken(req.headers.authorization);

  if (!token) {
    sendUnauthorized(res);
    return;
  }

  let subject: string;

  try {
    subject = await verifyAccessToken(token);
  } catch {
    sendUnauthorized(res);
    return;
  }

  if (!OBJECT_ID_PATTERN.test(subject) || !Types.ObjectId.isValid(subject)) {
    sendUnauthorized(res);
    return;
  }

  try {
    const user = await findAuthenticatedUserById(new Types.ObjectId(subject));

    if (!user) {
      sendUnauthorized(res);
      return;
    }

    setRequestAuth(req, user);
    setRequestUser(req, {
      id: user.userId,
      email: user.email,
      role: user.role,
      isVerified: user.isVerified,
    });
    next();
  } catch (error) {
    next(error);
  }
}

/**
 * Requirement-named JWT verification middleware.
 * Verifies the Bearer token, loads the fresh user record, and attaches
 * req.auth and req.user (id, email, role, isVerified).
 */
export const verifyToken = authenticate;
