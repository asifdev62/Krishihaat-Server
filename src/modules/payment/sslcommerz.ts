import {
  SSLCOMMERZ_TRANSACTION_ID_MAX_LENGTH,
  isValidStoredTransactionId,
} from "./transaction-id.js";

export type SSLCommerzErrorCode =
  | "SSLCOMMERZ_CONFIG_ERROR"
  | "SSLCOMMERZ_VALIDATION_ERROR"
  | "SSLCOMMERZ_VALIDATION_FAILED"
  | "SSLCOMMERZ_NETWORK_ERROR"
  | "SSLCOMMERZ_RESPONSE_ERROR";

export class SSLCommerzError extends Error {
  readonly code: SSLCommerzErrorCode;

  constructor(code: SSLCommerzErrorCode, message: string) {
    super(message);
    this.name = "SSLCommerzError";
    this.code = code;
  }
}

export interface SSLCommerzInitInput {
  total_amount: number;
  currency?: string;
  tran_id: string;
  cus_name: string;
  cus_email: string;
  cus_phone: string;
  cus_add1: string;
  cus_city?: string;
  cus_postcode?: string;
  cus_country?: string;
  success_url: string;
  fail_url: string;
  cancel_url: string;
  product_name?: string;
  product_category?: string;
}

export interface SSLCommerzInitResult {
  GatewayPageURL: string;
  status: string;
  sessionkey?: string;
}

export interface SSLCommerzValidationResult {
  status: "VALID";
  tran_id: string;
  val_id: string;
  amount: number;
  currency: string;
  card_type?: string;
}

export type SSLCommerzTransactionQueryStatus =
  | "VALID"
  | "VALIDATED"
  | "PENDING"
  | "FAILED"
  | "CANCELLED";

export interface SSLCommerzTransactionQueryResult {
  status: SSLCommerzTransactionQueryStatus;
  tranId: string;
  amount?: number;
  currency?: string;
}

interface SSLCommerzValidationResponse {
  status?: unknown;
  tran_id?: unknown;
  val_id?: unknown;
  amount?: unknown;
  currency?: unknown;
  card_type?: unknown;
}

interface SSLCommerzTransactionQueryResponse {
  APIConnect?: unknown;
  element?: unknown;
}

interface SSLCommerzConfig {
  storeId: string;
  storePassword: string;
  isSandbox: boolean;
}

interface SSLCommerzGatewayResponse {
  status?: unknown;
  sessionkey?: unknown;
  GatewayPageURL?: unknown;
}

const SANDBOX_BASE_URL = "https://sandbox.sslcommerz.com";
const PRODUCTION_BASE_URL = "https://securepay.sslcommerz.com";
const INITIALIZE_PATH = "/gwprocess/v4/api.php";
const VALIDATION_PATH = "/validator/api/validationserverAPI.php";
const TRANSACTION_QUERY_PATH = "/validator/api/merchantTransIDvalidationAPI.php";
const TRANSACTION_QUERY_STATUSES: readonly SSLCommerzTransactionQueryStatus[] = [
  "VALID",
  "VALIDATED",
  "PENDING",
  "FAILED",
  "CANCELLED",
];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const SSLCOMMERZ_MIN_AMOUNT_BDT = 10;
export const SSLCOMMERZ_MAX_AMOUNT_BDT = 500000;
const MIN_AMOUNT_CENTS = SSLCOMMERZ_MIN_AMOUNT_BDT * 100;
const MAX_AMOUNT_CENTS = SSLCOMMERZ_MAX_AMOUNT_BDT * 100;

export function isValidSSLCommerzAmount(value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return false;
  }

  const amountCents = Math.round((value + Number.EPSILON) * 100);
  return (
    Number.isFinite(amountCents) &&
    amountCents >= MIN_AMOUNT_CENTS &&
    amountCents <= MAX_AMOUNT_CENTS
  );
}

function isSuccessfulValidationStatus(
  value: unknown
): value is "VALID" | "VALIDATED" {
  return value === "VALID" || value === "VALIDATED";
}

function getRequiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_CONFIG_ERROR",
      `Missing required SSLCommerz configuration: ${name}.`
    );
  }

  return value;
}

function parseSandboxFlag(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();

  if (!normalized) {
    return true;
  }

  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }

  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }

  throw new SSLCommerzError(
    "SSLCOMMERZ_CONFIG_ERROR",
    "SSLCOMMERZ_IS_SANDBOX must be either 'true' or 'false'."
  );
}

function getConfig(): SSLCommerzConfig {
  const storeId = getRequiredEnv("SSLCOMMERZ_STORE_ID");
  const storePassword = getRequiredEnv("SSLCOMMERZ_STORE_PASSWORD");
  const isSandbox = parseSandboxFlag(process.env.SSLCOMMERZ_IS_SANDBOX);

  return { storeId, storePassword, isSandbox };
}

