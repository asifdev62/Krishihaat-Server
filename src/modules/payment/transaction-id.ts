import { randomBytes } from "node:crypto";

export const SSLCOMMERZ_TRANSACTION_ID_MAX_LENGTH = 30;

// Existing orders created before the 30-character limit was introduced use
// "KH-" plus a full uppercase UUID hex string (35 characters). Keep accepting
// those stored identifiers so existing order documents remain readable and
// updatable, while all newly generated identifiers stay within 30 characters.
const LEGACY_TRANSACTION_ID_PATTERN = /^KH-[0-9A-F]{32}$/;

export function generateTransactionId(): string {
  // "KH-" (3) + 13 random bytes as hex (26) = 29 characters, 104 bits of entropy.
  return `KH-${randomBytes(13).toString("hex").toUpperCase()}`;
}

export function isValidStoredTransactionId(value: string): boolean {
  return (
    value.length <= SSLCOMMERZ_TRANSACTION_ID_MAX_LENGTH ||
    LEGACY_TRANSACTION_ID_PATTERN.test(value)
  );
}
