import type { UserRole } from "../modules/user/user.model.js";

export interface AuthContext {
  userId: string;
  email: string;
  role: UserRole;
  isVerified: boolean;
}

/** Normalized request user populated by verifyToken middleware. */
export interface RequestUser {
  id: string;
  email: string;
  role: UserRole;
  isVerified: boolean;
}
