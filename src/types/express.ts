import type { Request } from "express";
import type { AuthContext } from "./auth.js";

type RequestWithAuth = Request & { auth?: AuthContext };

export function getRequestAuth(req: Request): AuthContext | undefined {
  return (req as RequestWithAuth).auth;
}

export function setRequestAuth(req: Request, auth: AuthContext): void {
  (req as RequestWithAuth).auth = auth;
}
