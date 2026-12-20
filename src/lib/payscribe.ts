/** Payscribe collection rules. No network and no database.
 * Official SDK @payscribe/sdk 0.3.8:
 * Sandbox: https://sandbox.payscribe.ng/api/v1/
 * Production: https://api.payscribe.ng/api/v1/
 * Auth: Authorization: Bearer <secret>
 * Outbound signing, when PAYSCRIBE_SIGNING_SECRET is set, follows the current docs at docs.payscribe.co:
 *   X-Payscribe-Timestamp, X-Payscribe-Nonce, X-Payscribe-Signature
 *   HMAC-SHA256(signing secret, timestamp + "\n" + nonce + "\n" + METHOD + "\n" + path + "\n" + sha256(raw body))
 *   path includes /api/v1 and the query string. No headers are sent when the signing secret is empty.
 * Hosted checkout: POST button/init, then POST button/transfer/init to lock the amount
 * Dynamic NGN account: POST collections/virtual-accounts/create
 * Requery: GET requery?trans_id=  (transaction id or the merchant reference)
 * HTTP 200 is success. HTTP 201 is pending and must be requeried.
 * Webhook: X-Payscribe-Signature may be hex or v1=<hex>.
 * Older deliveries sign the raw body. Current docs sign timestamp + "." + event id + "." + raw body.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const PAYSCRIBE_SANDBOX_ORIGIN = "https://sandbox.payscribe.ng/api/v1/";
export const PAYSCRIBE_LIVE_ORIGIN = "https://api.payscribe.ng/api/v1/";
export const PAYSCRIBE_CHECKOUT_HOST = "checkout.payscribe.co";

export const PAYSCRIBE_UNAVAILABLE = "Wallet funding is temporarily unavailable. Please try again later.";
export const PAYSCRIBE_PENDING = "Payment is still pending. Your wallet has not been credited yet.";
export const PAYSCRIBE_DELAYED = "We could not confirm this payment yet. It stays pending and will be checked again. Your wallet was not credited.";
export const PAYSCRIBE_FAILED = "This payment did not succeed. Your wallet was not credited.";
export const PAYSCRIBE_CANCELLED = "Checkout was cancelled. Your wallet was not charged.";
export const PAYSCRIBE_EXPIRED = "This payment account has expired. Your wallet was not credited.";
export const PAYSCRIBE_CREDITED = "Your wallet was credited.";
export const PAYSCRIBE_REVIEW = "This payment could not be matched to your wallet deposit. Nothing was added.";
export const PAYSCRIBE_CHECKOUT_FAILED = "A bank account could not be created. Your wallet was not charged. Please try again.";
export const PAYSCRIBE_ACCOUNT_FAILED = "A bank account could not be created. Your wallet was not charged. Please try again.";
export const PAYSCRIBE_ALREADY_OPENING = "A payment is already being prepared. Please wait a moment. Your wallet was not charged.";
export const PAYSCRIBE_AMOUNT_REJECTED = "That transfer is above ₦1,000,000. Choose a smaller amount. Your wallet was not charged.";

/** Dynamic virtual accounts on api.payscribe.ng reject amounts above this with HTTP 400. */
export const PAYSCRIBE_TRANSFER_MAX = 1_000_000;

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

