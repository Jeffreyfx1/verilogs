/** Payscribe collection rules. No network and no database.
 * Official SDK @payscribe/sdk 0.3.8:
 * Sandbox: https://sandbox.payscribe.ng/api/v1/
 * Production: https://api.payscribe.ng/api/v1/
 * Auth: Authorization: Bearer <secret>
 * Hosted checkout: POST button/init, then POST button/transfer/init to lock the amount
 * Dynamic NGN account: POST collections/virtual-accounts/create
 * Requery: GET requery?trans_id=  (transaction id or the merchant reference)
 * HTTP 200 is success. HTTP 201 is pending and must be requeried.
 * Webhook: X-Payscribe-Signature is HMAC-SHA256 of the raw body, hex.
 * The published SDK does not send X-Payscribe-Timestamp, X-Payscribe-Nonce, or X-Payscribe-Signature on outbound API calls.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export const PAYSCRIBE_SANDBOX_ORIGIN = "https://sandbox.payscribe.ng/api/v1/";
export const PAYSCRIBE_LIVE_ORIGIN = "https://api.payscribe.ng/api/v1/";
export const PAYSCRIBE_CHECKOUT_HOST = "checkout.payscribe.co";

export const PAYSCRIBE_UNAVAILABLE = "Wallet funding is temporarily unavailable. Please try again later.";
export const PAYSCRIBE_PENDING = "Payment is still pending. Your wallet has not been credited yet.";
export const PAYSCRIBE_DELAYED = "We could not confirm this payment yet. It stays pending and will be checked again. Your wallet was not credited.";
export const PAYSCRIBE_FAILED = "This payment did not succeed. Your wallet was not credited.";
export const PAYSCRIBE_CANCELLED = "Checkout was cancelled. Your wallet was not charged.";
export const PAYSCRIBE_EXPIRED = "This payment account has expired. Your wallet was not credited.";
export const PAYSCRIBE_CREDITED = "Payscribe confirmed the payment and your wallet was credited.";
export const PAYSCRIBE_REVIEW = "This payment could not be matched to your wallet deposit. Nothing was added.";
export const PAYSCRIBE_CHECKOUT_FAILED = "Payscribe could not open checkout. Your wallet was not charged.";

export type PayscribeMode = "sandbox" | "live";
export type PayscribeKeyMode = "unset" | "test" | "live" | "unknown";
export type PayscribeAuthState = "ok" | "rejected" | "unreachable" | "skipped";

export type PayscribeEnv = {
  mode: PayscribeMode | "";
  checkoutReady: boolean;
  reason: string;
  secretKeySet: boolean;
  secretKeyMode: PayscribeKeyMode;
  webhookSecretSet: boolean;
  signingSecretSet: boolean;
  credentialsMatch: boolean;
  baseUrl: string;
};

export function activeDepositProvider(env: NodeJS.ProcessEnv = process.env): "payscribe" | "flutterwave" | "paystack" {
  const raw = String(env.ACTIVE_DEPOSIT_PROVIDER || "payscribe").trim().toLowerCase();
  if (raw === "flutterwave" || raw === "paystack") return raw;
  return "payscribe";
}

function unwrapValue(value: string) {
  let key = String(value || "").replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").trim();
  for (let i = 0; i < 2; i += 1) {
    if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) key = key.slice(1, -1).trim();
    else break;
  }
  return key;
}

export function normalizePayscribeSecret(value: string) {
  let key = unwrapValue(value).replace(/^Bearer\s+/i, "").trim();
  const assigned = key.match(/^(?:PAYSCRIBE_SECRET_KEY|PAYSCRIBE_API_KEY)\s*=\s*(.+)$/i);
  if (assigned) key = unwrapValue(assigned[1]).replace(/^Bearer\s+/i, "").trim();
  return key;
}

export function payscribeKeyMode(value: string): PayscribeKeyMode {
  const key = value.trim();
  if (!key) return "unset";
  if (/^(?:ps_sk_test_|sk_test_)/i.test(key)) return "test";
  if (/^(?:ps_sk_live_|ps_sk_prod_|sk_live_)/i.test(key)) return "live";
  return "unknown";
}

export function readPayscribeEnv(env: NodeJS.ProcessEnv = process.env): PayscribeEnv {
  const raw = unwrapValue(String(env.PAYSCRIBE_ENV || "")).toLowerCase();
  const mode: PayscribeMode | "" = raw === "sandbox" || raw === "test" ? "sandbox" : raw === "live" || raw === "production" || raw === "prod" ? "live" : "";
  const secret = normalizePayscribeSecret(String(env.PAYSCRIBE_SECRET_KEY || ""));
  const secretKeyMode = payscribeKeyMode(secret);
  const expected = mode === "sandbox" ? "test" : mode === "live" ? "live" : "";
  const credentialsMatch = !!expected && secretKeyMode === expected;
  let reason = "";
  if (!mode) reason = "PAYSCRIBE_ENV must be sandbox or live.";
  else if (!secret) reason = "PAYSCRIBE_SECRET_KEY is not set.";
  else if (secretKeyMode !== "unknown" && secretKeyMode !== expected) reason = mode === "sandbox" ? "PAYSCRIBE_ENV is sandbox, but the secret key is a live key." : "PAYSCRIBE_ENV is live, but the secret key is a test key.";
  return {
    mode,
    checkoutReady: reason === "",
    reason,
    secretKeySet: secret.length > 0,
    secretKeyMode,
    webhookSecretSet: normalizePayscribeSecret(String(env.PAYSCRIBE_WEBHOOK_SECRET || "")).length > 0,
    signingSecretSet: normalizePayscribeSecret(String(env.PAYSCRIBE_SIGNING_SECRET || "")).length > 0,
    credentialsMatch,
    baseUrl: mode === "live" ? PAYSCRIBE_LIVE_ORIGIN : mode === "sandbox" ? PAYSCRIBE_SANDBOX_ORIGIN : "",
  };
}

/** Empty when the secret must not be sent. Unknown prefixes are sent only to the host selected by PAYSCRIBE_ENV. */
export function payscribeOutboundSecret(env: NodeJS.ProcessEnv = process.env) {
  const cfg = readPayscribeEnv(env);
  if (!cfg.checkoutReady || !cfg.baseUrl) return "";
  return normalizePayscribeSecret(String(env.PAYSCRIBE_SECRET_KEY || ""));
}