function getNonEmptyString(
  value: unknown,
  fieldName: string,
  maxLength?: number
): string {
  if (typeof value !== "string") {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_ERROR",
      `Field '${fieldName}' must be a non-empty string.`
    );
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_ERROR",
      `Field '${fieldName}' is required.`
    );
  }

  if (maxLength !== undefined && trimmed.length > maxLength) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_ERROR",
      `Field '${fieldName}' cannot exceed ${maxLength} characters.`
    );
  }

  return trimmed;
}

function getOptionalString(
  value: unknown,
  fieldName: string,
  maxLength?: number
): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  return getNonEmptyString(value, fieldName, maxLength);
}

function isValidCallbackUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function validateInput(input: SSLCommerzInitInput): void {
  if (typeof input !== "object" || input === null) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_ERROR",
      "Invalid SSLCommerz initialization data."
    );
  }

  if (!isValidSSLCommerzAmount(input.total_amount)) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_ERROR",
      `Payment amount must be between ${SSLCOMMERZ_MIN_AMOUNT_BDT.toFixed(2)} and ${SSLCOMMERZ_MAX_AMOUNT_BDT.toFixed(2)} BDT.`
    );
  }

  const currency = getOptionalString(input.currency, "currency", 10) ?? "BDT";
  if (currency !== "BDT") {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_ERROR",
      "Only BDT currency is supported."
    );
  }

  getNonEmptyString(
    input.tran_id,
    "tran_id",
    SSLCOMMERZ_TRANSACTION_ID_MAX_LENGTH
  );
  getNonEmptyString(input.cus_name, "cus_name", 150);

  const email = getNonEmptyString(input.cus_email, "cus_email", 254);
  if (!EMAIL_PATTERN.test(email)) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_ERROR",
      "Field 'cus_email' must be a valid email address."
    );
  }

  getNonEmptyString(input.cus_phone, "cus_phone", 30);
  getNonEmptyString(input.cus_add1, "cus_add1", 500);
  getOptionalString(input.cus_city, "cus_city", 80);
  getOptionalString(input.cus_postcode, "cus_postcode", 20);
  getOptionalString(input.cus_country, "cus_country", 80);
  getOptionalString(input.product_name, "product_name", 200);
  getOptionalString(input.product_category, "product_category", 150);

  for (const fieldName of ["success_url", "fail_url", "cancel_url"] as const) {
    const value = getNonEmptyString(input[fieldName], fieldName, 2048);
    if (!isValidCallbackUrl(value)) {
      throw new SSLCommerzError(
        "SSLCOMMERZ_VALIDATION_ERROR",
        `Field '${fieldName}' must be a valid HTTP or HTTPS URL.`
      );
    }
  }
}

function buildRequestBody(
  config: SSLCommerzConfig,
  input: SSLCommerzInitInput
): URLSearchParams {
  const currency = input.currency?.trim() || "BDT";
  const tranId = input.tran_id.trim();
  const customerName = input.cus_name.trim();
  const customerEmail = input.cus_email.trim().toLowerCase();
  const customerPhone = input.cus_phone.trim();
  const deliveryAddress = input.cus_add1.trim();
  const city = input.cus_city?.trim() || "Dhaka";
  const postcode = input.cus_postcode?.trim() || "1000";
  const country = input.cus_country?.trim() || "Bangladesh";
  const productName = input.product_name?.trim() || `KrishiHaat Order ${tranId}`;
  const productCategory = input.product_category?.trim() || "Agriculture";

  const params = new URLSearchParams();
  params.set("store_id", config.storeId);
  params.set("store_passwd", config.storePassword);
  params.set("total_amount", input.total_amount.toFixed(2));
  params.set("currency", currency);
  params.set("tran_id", tranId);
  params.set("success_url", input.success_url.trim());
  params.set("fail_url", input.fail_url.trim());
  params.set("cancel_url", input.cancel_url.trim());
  params.set("cus_name", customerName);
  params.set("cus_email", customerEmail);
  params.set("cus_add1", deliveryAddress);
  params.set("cus_city", city);
  params.set("cus_postcode", postcode);
  params.set("cus_country", country);
  params.set("cus_phone", customerPhone);
  params.set("ship_name", customerName);
  params.set("ship_add1", deliveryAddress);
  params.set("ship_city", city);
  params.set("ship_postcode", postcode);
  params.set("ship_country", country);
  params.set("ship_phone", customerPhone);
  params.set("shipping_method", "NO");
  params.set("product_name", productName);
  params.set("product_category", productCategory);
  params.set("product_profile", "general");

  return params;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    return false;
  }

  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.length > 0;
  } catch {
    return false;
  }
}

