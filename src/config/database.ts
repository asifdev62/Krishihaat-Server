import mongoose from "mongoose";

export async function connectDatabase(): Promise<void> {
  const mongodbUrl = process.env.MONGODB_URL;

  if (!mongodbUrl || mongodbUrl.trim().length === 0) {
    throw new Error("MONGODB_URL is required in the environment.");
  }

  try {
    await mongoose.connect(mongodbUrl);
    console.log("MongoDB connected successfully.");
  } catch (error) {
    console.error("MongoDB connection failed.");
    throw error;
  }
}

export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 0) {
    return;
  }

  try {
    await mongoose.disconnect();
    console.log("MongoDB disconnected.");
  } catch (error) {
    console.error("MongoDB disconnect failed.");
    throw error;
  }
}