export function payscribeWebhookSecrets(env: NodeJS.ProcessEnv = process.env) {
  const webhook = normalizePayscribeSecret(String(env.PAYSCRIBE_WEBHOOK_SECRET || ""));
  const api = normalizePayscribeSecret(String(env.PAYSCRIBE_SECRET_KEY || ""));
  return [...new Set([webhook, api].filter(Boolean))];
}

export function customerCanFundPayscribe(env: PayscribeEnv, auth: PayscribeAuthState) {
  return env.checkoutReady && auth === "ok";
}

export function payscribeAuthState(http: number): PayscribeAuthState {
  if (http === 401 || http === 403) return "rejected";
  if (http === 200 || http === 201 || http === 400 || http === 404) return "ok";
  return "unreachable";
}

export function isPayscribeReference(value: string) {
  return /^ps_[a-f0-9]{16,32}$/.test(value);
}

export function payscribePhone(value: string) {
  const raw = String(value || "").replace(/[^\d+]/g, "");
  if (/^\+\d{8,16}$/.test(raw)) return raw;
  if (/^234\d{10}$/.test(raw)) return `+${raw}`;
  if (/^0\d{10}$/.test(raw)) return raw;
  return "";
}

export function payscribeFullName(value: string) {
  const name = String(value || "").replace(/\s+/g, " ").trim().slice(0, 120);
  return name.length >= 2 ? name : "";
}

