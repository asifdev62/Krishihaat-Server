import { GoogleGenAI, type Content } from "@google/genai";
import { BatchModel } from "../batch/batch.model.js";
import {
  buildHarvestAssistantSystemInstruction,
  type CompactBatchContext,
} from "./ai.prompt.js";

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
export const AI_MAX_MESSAGE_LENGTH = 1_000;
export const AI_MAX_HISTORY_MESSAGES = 10;
export const AI_MAX_HISTORY_ITEM_LENGTH = 2_000;
export const AI_MAX_HISTORY_TOTAL_LENGTH = 6_000;
export const AI_BATCH_CONTEXT_LIMIT = 30;
export const AI_GEMINI_TIMEOUT_MS = 20_000;

export type AiServiceErrorCode =
  | "AI_INVALID_INPUT"
  | "AI_AUTH_REQUIRED"
  | "AI_RATE_LIMITED"
  | "AI_PROVIDER_RATE_LIMITED"
  | "AI_MISSING_API_KEY"
  | "AI_CONFIGURATION_ERROR"
  | "AI_PROVIDER_UNAVAILABLE"
  | "AI_PROVIDER_ERROR"
  | "AI_EMPTY_RESPONSE"
  | "AI_DATABASE_ERROR";

export class AiServiceError extends Error {
  readonly code: AiServiceErrorCode;

  constructor(code: AiServiceErrorCode, message: string) {
    super(message);
    this.name = "AiServiceError";
    this.code = code;
  }
}

export type AssistantHistoryRole = "user" | "assistant";

export interface AssistantHistoryMessage {
  role: AssistantHistoryRole;
  content: string;
}

export interface AssistantRequestInput {
  message: string;
  history: AssistantHistoryMessage[];
}

export interface AssistantReply {
  reply: string;
  batchCount: number;
}

export interface GeminiConfig {
  apiKey: string;
  model: string;
}

export interface GeminiGenerationInput {
  apiKey: string;
  model: string;
  systemInstruction: string;
  contents: Content[];
}

export type GeminiTextGenerator = (
  input: GeminiGenerationInput
) => Promise<string>;

export interface AiServiceDependencies {
  generateContent?: GeminiTextGenerator;
  now?: () => Date;
}

interface AiBatchRecord {
  _id: unknown;
  title?: unknown;
  cropName?: unknown;
  category?: unknown;
  district?: unknown;
  farmName?: unknown;
  pricePerKg?: unknown;
  availableKg?: unknown;
  minOrderKg?: unknown;
  deliveryCharge?: unknown;
  harvestDate?: unknown;
}

