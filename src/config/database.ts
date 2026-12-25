import mongoose from "mongoose";

let connectionPromise: Promise<void> | null = null;

export async function connectDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 1) {
    return;
  }

  if (!connectionPromise) {
    const mongodbUrl = process.env.MONGODB_URL;

    if (!mongodbUrl || mongodbUrl.trim().length === 0) {
      throw new Error("MONGODB_URL is required in the environment.");
    }

    connectionPromise = mongoose
      .connect(mongodbUrl)
      .then(() => {
        console.log("MongoDB connected successfully.");
      })
      .catch((error: unknown) => {
        connectionPromise = null;
        console.error("MongoDB connection failed.");
        throw error;
      });
  }

  await connectionPromise;
}

export async function disconnectDatabase(): Promise<void> {
  connectionPromise = null;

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
