/** Flutterwave Standard checkout rules. No network and no database.
 * Payments: POST https://api.flutterwave.com/v3/payments
 * Verify by id: GET https://api.flutterwave.com/v3/transactions/{id}/verify
 * Verify by tx_ref: GET https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=
 * Auth: Authorization: Bearer <FLW_SECRET_KEY>
 * Webhook authenticity: v3 verif-hash must equal FLW_SECRET_HASH.
 * v4 flutterwave-signature must be HMAC-SHA256 of the raw body, or the same secret hash.
 * Unsigned requests are rejected. Sandbox and live both use api.flutterwave.com; the secret selects the environment.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const FLUTTERWAVE_PAYMENTS_URL = "https://api.flutterwave.com/v3/payments";
export const FLUTTERWAVE_BANK_TRANSFER_URL = "https://api.flutterwave.com/v3/charges?type=bank_transfer";
export const FLUTTERWAVE_AUTH_URL = "https://api.flutterwave.com/v3/transactions?from=2020-01-01&to=2020-01-02&page=1";
export const FLUTTERWAVE_CHECKOUT_HOST = "checkout.flutterwave.com";

export const FLUTTERWAVE_UNAVAILABLE = "Wallet funding is temporarily unavailable. Please try again later.";
export const FLUTTERWAVE_PENDING = "Payment is still pending. Your wallet has not been credited yet.";
export const FLUTTERWAVE_DELAYED = "We could not confirm this payment yet. It stays pending and will be checked again. Your wallet was not credited.";
export const FLUTTERWAVE_FAILED = "This payment did not succeed. Your wallet was not credited.";
export const FLUTTERWAVE_CANCELLED = "Checkout was cancelled. Your wallet was not charged.";
export const FLUTTERWAVE_CREDITED = "Flutterwave confirmed the payment and your wallet was credited.";
export const FLUTTERWAVE_REVIEW = "This payment could not be matched to your wallet deposit. Nothing was added.";
export const FLUTTERWAVE_CHECKOUT_FAILED = "Flutterwave could not open checkout. Your wallet was not charged.";

export type FlutterwaveMode = "sandbox" | "live";
export type KeyMode = "unset" | "test" | "live" | "unknown";

export type FlutterwaveEnv = {
  mode: FlutterwaveMode | "";
  checkoutReady: boolean;
  reason: string;
  secretNote: string;
  publicWarning: string;
  publicKeySet: boolean;
  secretKeySet: boolean;
  secretHashSet: boolean;
  publicKeyMode: KeyMode;
  secretKeyMode: KeyMode;
  /** True only when the secret prefix matches FLW_ENV. Unknown prefixes are not a match. */
  credentialsMatch: boolean;
};

const SECRET_TOKEN = /FLWSECK(?:_TEST|_LIVE)?-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?/;
const PUBLIC_TOKEN = /FLWPUBK(?:_TEST|_LIVE)?-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?/;

function unwrapValue(value: string) {
  let key = String(value || "").replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").trim();
  for (let i = 0; i < 2; i += 1) {
    if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'")) || (key.startsWith("`") && key.endsWith("`"))) key = key.slice(1, -1).trim();
    else break;
  }
  return key;
}

/** Drops wrapping quotes, a copied "KEY=..." line, and invisible characters. Does not invent a key. */
export function normalizeFlutterwaveKey(value: string, kind: "secret" | "public"): string {
  let key = unwrapValue(value);
  key = key.replace(/^Bearer\s+/i, "").trim();
  const assigned = key.match(/^(?:FLW_(?:SECRET|PUBLIC)_KEY|FLUTTERWAVE_(?:SECRET|PUBLIC)_KEY)\s*=\s*(.+)$/i);
  if (assigned) key = unwrapValue(assigned[1]);
  const prefix = kind === "secret" ? "FLWSECK" : "FLWPUBK";
  if (key.startsWith(prefix)) return key;
  const token = key.match(kind === "secret" ? SECRET_TOKEN : PUBLIC_TOKEN);
  return token ? token[0] : key;
}

export function normalizeFlutterwaveHash(value: string): string {
  let hash = unwrapValue(value);
  const assigned = hash.match(/^(?:FLW_SECRET_HASH|FLUTTERWAVE_SECRET_HASH|SECRET_HASH)\s*[:=]\s*(.+)$/i);
  if (assigned) hash = unwrapValue(assigned[1]);
  return hash;
}