function getGatewayString(
  payload: Record<string, unknown>,
  fieldName: string
): string {
  const value = payload[fieldName];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_RESPONSE_ERROR",
      `SSLCommerz validation response is missing '${fieldName}'.`
    );
  }

  return value.trim();
}

function parseGatewayAmount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value;
  }

  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  throw new SSLCommerzError(
    "SSLCOMMERZ_VALIDATION_FAILED",
    "SSLCommerz validation response contains an invalid amount."
  );
}

function normalizeTransactionQueryStatus(
  value: unknown
): SSLCommerzTransactionQueryStatus | null {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim().toUpperCase();
  return (TRANSACTION_QUERY_STATUSES as readonly string[]).includes(normalized)
    ? (normalized as SSLCommerzTransactionQueryStatus)
    : null;
}

interface TransactionQueryCandidate {
  status: SSLCommerzTransactionQueryStatus;
  element: Record<string, unknown>;
}

function selectTransactionQueryCandidate(
  candidates: TransactionQueryCandidate[]
): TransactionQueryCandidate | null {
  // A success record takes precedence so a fail/cancel callback cannot act on
  // a transaction that SSLCommerz has already confirmed as successful.
  for (const status of ["VALID", "VALIDATED"] as const) {
    const match = candidates.find((candidate) => candidate.status === status);
    if (match) {
      return match;
    }
  }

  for (const status of ["FAILED", "CANCELLED", "PENDING"] as const) {
    const match = candidates.find((candidate) => candidate.status === status);
    if (match) {
      return match;
    }
  }

  return null;
}

function parseOptionalTransactionQueryAmount(
  value: unknown
): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value === "string" && value.trim().length === 0) {
    return undefined;
  }

  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value.trim())
        : Number.NaN;

  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_FAILED",
      "SSLCommerz transaction query response contains an invalid amount."
    );
  }

  return parsed;
}

function parseOptionalTransactionQueryCurrency(
  value: unknown
): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_FAILED",
      "SSLCommerz transaction query response contains an invalid currency."
    );
  }

  const normalized = value.trim().toUpperCase();
  return normalized.length > 0 ? normalized : undefined;
}

export async function querySSLCommerzTransaction(
  tranId: string
): Promise<SSLCommerzTransactionQueryResult> {
  const normalizedTranId = getNonEmptyString(tranId, "tran_id", 35);

  if (!isValidStoredTransactionId(normalizedTranId)) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_ERROR",
      "Field 'tran_id' cannot exceed 30 characters unless it is a recognized legacy order identifier."
    );
  }
  const config = getConfig();
  const baseUrl = config.isSandbox
    ? SANDBOX_BASE_URL
    : PRODUCTION_BASE_URL;
  const params = new URLSearchParams({
    tran_id: normalizedTranId,
    store_id: config.storeId,
    store_passwd: config.storePassword,
    format: "json",
  });
  const endpoint = `${baseUrl}${TRANSACTION_QUERY_PATH}?${params.toString()}`;

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
    });
  } catch {
    throw new SSLCommerzError(
      "SSLCOMMERZ_NETWORK_ERROR",
      "Unable to reach the SSLCommerz transaction query service."
    );
  }

  if (!response.ok) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_RESPONSE_ERROR",
      "SSLCommerz transaction query service returned an unsuccessful HTTP response."
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new SSLCommerzError(
      "SSLCOMMERZ_RESPONSE_ERROR",
      "SSLCommerz transaction query service returned an invalid JSON response."
    );
  }

  if (!isRecord(payload)) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_RESPONSE_ERROR",
      "SSLCommerz transaction query service returned an invalid response."
    );
  }

  const queryResponse = payload as SSLCommerzTransactionQueryResponse;
  if (
    typeof queryResponse.APIConnect !== "string" ||
    queryResponse.APIConnect.trim() !== "DONE"
  ) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_RESPONSE_ERROR",
      "SSLCommerz transaction status could not be verified."
    );
  }

  if (!Array.isArray(queryResponse.element)) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_FAILED",
      "SSLCommerz transaction was not found."
    );
  }

  const candidates: TransactionQueryCandidate[] = [];
  for (const element of queryResponse.element) {
    if (!isRecord(element)) {
      continue;
    }

    const elementTranId =
      typeof element.tran_id === "string" ? element.tran_id.trim() : "";
    if (elementTranId !== normalizedTranId) {
      continue;
    }

    const status = normalizeTransactionQueryStatus(element.status);
    if (status) {
      candidates.push({ status, element });
    }
  }

  const selected = selectTransactionQueryCandidate(candidates);
  if (!selected) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_FAILED",
      "SSLCommerz transaction status could not be verified."
    );
  }

  const result: SSLCommerzTransactionQueryResult = {
    status: selected.status,
    tranId: normalizedTranId,
  };

  const amount = parseOptionalTransactionQueryAmount(selected.element.amount);
  if (amount !== undefined) {
    result.amount = amount;
  }

  const currency = parseOptionalTransactionQueryCurrency(
    selected.element.currency
  );
  if (currency !== undefined) {
    result.currency = currency;
  }

  return result;
}