export const AI_BATCH_SELECTION = {
  _id: 1,
  title: 1,
  cropName: 1,
  category: 1,
  district: 1,
  farmName: 1,
  pricePerKg: 1,
  availableKg: 1,
  minOrderKg: 1,
  deliveryCharge: 1,
  harvestDate: 1,
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getFiniteNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function getTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function toIsoDateString(value: unknown): string | null {
  const date =
    value instanceof Date
      ? value
      : typeof value === "string"
        ? new Date(value)
        : null;

  if (!date || Number.isNaN(date.getTime())) {
    return null;
  }

  return date.toISOString();
}

function invalidInput(message: string): AiServiceError {
  return new AiServiceError("AI_INVALID_INPUT", message);
}

export function validateAssistantInput(input: unknown): AssistantRequestInput {
  if (!isRecord(input)) {
    throw invalidInput("Request body must be a JSON object.");
  }

  if (typeof input.message !== "string") {
    throw invalidInput("Field 'message' must be a non-empty string.");
  }

  const message = input.message.trim();

  if (message.length === 0) {
    throw invalidInput("Field 'message' is required.");
  }

  if (message.length > AI_MAX_MESSAGE_LENGTH) {
    throw invalidInput(
      `Message cannot exceed ${AI_MAX_MESSAGE_LENGTH} characters.`
    );
  }

  const rawHistory = input.history;
  const history: AssistantHistoryMessage[] = [];

  if (rawHistory !== undefined) {
    if (!Array.isArray(rawHistory)) {
      throw invalidInput("Field 'history' must be an array.");
    }

    if (rawHistory.length > AI_MAX_HISTORY_MESSAGES) {
      throw invalidInput(
        `Conversation history cannot exceed ${AI_MAX_HISTORY_MESSAGES} messages.`
      );
    }

    let totalHistoryLength = 0;

    for (const item of rawHistory) {
      if (!isRecord(item)) {
        throw invalidInput("Each history item must include a role and content.");
      }

      if (item.role !== "user" && item.role !== "assistant") {
        throw invalidInput(
          "History role must be either 'user' or 'assistant'."
        );
      }

      if (typeof item.content !== "string") {
        throw invalidInput("History content must be a non-empty string.");
      }

      const content = item.content.trim();

      if (content.length === 0) {
        throw invalidInput("History content must be a non-empty string.");
      }

      if (content.length > AI_MAX_HISTORY_ITEM_LENGTH) {
        throw invalidInput(
          `Each history message cannot exceed ${AI_MAX_HISTORY_ITEM_LENGTH} characters.`
        );
      }

      totalHistoryLength += content.length;
      if (totalHistoryLength > AI_MAX_HISTORY_TOTAL_LENGTH) {
        throw invalidInput(
          `Conversation history cannot exceed ${AI_MAX_HISTORY_TOTAL_LENGTH} characters in total.`
        );
      }

      history.push({ role: item.role, content });
    }
  }

  return { message, history };
}

export function getGeminiConfig(
  source: NodeJS.ProcessEnv = process.env
): GeminiConfig {
  const apiKey = source.GEMINI_API_KEY?.trim();

  if (!apiKey) {
    throw new AiServiceError(
      "AI_MISSING_API_KEY",
      "The AI assistant is not configured right now. Please try again later."
    );
  }

  const configuredModel = source.GEMINI_MODEL?.trim();
  const model = configuredModel || DEFAULT_GEMINI_MODEL;

  if (model.length > 200 || /\s/.test(model)) {
    throw new AiServiceError(
      "AI_CONFIGURATION_ERROR",
      "The AI assistant is not configured correctly right now. Please try again later."
    );
  }

  return { apiKey, model };
}

export async function loadAvailableBatchContext(
  now: Date = new Date()
): Promise<CompactBatchContext[]> {
  try {
    const records = await BatchModel.find({
      status: "open",
      availableKg: { $gt: 0 },
      harvestDate: { $gte: now },
    })
      .select(AI_BATCH_SELECTION)
      .sort({ harvestDate: 1, _id: 1 })
      .limit(AI_BATCH_CONTEXT_LIMIT)
      .lean<AiBatchRecord[]>();

    const batches: CompactBatchContext[] = [];

    for (const record of records) {
      const id = record._id === undefined ? "" : String(record._id);
      const title = getTrimmedString(record.title);
      const harvestDate = toIsoDateString(record.harvestDate);

      if (!id || !title || !harvestDate) {
        continue;
      }

      batches.push({
        id,
        title,
        crop: getTrimmedString(record.cropName),
        category: getTrimmedString(record.category),
        district: getTrimmedString(record.district),
        farmName: getTrimmedString(record.farmName),
        pricePerKg: getFiniteNumber(record.pricePerKg),
        availableKg: getFiniteNumber(record.availableKg),
        minOrderKg: getFiniteNumber(record.minOrderKg),
        deliveryCharge: getFiniteNumber(record.deliveryCharge),
        harvestDate,
      });
    }

    return batches;
  } catch (error) {
    if (error instanceof AiServiceError) {
      throw error;
    }

    throw new AiServiceError(
      "AI_DATABASE_ERROR",
      "The AI assistant couldn't load harvest data right now. Please try again shortly."
    );
  }
}

function getProviderErrorStatus(error: unknown): number | null {
  if (!isRecord(error) || !("status" in error)) {
    return null;
  }

  const status = error.status;

  if (typeof status === "number" && Number.isInteger(status)) {
    return status;
  }

  if (typeof status === "string" && status.trim().length > 0) {
    const parsed = Number(status);
    return Number.isInteger(parsed) ? parsed : null;
  }

  return null;
}

function getProviderErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (isRecord(error) && typeof error.message === "string") {
    return error.message;
  }

  return "";
}

