import { Schema, model, type Model, type Types } from "mongoose";

export const USER_ROLES = ["user", "operator", "admin"] as const;

export type UserRole = (typeof USER_ROLES)[number];

export interface User {
  _id: Types.ObjectId;
  name?: string;
  email?: string;
  emailVerified?: boolean;
  image?: string | null;
  district?: string | null;
  role?: UserRole | null;
  isVerified?: boolean | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const userSchema = new Schema<User>(
  {
    name: {
      type: String,
    },
    email: {
      type: String,
    },
    emailVerified: {
      type: Boolean,
    },
    image: {
      type: String,
      default: null,
    },
    role: {
      type: String,
      enum: USER_ROLES,
      default: "user",
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    createdAt: {
      type: Date,
    },
    updatedAt: {
      type: Date,
    },
  },
  {
    collection: "user",
    strict: false,
    versionKey: false,
    timestamps: false,
    autoCreate: false,
    autoIndex: false,
  }
);

export const UserModel: Model<User> = model<User>("User", userSchema, "user");
