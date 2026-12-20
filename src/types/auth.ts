import type { UserRole } from "../modules/user/user.model.js";

export interface AuthContext {
  userId: string;
  role: UserRole;
  isVerified: boolean;
}