export function mapGeminiProviderError(error: unknown): AiServiceError {
  if (error instanceof AiServiceError) {
    return error;
  }

  const status = getProviderErrorStatus(error);
  const providerMessage = getProviderErrorMessage(error);

  if (
    status === 400 &&
    /api[\s_-]*key/i.test(providerMessage)
  ) {
    return new AiServiceError(
      "AI_CONFIGURATION_ERROR",
      "The AI assistant is not configured correctly right now. Please try again later."
    );
  }

  if (status === 429) {
    return new AiServiceError(
      "AI_PROVIDER_RATE_LIMITED",
      "The AI assistant is receiving too many requests right now. Please wait a moment and try again."
    );
  }

  if (status === 401 || status === 403 || status === 404) {
    return new AiServiceError(
      "AI_CONFIGURATION_ERROR",
      "The AI assistant is not configured correctly right now. Please try again later."
    );
  }

  if (status !== null && status >= 500) {
    return new AiServiceError(
      "AI_PROVIDER_UNAVAILABLE",
      "The AI assistant is temporarily unavailable. Please try again shortly."
    );
  }

  if (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  ) {
    return new AiServiceError(
      "AI_PROVIDER_UNAVAILABLE",
      "The AI assistant took too long to respond. Please try again shortly."
    );
  }

  if (error instanceof TypeError) {
    return new AiServiceError(
      "AI_PROVIDER_UNAVAILABLE",
      "The AI assistant is temporarily unavailable. Please try again shortly."
    );
  }

  return new AiServiceError(
    "AI_PROVIDER_ERROR",
    "The AI assistant couldn't answer that request. Please try again."
  );
}

export async function generateGeminiContent(
  input: GeminiGenerationInput
): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AI_GEMINI_TIMEOUT_MS);
  timeout.unref();

  try {
    const ai = new GoogleGenAI({ apiKey: input.apiKey });
    const response = await ai.models.generateContent({
      model: input.model,
      contents: input.contents,
      config: {
        systemInstruction: input.systemInstruction,
        temperature: 0.3,
        maxOutputTokens: 700,
        abortSignal: controller.signal,
      },
    });

    const text = response.text;

    if (typeof text !== "string" || text.trim().length === 0) {
      throw new AiServiceError(
        "AI_EMPTY_RESPONSE",
        "The AI assistant couldn't produce a reply. Please try again."
      );
    }

    return text.trim();
  } catch (error) {
    throw mapGeminiProviderError(error);
  } finally {
    clearTimeout(timeout);
  }
}

function buildGeminiContents(
  input: AssistantRequestInput
): Content[] {
  const historyContents: Content[] = input.history.map((item) => ({
    role: item.role === "assistant" ? "model" : "user",
    parts: [{ text: item.content }],
  }));

  return [
    ...historyContents,
    {
      role: "user",
      parts: [{ text: input.message }],
    },
  ];
}

export async function generateAssistantReply(
  input: AssistantRequestInput,
  dependencies: AiServiceDependencies = {}
): Promise<AssistantReply> {
  const validatedInput = validateAssistantInput(input);
  const config = getGeminiConfig();
  const now = dependencies.now ? dependencies.now() : new Date();
  const batches = await loadAvailableBatchContext(now);
  const systemInstruction = buildHarvestAssistantSystemInstruction(batches);
  const contents = buildGeminiContents(validatedInput);
  const generator = dependencies.generateContent ?? generateGeminiContent;

  let replyText: string;

  try {
    replyText = await generator({
      apiKey: config.apiKey,
      model: config.model,
      systemInstruction,
      contents,
    });
  } catch (error) {
    throw mapGeminiProviderError(error);
  }

  const reply = typeof replyText === "string" ? replyText.trim() : "";

  if (reply.length === 0) {
    throw new AiServiceError(
      "AI_EMPTY_RESPONSE",
      "The AI assistant couldn't produce a reply. Please try again."
    );
  }

  return {
    reply,
    batchCount: batches.length,
  };
}
