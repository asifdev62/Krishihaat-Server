import type { Request } from "express";
import type { AuthContext, RequestUser } from "./auth.js";

type RequestWithAuth = Request & {
  auth?: AuthContext;
  user?: RequestUser;
};

export function getRequestAuth(req: Request): AuthContext | undefined {
  return (req as RequestWithAuth).auth;
}

export function setRequestAuth(req: Request, auth: AuthContext): void {
  (req as RequestWithAuth).auth = auth;
}

export function getRequestUser(req: Request): RequestUser | undefined {
  return (req as RequestWithAuth).user;
}

export function setRequestUser(req: Request, user: RequestUser): void {
  (req as RequestWithAuth).user = user;
}