export function nairaKobo(value: unknown) {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

export function sameNaira(paid: unknown, expectedNaira: number) {
  const paidKobo = nairaKobo(paid);
  const expected = nairaKobo(expectedNaira);
  return paidKobo !== null && expected !== null && paidKobo === expected;
}

export function hostedPayscribeUrl(link: string) {
  try {
    const url = new URL(link);
    if (url.protocol !== "https:" || url.hostname !== PAYSCRIBE_CHECKOUT_HOST) return "";
    return url.toString();
  } catch {
    return "";
  }
}

export function parsePayscribeExpiry(value: string) {
  const raw = String(value || "").trim();
  const naive = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/);
  if (naive) {
    const ms = Date.UTC(Number(naive[1]), Number(naive[2]) - 1, Number(naive[3]), Number(naive[4]), Number(naive[5]), Number(naive[6]));
    return Number.isFinite(ms) ? ms : null;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export type TransferPhase = "awaiting" | "processing" | "successful" | "failed" | "expired" | "cancelled";

export function payscribeCustomerStatus(status: string, expiresAt: string, now = Date.now()): { phase: TransferPhase; label: string } {
  if (status === "credited") return { phase: "successful", label: "Payment successful" };
  if (status === "failed") return { phase: "failed", label: "Payment failed" };
  if (status === "cancelled") return { phase: "cancelled", label: "Payment cancelled" };
  if (status === "pending_credit") return { phase: "processing", label: "Payment processing" };
  const expires = parsePayscribeExpiry(expiresAt);
  if (status === "awaiting" && expires !== null && expires <= now) return { phase: "expired", label: "Payment expired" };
  if (status === "awaiting") return { phase: "awaiting", label: "Awaiting payment" };
  return { phase: "processing", label: "Payment processing" };
}

export type PayscribeAccount = {
  account: string;
  bank: string;
  accountName: string;
  expiresAt: string;
  note: string;
  transactionId: string;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function firstAccount(value: unknown) {
  if (Array.isArray(value)) {
    for (const item of value) {
      const row = asRecord(item);
      if (row) return row;
    }
    return null;
  }
  return asRecord(value);
}

/** Reads only account fields Payscribe returned. Missing fields stay blank. */
export function readPayscribeAccount(body: unknown): { ok: boolean; details: PayscribeAccount | null } {
  const root = asRecord(body);
  if (!root) return { ok: false, details: null };
  const data = asRecord(root.data) || asRecord(root.message) || root;
  const details = asRecord(data.details) || data;
  const account = firstAccount(details.account) || firstAccount(data.account);
  if (!account) return { ok: false, details: null };
  const number = String(account.account_number || account.accountNumber || "").replace(/\D/g, "");
  const bank = String(account.bank_name || account.bankName || "").trim().slice(0, 80);
  if (number.length < 6 || number.length > 20 || !bank) return { ok: false, details: null };
  const accountName = String(account.account_name || account.accountName || "").trim().slice(0, 120);
  const expiresAt = String(details.expiry_date || details.expires_at || account.expiry_date || "").trim().slice(0, 40);
  const transactionId = String(details.trans_id || data.trans_id || root.trans_id || "").trim().slice(0, 80);
  return {
    ok: true,
    details: {
      account: number,
      bank,
      accountName,
      expiresAt,
      note: String(details.description || "").trim().slice(0, 180),
      transactionId,
    },
  };
}

export function readPayscribeCheckout(body: unknown): { token: string; url: string; expiresAt: string } | null {
  const root = asRecord(body);
  if (!root) return null;
  const data = asRecord(root.data) || asRecord(root.message) || root;
  const token = String(data.token || "").trim().slice(0, 180);
  const url = hostedPayscribeUrl(String(data.canvas_url || data.canvasUrl || ""));
  if (!token || !url) return null;
  return { token, url, expiresAt: String(data.expires_at || data.expiresAt || "").trim().slice(0, 40) };
}

export type SafePayscribeTx = {
  id: string;
  reference: string;
  status: string;
  amount: number | null;
  currency: string;
  email: string;
  metaUserId: string;
  account: string;
};

const SUCCESS = new Set(["success", "successful", "completed", "paid", "approved"]);
const PENDING = new Set(["pending", "processing", "initiated", "awaiting", "queued"]);
const FAILED = new Set(["failed", "failure", "declined", "cancelled", "canceled", "expired", "reversed", "refunded", "void"]);

function nestedStatus(value: unknown): string {
  const row = asRecord(value);
  if (!row) return "";
  for (const key of ["transaction_status", "payment_status", "status"]) {
    const raw = row[key];
    if (typeof raw === "string" && raw.trim()) return raw.trim().toLowerCase();
  }
  return "";
}

function findAmount(value: unknown): number | null {
  const row = asRecord(value);
  if (!row) return null;
  if ("amount" in row) {
    const direct = nairaKobo(row.amount);
    if (direct !== null && direct > 0) return direct / 100;
  }
  for (const child of ["order", "transaction", "details", "data", "message"]) {
    const found = findAmount(row[child]);
    if (found !== null) return found;
  }
  return null;
}

function findText(value: unknown, keys: string[]): string {
  const row = asRecord(value);
  if (!row) return "";
  for (const key of keys) {
    const found = String(row[key] ?? "").trim();
    if (found) return found.slice(0, 180);
  }
  for (const child of ["data", "message", "details", "transaction", "customer", "meta"]) {
    const found = findText(row[child], keys);
    if (found) return found;
  }
  return "";
}

/** HTTP 200 is not credited unless the amount can be checked. Nested pending or failed beats a bare 200. */
export function readPayscribeVerification(http: number, body: unknown): { state: "success" | "pending" | "failed" | "unavailable" | "not_found"; tx: SafePayscribeTx | null } {
  if (http === 201) return { state: "pending", tx: readSafe(body, "pending") };
  if (http === 404) return { state: "not_found", tx: null };
  if (http === 401 || http === 403 || http >= 500 || http === 0) return { state: "unavailable", tx: null };
  if (http === 429) return { state: "unavailable", tx: null };
  if (http !== 200) return { state: "unavailable", tx: null };
  const root = asRecord(body);
  const code = Number(root?.status_code);
  if (code === 201) return { state: "pending", tx: readSafe(body, "pending") };
  const word = [nestedStatus(root), nestedStatus(root?.data), nestedStatus(root?.message), nestedStatus(asRecord(root?.data)?.details), nestedStatus(asRecord(root?.message)?.details)].find(Boolean) || "";
  if (PENDING.has(word)) return { state: "pending", tx: readSafe(body, word) };
  if (FAILED.has(word)) return { state: "failed", tx: readSafe(body, word) };
  if (word && !SUCCESS.has(word)) return { state: "pending", tx: readSafe(body, word) };
  return { state: "success", tx: readSafe(body, word || "success") };
}

function findAccount(value: unknown): string {
  const row = asRecord(value);
  if (!row) return "";
  const direct = String(row.account_number || "").replace(/\D/g, "");
  if (direct.length >= 6 && direct.length <= 20) return direct;
  const account = asRecord(row.account);
  if (account) {
    const nested = String(account.account_number || "").replace(/\D/g, "");
    if (nested.length >= 6 && nested.length <= 20) return nested;
  }
  for (const child of ["data", "message", "details", "transaction", "customer"]) {
    const found = findAccount(row[child]);
    if (found) return found;
  }
  return "";
}

function readSafe(body: unknown, status: string): SafePayscribeTx | null {
  if (!body || typeof body !== "object") return null;
  return {
    id: findText(body, ["trans_id", "transaction_id"]).slice(0, 80),
    reference: findText(body, ["ref", "reference", "merchant_ref", "tx_ref"]).slice(0, 80),
    status,
    amount: findAmount(body),
    currency: findText(body, ["currency"]).toUpperCase().slice(0, 8),
    email: findText(body, ["email"]).toLowerCase(),
    metaUserId: findText(body, ["user_id", "userId"]).slice(0, 80),
    account: findAccount(body),
  };
}

export function payscribeSignatureOk(raw: string, signature: string, secret: string) {
  const presented = String(signature || "").trim().toLowerCase().replace(/^sha256=/, "");
  const expected = createHmac("sha256", secret).update(raw).digest("hex");
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(left, right);
}

/** Official JS SDK signs the raw body. The PHP SDK also accepts timestamp + "." + body when a timestamp is supplied. */
export function verifyPayscribeWebhook(raw: string, signature: string, secrets: string[], timestampHeader = "") {
  const stamp = String(timestampHeader || "").trim();
  const stampSeconds = /^\d{10}$/.test(stamp) ? Number(stamp) : 0;
  if (stamp && (!stampSeconds || Math.abs(Date.now() / 1000 - stampSeconds) > 300)) return false;
  for (const secret of secrets) {
    if (!secret) continue;
    if (payscribeSignatureOk(raw, signature, secret)) return true;
    if (stamp && payscribeSignatureOk(`${stamp}.${raw}`, signature, secret)) return true;
  }
  return false;
}

export type PayscribeWebhook = {
  event: string;
  id: string;
  reference: string;
  account: string;
};

export function readPayscribeWebhook(raw: string): PayscribeWebhook | null {
  try {
    const body = JSON.parse(raw) as Record<string, unknown>;
    const customer = asRecord(body.customer);
    const account = String(customer?.number || "").replace(/\D/g, "");
    return {
      event: String(body.event_type || body.event || "").trim().slice(0, 80),
      id: findText(body, ["trans_id", "transaction_id"]).slice(0, 80),
      reference: findText(body, ["ref", "reference", "merchant_ref"]).slice(0, 80),
      account: account.length >= 6 && account.length <= 20 ? account : findAccount(body),
    };
  } catch {
    return null;
  }
}
