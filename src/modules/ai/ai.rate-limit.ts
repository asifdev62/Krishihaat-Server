import { AiServiceError } from "./ai.service.js";

export const AI_RATE_LIMIT_MAX_REQUESTS = 10;
export const AI_RATE_LIMIT_WINDOW_MS = 60_000;

const MAX_TRACKED_USERS_BEFORE_CLEANUP = 1_000;

const requestBuckets = new Map<string, number[]>();

function pruneExpiredBuckets(nowMs: number): void {
  if (requestBuckets.size < MAX_TRACKED_USERS_BEFORE_CLEANUP) {
    return;
  }

  const cutoff = nowMs - AI_RATE_LIMIT_WINDOW_MS;

  for (const [userId, timestamps] of requestBuckets) {
    const recentTimestamps = timestamps.filter((timestamp) => timestamp > cutoff);

    if (recentTimestamps.length === 0) {
      requestBuckets.delete(userId);
    } else {
      requestBuckets.set(userId, recentTimestamps);
    }
  }
}

export function consumeAiRequest(
  userId: string,
  nowMs: number = Date.now()
): void {
  const cutoff = nowMs - AI_RATE_LIMIT_WINDOW_MS;
  const recentRequests = (requestBuckets.get(userId) ?? []).filter(
    (timestamp) => timestamp > cutoff
  );

  if (recentRequests.length >= AI_RATE_LIMIT_MAX_REQUESTS) {
    requestBuckets.set(userId, recentRequests);
    throw new AiServiceError(
      "AI_RATE_LIMITED",
      "You're sending messages too quickly. Please wait a minute and try again."
    );
  }

  recentRequests.push(nowMs);
  requestBuckets.set(userId, recentRequests);
  pruneExpiredBuckets(nowMs);
}

export function resetAiRateLimitStoreForTests(): void {
  requestBuckets.clear();
}
