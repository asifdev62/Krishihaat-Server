import type { Request, RequestHandler, Response } from "express";
import { consumeAiRequest } from "./ai.rate-limit.js";
import { getRequestAuth } from "../../types/express.js";
import {
  AiServiceError,
  generateAssistantReply,
  validateAssistantInput,
  type AssistantReply,
  type AssistantRequestInput,
  type AiServiceErrorCode,
} from "./ai.service.js";

const AI_ERROR_STATUS: Record<AiServiceErrorCode, number> = {
  AI_INVALID_INPUT: 400,
  AI_AUTH_REQUIRED: 401,
  AI_RATE_LIMITED: 429,
  AI_PROVIDER_RATE_LIMITED: 429,
  AI_MISSING_API_KEY: 503,
  AI_CONFIGURATION_ERROR: 503,
  AI_PROVIDER_UNAVAILABLE: 503,
  AI_PROVIDER_ERROR: 502,
  AI_EMPTY_RESPONSE: 502,
  AI_DATABASE_ERROR: 500,
};

class AiHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AiHttpError";
    this.status = status;
    this.code = code;
  }
}

function toHttpError(error: unknown): AiHttpError {
  if (error instanceof AiHttpError) {
    return error;
  }

  if (error instanceof AiServiceError) {
    const status = AI_ERROR_STATUS[error.code] ?? 500;
    const message = status >= 500 && error.code === "AI_DATABASE_ERROR"
      ? "Internal server error."
      : error.message;

    return new AiHttpError(status, error.code, message);
  }

  // Never expose raw provider responses, SDK details, or stack traces.
  return new AiHttpError(500, "AI_INTERNAL_ERROR", "Internal server error.");
}

export interface AssistantControllerDependencies {
  generateReply?: (input: AssistantRequestInput) => Promise<AssistantReply>;
  consumeRequest?: (userId: string) => void;
}

export function createAssistantHandler(
  dependencies: AssistantControllerDependencies = {}
): RequestHandler {
  const generateReply = dependencies.generateReply ?? generateAssistantReply;
  const consumeRequest = dependencies.consumeRequest ?? consumeAiRequest;

  return async (req: Request, res: Response): Promise<void> => {
    try {
      const auth = getRequestAuth(req);

      if (!auth) {
        throw new AiHttpError(
          401,
          "AI_AUTH_REQUIRED",
          "Authentication is required."
        );
      }

      if (auth.role !== "user") {
        throw new AiHttpError(
          403,
          "AI_FORBIDDEN",
          "The Harvest Assistant is available to buyer accounts only."
        );
      }

      const input = validateAssistantInput(req.body);
      consumeRequest(auth.userId);

      const result = await generateReply(input);

      res.status(200).json({
        success: true,
        message: "Assistant reply generated successfully.",
        data: result,
      });
    } catch (error) {
      const httpError = toHttpError(error);
      res.status(httpError.status).json({
        success: false,
        code: httpError.code,
        message: httpError.message,
      });
    }
  };
}

export const handleAssistant = createAssistantHandler();
