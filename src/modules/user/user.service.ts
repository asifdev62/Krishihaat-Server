import type { Types } from "mongoose";
import { USER_ROLES, UserModel, type UserRole } from "./user.model.js";

export interface AuthenticatedUser {
  userId: string;
  role: UserRole;
  isVerified: boolean;
}

interface UserAuthRecord {
  role?: unknown;
  isVerified?: unknown;
}

function isUserRole(value: unknown): value is UserRole {
  return (
    typeof value === "string" &&
    (USER_ROLES as readonly string[]).includes(value)
  );
}

export async function findAuthenticatedUserById(
  userId: Types.ObjectId
): Promise<AuthenticatedUser | null> {
  const user = await UserModel.findById(userId)
    .select({ _id: 1, role: 1, isVerified: 1 })
    .lean<UserAuthRecord | null>();

  if (!user) {
    return null;
  }

  return {
    userId: userId.toHexString(),
    role: isUserRole(user.role) ? user.role : "user",
    isVerified: user.isVerified === true,
  };
}