function firstEnv(env: NodeJS.ProcessEnv, names: string[]) {
  for (const name of names) {
    const value = env[name];
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

/** FLW_* remains the working name. FLUTTERWAVE_* is used only when the matching FLW_* value is empty. */
export function flutterwaveSecretValue(env: NodeJS.ProcessEnv = process.env) {
  return firstEnv(env, ["FLW_SECRET_KEY", "FLUTTERWAVE_SECRET_KEY"]);
}

export function flutterwavePublicValue(env: NodeJS.ProcessEnv = process.env) {
  return firstEnv(env, ["FLW_PUBLIC_KEY", "FLUTTERWAVE_PUBLIC_KEY"]);
}

export function flutterwaveConfiguredHash(env: NodeJS.ProcessEnv = process.env) {
  return normalizeFlutterwaveHash(firstEnv(env, ["FLW_SECRET_HASH", "FLUTTERWAVE_WEBHOOK_SECRET", "FLUTTERWAVE_SECRET_HASH"]));
}

export function flutterwaveBearer(env: NodeJS.ProcessEnv = process.env): string {
  return normalizeFlutterwaveKey(flutterwaveSecretValue(env), "secret");
}

function keyMode(value: string, kind: "secret" | "public"): KeyMode {
  const key = value.trim();
  if (!key) return "unset";
  if (kind === "secret") {
    if (key.startsWith("FLWSECK_TEST-") || key.startsWith("FLWSECK_TEST_")) return "test";
    if (key.startsWith("FLWSECK_LIVE-") || key.startsWith("FLWSECK_LIVE_") || key.startsWith("FLWSECK-")) return "live";
    return "unknown";
  }
  if (key.startsWith("FLWPUBK_TEST-") || key.startsWith("FLWPUBK_TEST_")) return "test";
  if (key.startsWith("FLWPUBK_LIVE-") || key.startsWith("FLWPUBK_LIVE_") || key.startsWith("FLWPUBK-")) return "live";
  return "unknown";
}

export function readFlutterwaveEnv(env: NodeJS.ProcessEnv = process.env): FlutterwaveEnv {
  const raw = unwrapValue(firstEnv(env, ["FLW_ENV", "FLUTTERWAVE_ENV"])).toLowerCase();
  const mode: FlutterwaveMode | "" = raw === "sandbox" || raw === "test" ? "sandbox" : raw === "live" || raw === "production" || raw === "prod" ? "live" : "";
  const publicKey = normalizeFlutterwaveKey(flutterwavePublicValue(env), "public");
  const secret = normalizeFlutterwaveKey(flutterwaveSecretValue(env), "secret");
  const hash = flutterwaveConfiguredHash(env);
  const publicKeyMode = keyMode(publicKey, "public");
  const secretKeyMode = keyMode(secret, "secret");
  const expected = mode === "sandbox" ? "test" : mode === "live" ? "live" : "";
  const credentialsMatch = !!expected && secretKeyMode === expected;
  let reason = "";
  let secretNote = "";
  if (!mode) reason = "FLW_ENV must be sandbox or live.";
  else if (!secret) reason = "FLW_SECRET_KEY is not set.";
  else if (secretKeyMode !== "unknown" && secretKeyMode !== expected) reason = mode === "sandbox" ? "FLW_ENV is sandbox, but the secret key is a live key." : "FLW_ENV is live, but the secret key is a test key.";
  else if (secretKeyMode === "unknown") secretNote = "FLW_SECRET_KEY is set, but it does not use the FLWSECK prefix. Hosted checkout does not use the encryption key. Customers can pay only if Flutterwave accepts this secret.";
  let publicWarning = "";
  if (publicKey && expected && publicKeyMode === "unknown") publicWarning = "FLW_PUBLIC_KEY is set, but it is not a Flutterwave public key. Hosted checkout does not use it and this does not turn payments off.";
  else if (publicKey && expected && publicKeyMode !== expected) publicWarning = mode === "sandbox" ? "FLW_PUBLIC_KEY is a live key while FLW_ENV is sandbox. Hosted checkout does not use it and this does not turn payments off." : "FLW_PUBLIC_KEY is a test key while FLW_ENV is live. Hosted checkout does not use it and this does not turn payments off.";
  return {
    mode,
    checkoutReady: reason === "",
    reason,
    secretNote,
    publicWarning,
    publicKeySet: publicKey.length > 0,
    secretKeySet: secret.length > 0,
    secretHashSet: hash.length > 0,
    publicKeyMode,
    secretKeyMode,
    credentialsMatch,
  };
}

export type FlutterwaveAuthState = "ok" | "rejected" | "unreachable" | "skipped";

/** Secret sent to api.flutterwave.com. Empty when sandbox would otherwise use a live key, or live would use a test key. */
export function flutterwaveOutboundSecret(env: NodeJS.ProcessEnv = process.env): string {
  const cfg = readFlutterwaveEnv(env);
  if (!cfg.checkoutReady) return "";
  if (cfg.mode === "sandbox" && cfg.secretKeyMode === "live") return "";
  if (cfg.mode === "live" && cfg.secretKeyMode === "test") return "";
  return normalizeFlutterwaveKey(flutterwaveSecretValue(env), "secret");
}
export function customerCanFund(env: FlutterwaveEnv, authState: FlutterwaveAuthState) {
  return env.checkoutReady && authState === "ok";
}

/** Maps a Flutterwave read response to a connection result. Does not include the response body. */
export function flutterwaveAuthState(http: number, body: { status?: string; message?: string } | null): FlutterwaveAuthState {
  const status = String(body?.status || "");
  const message = String(body?.message || "");
  const authFailure = http === 401 || http === 403 || /authoriz|unauthor|invalid (?:api |secret |authorization )?key|authentication failed/i.test(message);
  if (authFailure) return "rejected";
  if (http === 200 && status === "success") return "ok";
  if ((http === 200 || http === 404) && /no transactions?|transactions? not found|could not find any transaction/i.test(message)) return "ok";
  return "unreachable";
}

export function flutterwaveVerifyByIdUrl(id: string) {
  return `https://api.flutterwave.com/v3/transactions/${id}/verify`;
}

export function flutterwaveVerifyByReferenceUrl(txRef: string) {
  return `https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=${encodeURIComponent(txRef)}`;
}

/** Constant-time match after the same trim used on FLW_SECRET_HASH. Different secrets never match. */
export function flutterwaveHashOk(header: string | null, secretHash: string) {
  const left = normalizeFlutterwaveHash(String(header || ""));
  const right = normalizeFlutterwaveHash(String(secretHash || ""));
  if (!left || !right) return false;
  const a = createHash("sha256").update(left).digest();
  const b = createHash("sha256").update(right).digest();
  return timingSafeEqual(a, b);
}

export type FlutterwaveWebhookHeader = { name: string; value: string };

export type FlutterwaveWebhookVerdict = {
  ok: boolean;
  reason: "ok" | "hash-missing" | "header-missing" | "mismatch";
  header: string;
  headerLen: number;
  hashLen: number;
  seen: string;
};

/** Accepts a v3 verif-hash or a v4 flutterwave-signature. A wrong verif-hash does not fall through. */
export function verifyFlutterwaveWebhook(raw: string, headers: FlutterwaveWebhookHeader[], secretHash: string): FlutterwaveWebhookVerdict {
  const hash = normalizeFlutterwaveHash(secretHash);
  const hashLen = Buffer.byteLength(hash);
  const seen = [...new Set(headers.map((item) => item.name.toLowerCase()).filter(Boolean))].slice(0, 8).join(",");
  const pick = (name: string) => {
    const row = headers.find((item) => item.name.toLowerCase() === name);
    return row ? normalizeFlutterwaveHash(row.value) : "";
  };
  if (!hash) return { ok: false, reason: "hash-missing", header: "", headerLen: 0, hashLen: 0, seen };
  const verif = pick("verif-hash") || pick("verif_hash");
  if (verif) {
    const ok = flutterwaveHashOk(verif, hash);
    return { ok, reason: ok ? "ok" : "mismatch", header: "verif-hash", headerLen: Buffer.byteLength(verif), hashLen, seen };
  }
  const signature = pick("flutterwave-signature");
  if (signature) {
    let hmacOk = false;
    try {
      const mac = createHmac("sha256", hash).update(raw).digest("base64");
      const hex = createHmac("sha256", hash).update(raw).digest("hex");
      hmacOk = flutterwaveHashOk(signature, mac) || flutterwaveHashOk(signature, hex);
    } catch {
      hmacOk = false;
    }
    const ok = flutterwaveHashOk(signature, hash) || hmacOk;
    return { ok, reason: ok ? "ok" : "mismatch", header: "flutterwave-signature", headerLen: Buffer.byteLength(signature), hashLen, seen };
  }
  return { ok: false, reason: "header-missing", header: "", headerLen: 0, hashLen, seen };
}

export function hostedCheckoutUrl(link: string) {
  try {
    const url = new URL(link);
    if (url.protocol !== "https:" || url.hostname !== FLUTTERWAVE_CHECKOUT_HOST) return "";
    return url.toString();
  } catch {
    return "";
  }
}

export function isFlutterwaveReference(value: string) {
  return /^fw_[a-f0-9]{16,32}$/.test(value);
}

export function isFlutterwaveTransactionId(value: string) {
  return /^[0-9]{1,20}$/.test(value);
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

export type SafeFlutterwaveTx = {
  id: string;
  txRef: string;
  flwRef: string;
  status: string;
  amount: number | null;
  chargedAmount: number | null;
  currency: string;
  paymentType: string;
  email: string;
  metaUserId: string;
  createdAt: string;
};

const PAYMENT_TYPES = new Set(["card", "banktransfer", "ussd", "account", "internetbanking", "nqr", "enaira", "opay", "bank"]);

export function safePaymentType(value: unknown) {
  const raw = String(value || "").toLowerCase().replace(/[^a-z]/g, "").slice(0, 24);
  if (!raw) return "";
  return PAYMENT_TYPES.has(raw) ? raw : "other";
}

function safeToken(value: unknown, max: number) {
  const raw = String(value || "").trim().slice(0, max);
  if (!raw || /^\d{12,19}$/.test(raw)) return "";
  return /^[A-Za-z0-9_./-]{1,80}$/.test(raw) ? raw.slice(0, max) : "";
}

function metaUserId(meta: unknown) {
  let bag: Record<string, unknown> | null = null;
  if (typeof meta === "string") {
    try {
      const parsed = JSON.parse(meta) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) bag = parsed as Record<string, unknown>;
    } catch {
      bag = null;
    }
  } else if (meta && typeof meta === "object" && !Array.isArray(meta)) bag = meta as Record<string, unknown>;
  if (!bag) return "";
  return String(bag.user_id || bag.userId || "").trim().slice(0, 80);
}

/** Reads a verify response or webhook data object and drops card / auth fields. */
export function readSafeTransaction(data: unknown): SafeFlutterwaveTx | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const row = data as Record<string, unknown>;
  const id = String(row.id ?? "").trim();
  if (!isFlutterwaveTransactionId(id)) return null;
  const customer = row.customer && typeof row.customer === "object" ? row.customer as Record<string, unknown> : {};
  const amount = nairaKobo(row.amount);
  const charged = nairaKobo(row.charged_amount);
  return {
    id,
    txRef: String(row.tx_ref || "").trim().slice(0, 80),
    flwRef: safeToken(row.flw_ref, 80),
    status: String(row.status || "").trim().toLowerCase().slice(0, 40),
    amount: amount === null ? null : amount / 100,
    chargedAmount: charged === null ? null : charged / 100,
    currency: String(row.currency || "").trim().toUpperCase().slice(0, 8),
    paymentType: safePaymentType(row.payment_type),
    email: String(customer.email || "").trim().toLowerCase().slice(0, 180),
    metaUserId: metaUserId(row.meta),
    createdAt: String(row.created_at || "").trim().slice(0, 40),
  };
}

export function readVerifyBody(body: unknown): { apiStatus: string; tx: SafeFlutterwaveTx | null; notFound: boolean } {
  if (!body || typeof body !== "object") return { apiStatus: "", tx: null, notFound: false };
  const root = body as { status?: unknown; message?: unknown; data?: unknown };
  const apiStatus = String(root.status || "").trim().toLowerCase();
  const message = String(root.message || "").toLowerCase();
  const notFound = apiStatus === "error" && /not found|no transaction/.test(message);
  if (apiStatus !== "success") return { apiStatus, tx: null, notFound };
  return { apiStatus, tx: readSafeTransaction(root.data), notFound: false };
}

export type FlutterwaveWebhook = {
  event: string;
  id: string;
  txRef: string;
  status: string;
};

export function readFlutterwaveWebhook(raw: string): FlutterwaveWebhook | null {
  try {
    const body = JSON.parse(raw) as { event?: unknown; data?: unknown };
    const data = body?.data && typeof body.data === "object" ? body.data as Record<string, unknown> : {};
    return {
      event: String(body?.event || "").trim().slice(0, 80),
      id: String(data.id ?? "").trim(),
      txRef: String(data.tx_ref || "").trim().slice(0, 80),
      status: String(data.status || "").trim().toLowerCase().slice(0, 40),
    };
  } catch {
    return null;
  }
}

export function paymentPhase(status: string): "successful" | "failed" | "cancelled" | "pending" | "reversed" | "unknown" {
  if (status === "successful") return "successful";
  if (status === "cancelled" || status === "canceled") return "cancelled";
  if (status === "failed" || status === "failure" || status === "void" || status === "voided") return "failed";
  if (status === "reversed" || status === "refunded") return "reversed";
  if (status === "pending" || status === "processing") return "pending";
  return "unknown";
}

/** HTTP status for a webhook Flutterwave should stop retrying, or retry. */
export function flutterwaveWebhookHttp(input: { signatureOk: boolean; event: string; phase: "credited" | "failed" | "cancelled" | "pending" | "delayed" | "review" | "ignored" }) {
  if (!input.signatureOk) return 401;
  if (input.event && input.event !== "charge.completed") return 200;
  if (input.phase === "pending" || input.phase === "delayed") return 503;
  return 200;
}

/** Formats a stored Nigerian number for the bank-transfer charge. Does not invent digits. */
export function flutterwavePhone(value: string) {
  const raw = String(value || "").replace(/[^\d+]/g, "");
  if (/^\+\d{8,16}$/.test(raw)) return raw;
  if (/^234\d{10}$/.test(raw)) return `+${raw}`;
  if (/^0\d{10}$/.test(raw)) return `+234${raw.slice(1)}`;
  return "";
}

export function flutterwaveFullName(value: string) {
  const name = String(value || "").replace(/\s+/g, " ").trim().slice(0, 120);
  return name.length >= 2 ? name : "";
}

/** v3 NGN bank transfer narration. This is not the bank-resolved account name. */
export function flutterwaveNarration(fullName: string) {
  const name = flutterwaveFullName(fullName);
  if (!name) return "";
  const suffix = " - Flutterwave";
  return `${name.slice(0, 100 - suffix.length)}${suffix}`;
}

export type BankTransferDetails = {
  account: string;
  bank: string;
  accountName: string;
  amount: number | null;
  expiresAt: string;
  note: string;
  transferReference: string;
  transactionId: string;
};

function authBag(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const root = body as { status?: unknown; data?: unknown; meta?: unknown };
  const data = root.data && typeof root.data === "object" ? root.data as Record<string, unknown> : {};
  const meta = (root.meta && typeof root.meta === "object" ? root.meta : data.meta) as Record<string, unknown> | undefined;
  const authorization = meta && typeof meta === "object" && meta.authorization && typeof meta.authorization === "object"
    ? meta.authorization as Record<string, unknown>
    : null;
  return { status: String(root.status || "").trim().toLowerCase(), data, authorization };
}

/** Reads only account details Flutterwave returned. Missing fields stay blank. */
export function readBankTransferCharge(body: unknown): { ok: boolean; details: BankTransferDetails | null } {
  const parsed = authBag(body);
  if (!parsed || parsed.status !== "success" || !parsed.authorization) return { ok: false, details: null };
  const auth = parsed.authorization;
  const account = String(auth.transfer_account || "").replace(/\D/g, "");
  const bank = String(auth.transfer_bank || "").trim().slice(0, 80);
  if (account.length < 6 || account.length > 20 || !bank) return { ok: false, details: null };
  const accountName = String(auth.account_name || auth.accountname || auth.beneficiary_name || "").trim().slice(0, 120);
  const amount = nairaKobo(auth.transfer_amount);
  const expiresAt = String(auth.account_expiration || "").trim().slice(0, 40);
  return {
    ok: true,
    details: {
      account,
      bank,
      accountName,
      amount: amount === null ? null : amount / 100,
      expiresAt,
      note: String(auth.transfer_note || "").trim().slice(0, 180),
      transferReference: String(auth.transfer_reference || "").trim().slice(0, 80),
      transactionId: isFlutterwaveTransactionId(String(parsed.data.id ?? "")) ? String(parsed.data.id) : "",
    },
  };
}

/** Flutterwave sends "YYYY-MM-DD HH:mm:ss" with no zone. The clock time is kept as UTC milliseconds for a countdown. */
export function parseFlutterwaveExpiry(value: string) {
  const match = String(value || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/);
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
  return Number.isFinite(ms) ? ms : null;
}

export type TransferPhase = "awaiting" | "processing" | "successful" | "failed" | "expired" | "cancelled";

export function transferCustomerStatus(status: string, expiresAt: string, now = Date.now()): { phase: TransferPhase; label: string } {
  if (status === "credited") return { phase: "successful", label: "Payment successful" };
  if (status === "failed") return { phase: "failed", label: "Payment failed" };
  if (status === "cancelled") return { phase: "cancelled", label: "Payment cancelled" };
  if (status === "pending_credit") return { phase: "processing", label: "Payment processing" };
  const expires = parseFlutterwaveExpiry(expiresAt);
  if (status === "awaiting" && expires !== null && expires <= now) return { phase: "expired", label: "Payment expired" };
  if (status === "awaiting") return { phase: "awaiting", label: "Awaiting bank transfer" };
  return { phase: "processing", label: "Payment processing" };
}
