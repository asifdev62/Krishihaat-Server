import { Types, type QueryFilter } from "mongoose";
import {
  USER_ROLES,
  UserModel,
  type User,
  type UserRole,
} from "./user.model.js";

export interface AuthenticatedUser {
  userId: string;
  email: string;
  role: UserRole;
  isVerified: boolean;
}

export type UserServiceErrorCode =
  | "USER_INVALID_ID"
  | "USER_NOT_FOUND"
  | "USER_NOT_OPERATOR"
  | "USER_SELF_MODIFICATION_FORBIDDEN"
  | "USER_VALIDATION_ERROR";

export class UserServiceError extends Error {
  readonly code: UserServiceErrorCode;

  constructor(code: UserServiceErrorCode, message: string) {
    super(message);
    this.name = "UserServiceError";
    this.code = code;
  }
}

export interface AdminUserSummary {
  _id: string;
  name: string | null;
  email: string | null;
  image: string | null;
  district: string | null;
  role: UserRole;
  isVerified: boolean;
  createdAt: Date | null;
}

export interface ListUsersFilters {
  role?: UserRole;
  isVerified?: boolean;
}

interface UserAuthRecord {
  email?: unknown;
  role?: unknown;
  isVerified?: unknown;
}

interface AdminUserRecord {
  _id: Types.ObjectId;
  name?: unknown;
  email?: unknown;
  image?: unknown;
  district?: unknown;
  role?: unknown;
  isVerified?: unknown;
  createdAt?: unknown;
}

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const SAFE_USER_SELECTION = {
  _id: 1,
  name: 1,
  email: 1,
  image: 1,
  district: 1,
  role: 1,
  isVerified: 1,
  createdAt: 1,
} as const;

export function isUserRole(value: unknown): value is UserRole {
  return (
    typeof value === "string" &&
    (USER_ROLES as readonly string[]).includes(value)
  );
}

function parseUserId(value: unknown): Types.ObjectId {
  if (
    typeof value !== "string" ||
    !OBJECT_ID_PATTERN.test(value) ||
    !Types.ObjectId.isValid(value)
  ) {
    throw new UserServiceError("USER_INVALID_ID", "Invalid user ID.");
  }

  return new Types.ObjectId(value);
}

function toNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function toNullableDate(value: unknown): Date | null {
  return value instanceof Date ? value : null;
}

function toAdminUserSummary(user: AdminUserRecord): AdminUserSummary {
  return {
    _id: user._id.toHexString(),
    name: toNullableString(user.name),
    email: toNullableString(user.email),
    image: toNullableString(user.image),
    district: toNullableString(user.district),
    role: isUserRole(user.role) ? user.role : "user",
    isVerified: user.isVerified === true,
    createdAt: toNullableDate(user.createdAt),
  };
}

export async function findAuthenticatedUserById(
  userId: Types.ObjectId
): Promise<AuthenticatedUser | null> {
  const user = await UserModel.findById(userId)
    .select({ _id: 1, email: 1, role: 1, isVerified: 1 })
    .lean<UserAuthRecord | null>();

  if (!user) {
    return null;
  }

  return {
    userId: userId.toHexString(),
    email: toNullableString(user.email) ?? "",
    role: isUserRole(user.role) ? user.role : "user",
    isVerified: user.isVerified === true,
  };
}

export async function listUsersForAdmin(
  filters: ListUsersFilters = {}
): Promise<AdminUserSummary[]> {
  const query: QueryFilter<User> = {};

  if (filters.role !== undefined) {
    if (filters.role === "user") {
      query.$or = [
        { role: "user" },
        { role: { $nin: [...USER_ROLES] } },
      ];
    } else {
      query.role = filters.role;
    }
  }

  if (filters.isVerified !== undefined) {
    query.isVerified = filters.isVerified ? true : { $ne: true };
  }

  const users = await UserModel.find(query)
    .select(SAFE_USER_SELECTION)
    .sort({ createdAt: -1, _id: -1 })
    .lean<AdminUserRecord[]>();

  return users.map(toAdminUserSummary);
}

export async function verifyOperatorById(
  userIdValue: unknown,
  isVerified: unknown,
  requestingAdminId?: string
): Promise<AdminUserSummary> {
  const userId = parseUserId(userIdValue);

  if (
    requestingAdminId !== undefined &&
    userId.toHexString() === requestingAdminId.toLowerCase()
  ) {
    throw new UserServiceError(
      "USER_SELF_MODIFICATION_FORBIDDEN",
      "Admins cannot modify their own verification status."
    );
  }

  if (typeof isVerified !== "boolean") {
    throw new UserServiceError(
      "USER_VALIDATION_ERROR",
      "Field 'isVerified' must be a boolean."
    );
  }

  const existing = await UserModel.findById(userId)
    .select({ _id: 1, role: 1 })
    .lean<{ _id: Types.ObjectId; role?: unknown } | null>();

  if (!existing) {
    throw new UserServiceError("USER_NOT_FOUND", "User not found.");
  }

  if (existing.role !== "operator") {
    throw new UserServiceError(
      "USER_NOT_OPERATOR",
      "Only operator accounts can be verified."
    );
  }

  // The role condition in the update filter prevents a concurrent role change
  // from allowing verification of a non-operator account.
  const updated = await UserModel.findOneAndUpdate(
    { _id: userId, role: "operator" },
    { $set: { isVerified } },
    { new: true, runValidators: true }
  )
    .select(SAFE_USER_SELECTION)
    .lean<AdminUserRecord | null>();

  if (!updated) {
    const current = await UserModel.findById(userId)
      .select({ _id: 1 })
      .lean<{ _id: Types.ObjectId } | null>();

    if (!current) {
      throw new UserServiceError("USER_NOT_FOUND", "User not found.");
    }

    throw new UserServiceError(
      "USER_NOT_OPERATOR",
      "Only operator accounts can be verified."
    );
  }

  return toAdminUserSummary(updated);
}