export async function validateSSLCommerzPayment(
  valId: string
): Promise<SSLCommerzValidationResult> {
  const normalizedValId = getNonEmptyString(valId, "val_id", 120);
  const config = getConfig();
  const baseUrl = config.isSandbox
    ? SANDBOX_BASE_URL
    : PRODUCTION_BASE_URL;
  const params = new URLSearchParams({
    val_id: normalizedValId,
    store_id: config.storeId,
    store_passwd: config.storePassword,
    format: "json",
  });
  const endpoint = `${baseUrl}${VALIDATION_PATH}?${params.toString()}`;

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
    });
  } catch {
    throw new SSLCommerzError(
      "SSLCOMMERZ_NETWORK_ERROR",
      "Unable to reach the SSLCommerz validation service."
    );
  }

  if (!response.ok) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_RESPONSE_ERROR",
      "SSLCommerz validation service returned an unsuccessful HTTP response."
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new SSLCommerzError(
      "SSLCOMMERZ_RESPONSE_ERROR",
      "SSLCommerz validation service returned an invalid JSON response."
    );
  }

  if (!isRecord(payload)) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_RESPONSE_ERROR",
      "SSLCommerz validation service returned an invalid response."
    );
  }

  const validationResponse = payload as SSLCommerzValidationResponse;
  // SSLCommerz returns "VALID" for the first successful validation and
  // "VALIDATED" when the same transaction is validated again. Normalize both
  // to the internal successful status so duplicate callbacks remain idempotent.
  if (!isSuccessfulValidationStatus(validationResponse.status)) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_FAILED",
      "SSLCommerz payment validation was not successful."
    );
  }

  const responseValId = getGatewayString(payload, "val_id");
  if (responseValId !== normalizedValId) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_FAILED",
      "SSLCommerz validation response does not match the requested validation ID."
    );
  }

  const tranId = getGatewayString(payload, "tran_id");
  const amount = parseGatewayAmount(payload.amount);
  const currency = getGatewayString(payload, "currency").toUpperCase();
  if (currency !== "BDT") {
    throw new SSLCommerzError(
      "SSLCOMMERZ_VALIDATION_FAILED",
      "SSLCommerz validation response does not use BDT currency."
    );
  }

  const result: SSLCommerzValidationResult = {
    status: "VALID",
    tran_id: tranId,
    val_id: responseValId,
    amount,
    currency,
  };

  if (typeof payload.card_type === "string") {
    const cardType = payload.card_type.trim();
    if (cardType.length > 0) {
      result.card_type = cardType;
    }
  }

  return result;
}

export async function initiateSSLCommerzPayment(
  input: SSLCommerzInitInput
): Promise<SSLCommerzInitResult> {
  validateInput(input);
  const config = getConfig();
  const baseUrl = config.isSandbox
    ? SANDBOX_BASE_URL
    : PRODUCTION_BASE_URL;
  const endpoint = `${baseUrl}${INITIALIZE_PATH}`;
  const body = buildRequestBody(config, input);

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: body.toString(),
    });
  } catch {
    throw new SSLCommerzError(
      "SSLCOMMERZ_NETWORK_ERROR",
      "Unable to reach the SSLCommerz payment gateway."
    );
  }

  if (!response.ok) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_RESPONSE_ERROR",
      "SSLCommerz payment gateway returned an unsuccessful HTTP response."
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new SSLCommerzError(
      "SSLCOMMERZ_RESPONSE_ERROR",
      "SSLCommerz payment gateway returned an invalid JSON response."
    );
  }

  if (!isRecord(payload)) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_RESPONSE_ERROR",
      "SSLCommerz payment gateway returned an invalid response."
    );
  }

  const gatewayResponse = payload as SSLCommerzGatewayResponse;
  if (gatewayResponse.status !== "SUCCESS") {
    throw new SSLCommerzError(
      "SSLCOMMERZ_RESPONSE_ERROR",
      "SSLCommerz payment initialization was not successful."
    );
  }

  if (!isValidHttpsUrl(gatewayResponse.GatewayPageURL)) {
    throw new SSLCommerzError(
      "SSLCOMMERZ_RESPONSE_ERROR",
      "SSLCommerz payment gateway returned an invalid or missing redirect URL."
    );
  }

  const result: SSLCommerzInitResult = {
    GatewayPageURL: gatewayResponse.GatewayPageURL,
    status: "SUCCESS",
  };

  if (
    typeof gatewayResponse.sessionkey === "string" &&
    gatewayResponse.sessionkey.trim().length > 0
  ) {
    result.sessionkey = gatewayResponse.sessionkey.trim();
  }

  return result;
}
