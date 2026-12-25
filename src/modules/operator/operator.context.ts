import type { Request } from "express";
import { Types } from "mongoose";
import { UserModel } from "../user/user.model.js";
import { getRequestAuth } from "../../types/express.js";

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

export class OperatorContextError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "OperatorContextError";
    this.status = status;
  }
}

export interface VerifiedOperatorIdentity {
  userId: string;
  email: string;
  name?: string;
  farmName?: string;
}

interface OperatorDbRecord {
  _id: Types.ObjectId;
  name?: unknown;
  email?: unknown;
  role?: unknown;
  isVerified?: unknown;
  farmName?: unknown;
}

function getNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export async function resolveVerifiedOperator(
  req: Request
): Promise<VerifiedOperatorIdentity> {
  const auth = getRequestAuth(req);

  if (!auth) {
    throw new OperatorContextError(401, "Authentication is required.");
  }

  if (auth.role !== "operator" || auth.isVerified !== true) {
    throw new OperatorContextError(
      403,
      "Only verified operators can perform this action."
    );
  }

  if (
    !OBJECT_ID_PATTERN.test(auth.userId) ||
    !Types.ObjectId.isValid(auth.userId)
  ) {
    throw new OperatorContextError(401, "Authentication failed.");
  }

  const operator = await UserModel.findById(new Types.ObjectId(auth.userId))
    .select({
      _id: 1,
      name: 1,
      email: 1,
      role: 1,
      isVerified: 1,
      farmName: 1,
    })
    .lean<OperatorDbRecord | null>();

  if (!operator) {
    throw new OperatorContextError(401, "Authentication failed.");
  }

  if (operator.role !== "operator" || operator.isVerified !== true) {
    throw new OperatorContextError(
      403,
      "Only verified operators can perform this action."
    );
  }

  const email = getNonEmptyString(operator.email)?.toLowerCase();
  if (!email) {
    throw new OperatorContextError(
      400,
      "Operator account is missing a valid email address."
    );
  }

  return {
    userId: auth.userId,
    email,
    name: getNonEmptyString(operator.name),
    farmName: getNonEmptyString(operator.farmName),
  };
}