export function activeDepositProvider(_env: NodeJS.ProcessEnv = process.env): "payscribe" {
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
  if (/^(?:pk_|ps_pk_|ps_pub_)/i.test(key)) return "unknown";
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
  else if (/^(?:pk_|ps_pk_|ps_pub_)/i.test(secret)) reason = "PAYSCRIBE_SECRET_KEY is a public key. The private secret is required.";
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

export function payscribeSigningSecret(env: NodeJS.ProcessEnv = process.env) {
  return normalizePayscribeSecret(String(env.PAYSCRIBE_SIGNING_SECRET || ""));
}

/** Path Payscribe tells us to sign: pathname plus query, including /api/v1. Not the full URL. */
export function payscribeSignPath(url: string) {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

/** Official docs.payscribe.co canonical string. The signature is lowercase hex, with no v1= prefix. */
export function payscribeRequestSignature(input: { secret: string; method: string; path: string; body: string; timestamp: string; nonce: string }) {
  const bodyHash = createHash("sha256").update(input.body).digest("hex");
  const signed = [input.timestamp, input.nonce, input.method.toUpperCase(), input.path, bodyHash].join("\n");
  return createHmac("sha256", input.secret).update(signed).digest("hex");
}

export function sanitizePayscribeText(value: unknown) {
  return String(value || "")
    .replace(/bearer\s+\S+/gi, "bearer")
    .replace(/\b(?:ps_sk|sk_live|sk_test|pss)_[a-z0-9_-]+/gi, "secret")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
    .replace(/\b\d{11,}\b/g, "[number]")
    .replace(/[\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);
}

function errorLines(value: unknown, prefix = "", depth = 0): string[] {
  if (depth > 3) return [];
  if (typeof value === "string" && value.trim()) return [prefix ? `${prefix}: ${value.trim()}` : value.trim()];
  if (typeof value === "number" || typeof value === "boolean") return prefix ? [`${prefix}: ${value}`] : [];
  if (Array.isArray(value)) return value.flatMap((item) => errorLines(item, prefix, depth + 1));
  const row = asRecord(value);
  if (!row) return [];
  return Object.entries(row).flatMap(([key, item]) => errorLines(item, prefix ? `${prefix}.${key}` : key, depth + 1));
}

export function payscribeProviderNote(body: unknown) {
  if (typeof body === "string") return sanitizePayscribeText(body.replace(/<[^>]+>/g, " "));
  const root = asRecord(body);
  if (!root) return "";
  const description = typeof root.description === "string" ? root.description : "";
  const message = typeof root.message === "string" ? root.message : "";
  const errorText = typeof root.error === "string" ? root.error : "";
  const title = typeof root.title === "string" ? root.title : "";
  const detail = typeof root.detail === "string" ? root.detail : "";
  const success = root.status === true || root.status === "true" || root.status === "success";
  const data = asRecord(root.data);
  const extra = [
    ...errorLines(root.errors),
    ...errorLines(data?.errors),
    ...errorLines(root.error && typeof root.error === "object" ? root.error : null),
    ...(success ? [] : errorLines(typeof root.message === "object" ? root.message : null)),
  ].slice(0, 8).join(" ");
  return sanitizePayscribeText([description, message, errorText, title, detail, extra].filter(Boolean).join(" "));
}

/** A missing transaction on the auth probe is accepted. A 401, 403, IP block, or signing refusal is not. */
export function payscribeAuthState(http: number, body?: unknown): PayscribeAuthState {
  const root = asRecord(body);
  const code = Number(root?.status_code);
  const note = payscribeProviderNote(body);
  if (http === 401 || http === 403 || code === 401 || code === 403) return "rejected";
  if (/not whitelisted|request signing is turned on|invalid x-payscribe-signature|x-payscribe-timestamp must be/i.test(note)) return "rejected";
  if (http === 200 || http === 201 || http === 400 || http === 404) return "ok";
  return "unreachable";
}

export function isPayscribeReference(value: string) {
  return /^ps_[a-f0-9]{16,32}$/.test(value);
}

/** Nigerian numbers are sent as 080…, which is the phone shape in the official virtual-account example. */
export function payscribePhone(value: string) {
  const raw = String(value || "").replace(/[^\d+]/g, "");
  const digits = raw.replace(/\D/g, "");
  if (/^234\d{10}$/.test(digits)) return `0${digits.slice(3)}`;
  if (/^0\d{10}$/.test(digits)) return digits;
  if (/^\+\d{8,16}$/.test(raw)) return raw;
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

function accountDigits(value: unknown) {
  return String(value ?? "").replace(/\D/g, "");
}

function bankLabel(row: Record<string, unknown> | null) {
  if (!row) return "";
  for (const key of ["bank_name", "bankName", "bank"]) {
    const value = row[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 80);
    const nested = asRecord(value);
    if (!nested) continue;
    const name = String(nested.bank_name || nested.bankName || nested.name || "").trim();
    if (name) return name.slice(0, 80);
  }
  const code = String(row.bank_code || row.bankCode || "").trim();
  return code ? code.slice(0, 40) : "";
}

function expiryText(row: Record<string, unknown> | null) {
  if (!row) return "";
  for (const key of ["expiry_date", "expires_at", "expiresAt", "expiry_at"]) {
    const value = String(row[key] ?? "").trim();
    if (value && value !== "0") return value.slice(0, 40);
  }
  const stamp = Number(row.expiry);
  if (Number.isFinite(stamp) && stamp > 1_000_000_000) {
    const ms = stamp > 10_000_000_000 ? stamp : stamp * 1000;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) return date.toISOString().slice(0, 19).replace("T", " ");
  }
  return "";
}

function bucketsOf(root: Record<string, unknown>) {
  const rows: Record<string, unknown>[] = [root];
  for (const key of ["data", "message", "details", "customer"]) {
    const row = asRecord(root[key]);
    if (row) rows.push(row);
  }
  const more = [...rows];
  for (const row of more) {
    for (const key of ["details", "customer", "order"]) {
      const child = asRecord(row[key]);
      if (child && !rows.includes(child)) rows.push(child);
    }
  }
  return rows;
}

function withAccountNumber(row: Record<string, unknown>) {
  const existing = accountDigits(row.account_number || row.accountNumber || row.number);
  if (existing.length >= 6 && existing.length <= 20) return row;
  if (typeof row.account === "string" || typeof row.account === "number") {
    const inline = accountDigits(row.account);
    if (inline.length >= 6 && inline.length <= 20) return { ...row, account_number: inline };
  }
  return row;
}

function accountRows(bucket: Record<string, unknown>) {
  const found: Record<string, unknown>[] = [];
  for (const key of ["account", "accounts", "virtual_account", "bank_account"]) {
    const value = bucket[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string" || typeof item === "number") found.push({ ...bucket, account_number: item });
        else {
          const row = asRecord(item);
          if (row) found.push(withAccountNumber(row));
        }
      }
    } else if (typeof value === "string" || typeof value === "number") {
      found.push({ ...bucket, account_number: value });
    } else {
      const row = asRecord(value);
      if (row) found.push(withAccountNumber(row));
    }
  }
  if (accountDigits(bucket.account_number || bucket.accountNumber).length >= 6) found.push(bucket);
  return found;
}

/** Reads only account fields Payscribe returned. A missing number is not invented. A missing bank stays blank. */
export function readPayscribeAccount(body: unknown): { ok: boolean; details: PayscribeAccount | null } {
  const root = asRecord(body);
  if (!root) return { ok: false, details: null };
  if (root.status === false || root.status === "false") return { ok: false, details: null };
  const statusCode = Number(root.status_code);
  if (Number.isFinite(statusCode) && statusCode >= 400) return { ok: false, details: null };
  let fallback: PayscribeAccount | null = null;
  for (const bucket of bucketsOf(root)) {
    for (const account of accountRows(bucket)) {
      const number = accountDigits(account.account_number || account.accountNumber || account.number);
      if (number.length < 6 || number.length > 20) continue;
      const bank = bankLabel(account) || bankLabel(bucket);
      const accountName = String(account.account_name || account.accountName || bucket.account_name || bucket.accountName || "").trim().slice(0, 120);
      const transactionId = String(bucket.trans_id || account.trans_id || bucket.transaction_id || root.trans_id || "").trim().slice(0, 80);
      const details: PayscribeAccount = {
        account: number,
        bank,
        accountName,
        expiresAt: expiryText(bucket) || expiryText(account) || expiryText(asRecord(root.data)) || expiryText(asRecord(root.message)),
        note: "",
        transactionId,
      };
      if (bank) return { ok: true, details };
      fallback ??= details;
    }
  }
  return fallback ? { ok: true, details: fallback } : { ok: false, details: null };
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
  const presented = String(signature || "").trim().toLowerCase().replace(/^(?:sha256|v1)=/, "");
  const expected = createHmac("sha256", secret).update(raw).digest("hex");
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(left, right);
}

/** Older deliveries sign the raw body, or timestamp + "." + body. Current docs sign timestamp + "." + event id + "." + body, with a v1= prefix. */
export function verifyPayscribeWebhook(raw: string, signature: string, secrets: string[], timestampHeader = "", eventId = "") {
  const stamp = String(timestampHeader || "").trim();
  const stampSeconds = /^\d{10}$/.test(stamp) ? Number(stamp) : 0;
  if (stamp && (!stampSeconds || Math.abs(Date.now() / 1000 - stampSeconds) > 300)) return false;
  const event = String(eventId || "").trim();
  for (const secret of secrets) {
    if (!secret) continue;
    if (payscribeSignatureOk(raw, signature, secret)) return true;
    if (stamp && payscribeSignatureOk(`${stamp}.${raw}`, signature, secret)) return true;
    if (stamp && event && payscribeSignatureOk(`${stamp}.${event}.${raw}`, signature, secret)) return true;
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
