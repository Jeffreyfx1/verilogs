import { createHash, randomBytes } from "node:crypto";
import { getSql } from "@/lib/db";
import { creditBalance } from "@/lib/shop-wallet.server";
import type { DepositStatus } from "@/lib/paystack-deposit";
import {
  PAYSCRIBE_ACCOUNT_FAILED,
  PAYSCRIBE_ALREADY_OPENING,
  PAYSCRIBE_AMOUNT_REJECTED,
  PAYSCRIBE_CANCELLED,
  PAYSCRIBE_CHECKOUT_FAILED,
  PAYSCRIBE_CREDITED,
  PAYSCRIBE_DELAYED,
  PAYSCRIBE_EXPIRED,
  PAYSCRIBE_FAILED,
  PAYSCRIBE_PENDING,
  PAYSCRIBE_REVIEW,
  PAYSCRIBE_UNAVAILABLE,
  isPayscribeReference,
  payscribeAuthState,
  payscribeCustomerStatus,
  payscribeFullName,
  payscribeOutboundSecret,
  payscribePhone,
  payscribeProviderNote,
  payscribeRequestSignature,
  payscribeSignPath,
  payscribeSigningSecret,
  payscribeWebhookSecrets,
  PAYSCRIBE_TRANSFER_MAX,
  parsePayscribeExpiry,
  readPayscribeAccount,
  readPayscribeCheckout,
  readPayscribeEnv,
  readPayscribeVerification,
  readPayscribeWebhook,
  sameNaira,
  verifyPayscribeWebhook,
  type PayscribeAuthState,
  type SafePayscribeTx,
} from "@/lib/payscribe";

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
let fetcher: Fetcher = (url, init) => fetch(url, init);

export function setPayscribeFetcher(next: Fetcher | null) {
  fetcher = next || ((url, init) => fetch(url, init));
}

type AuthProbe = { state: PayscribeAuthState; http: number; checkedAt: string; detail: string };
let authCache: { stamp: string; at: number; result: AuthProbe } | null = null;

export function clearPayscribeAuthCache() {
  authCache = null;
}

function endpoint(path: string) {
  const base = readPayscribeEnv().baseUrl;
  if (!base) return "";
  return new URL(path.replace(/^\//, ""), base).toString();
}

/** Confirms the secret is accepted. Does not create a payment. A live secret is not sent while PAYSCRIBE_ENV is sandbox. */
export async function probePayscribeAuth(): Promise<AuthProbe> {
  const checkedAt = new Date().toISOString();
  const cfg = readPayscribeEnv();
  const secret = payscribeOutboundSecret();
  if (!secret) {
    const result: AuthProbe = { state: "skipped", http: 0, checkedAt, detail: cfg.reason || "The Payscribe secret was not sent." };
    if (cfg.secretKeySet && cfg.secretKeyMode !== "unknown") {
      console.error(`payscribe endpoint=GET /requery status=0 name=auth message=skipped mode=${cfg.mode || "unset"} secret=${cfg.secretKeyMode}`);
    }
    return result;
  }
  const stamp = createHash("sha256").update(`${cfg.baseUrl}:${secret}:${payscribeSigningSecret()}`).digest("hex").slice(0, 16);
  if (authCache && authCache.stamp === stamp && Date.now() - authCache.at < 120000) return authCache.result;
  const got = await payscribeGet("requery?trans_id=verilogs-auth-probe");
  const note = payscribeProviderNote(got.body);
  const state = got.http ? payscribeAuthState(got.http, got.body) : "unreachable" as const;
  const result: AuthProbe = { state, http: got.http, checkedAt, detail: state === "ok" ? "" : note };
  authCache = { stamp, at: Date.now(), result };
  if (result.state !== "ok") console.error(`payscribe endpoint=GET /requery status=${result.http} name=auth message=${result.state} mode=${cfg.mode || "unset"} secret=${cfg.secretKeyMode} detail=${note || "none"} signed=${payscribeSigningSecret() ? "yes" : "no"}`);
  return result;
}

export async function latestPayscribeSignals() {
  const sql = await getSql();
  let webhook: "unset" | "ready" | "rejected" | "received" | "failed" = readPayscribeEnv().webhookSecretSet || readPayscribeEnv().secretKeySet ? "ready" : "unset";
  let webhookAt = "";
  let webhookError = "";
  try {
    const rows = await sql.query<{ status: string; created_at: string; error: string }>(
      "select status, created_at, error from shop_webhook_events where provider = 'payscribe' order by created_at desc limit 1",
    );
    const row = rows[0];
    if (row) {
      webhookAt = String(row.created_at || "").slice(0, 40);
      webhookError = String(row.error || "").replace(/[\r\n]/g, " ").replace(/ps_sk_[A-Za-z0-9_-]*/gi, "[redacted]").slice(0, 180);
      webhook = row.status === "rejected" ? "rejected" : row.status === "failed" ? "failed" : "received";
    }
  } catch {
    webhook = "unset";
  }
  let lastRecover = "";
  let pendingUncredited = 0;
  try {
    const audits = await sql.query<{ created_at: string; target: string }>(
      "select created_at, target from shop_admin_log where action in ('payscribe.recover', 'payscribe.reconcile') order by created_at desc limit 1",
    );
    if (audits[0]) lastRecover = `${String(audits[0].created_at || "").slice(0, 40)} ${String(audits[0].target || "").slice(0, 120)}`.trim();
    const pending = await sql.query<{ count: number }>(
      "select count(*)::int as count from shop_deposits where provider = 'payscribe' and status in ('awaiting', 'pending_credit', 'needs_reconciliation')",
    );
    pendingUncredited = Number(pending[0]?.count) || 0;
  } catch {
    lastRecover = "";
  }
  return { webhook, webhookAt, webhookError, lastRecover, pendingUncredited };
}

export type PayscribePhase = "credited" | "failed" | "cancelled" | "pending" | "delayed" | "review";

export type PayscribeSettle = {
  status: DepositStatus | "cancelled";
  phase: PayscribePhase;
  userId: string;
  amount: number;
  charge: number;
  applied: boolean;
  balance: number;
  productId: string;
  reference: string;
  message: string;
  http: number;
};

const emptySettle = (reference: string, phase: PayscribePhase, message: string, http = 200): PayscribeSettle => ({
  status: phase === "failed" || phase === "cancelled" ? "failed" : phase === "credited" ? "credited" : phase === "review" ? "needs_reconciliation" : "awaiting",
  phase,
  userId: "",
  amount: 0,
  charge: 0,
  applied: false,
  balance: 0,
  productId: "",
  reference,
  message,
  http,
});

type DepositRow = {
  reference: string;
  user_id: string;
  credit: number;
  charge: number;
  product_id: string;
  status: string;
  provider: string;
  gateway_tx_id: string;
  transfer_account: string;
};

async function accountEmail(userId: string) {
  if (!userId) return "";
  const sql = await getSql();
  const rows = await sql.query<{ email: string }>(
    `select coalesce(person->>'email', '') as email
     from shop_state, jsonb_array_elements(coalesce(doc::jsonb->'users', '[]'::jsonb)) person
     where id = 'main' and person->>'id' = $1 limit 1`,
    [userId],
  );
  return String(rows[0]?.email || "").trim().toLowerCase();
}

async function loadDeposit(reference: string) {
  const sql = await getSql();
  const rows = await sql.query<DepositRow>(
    `select reference, user_id, credit, charge, product_id, status, provider,
            coalesce(gateway_tx_id, '') as gateway_tx_id,
            coalesce(transfer_account, '') as transfer_account
     from shop_deposits where reference = $1`,
    [reference],
  );
  return rows[0] || null;
}

async function touchDeposit(input: {
  reference: string;
  status: DepositStatus | "cancelled";
  gatewayStatus: string;
  gatewayTxId: string;
  paymentType: string;
  verifiedAmount: number;
  detail: string;
  ledgerRef?: string;
}) {
  const sql = await getSql();
  await sql.query(
    `update shop_deposits set
       status = case when status = 'credited' and $2 <> 'credited' then status else $2 end,
       gateway_status = case when $3 <> '' then $3 else gateway_status end,
       gateway_tx_id = case when $4 <> '' then $4 else gateway_tx_id end,
       payment_type = case when $5 <> '' then $5 else payment_type end,
       verified_amount = case when $6 > 0 then $6 else verified_amount end,
       currency = 'NGN',
       ledger_ref = case when $7 <> '' then $7 else ledger_ref end,
       detail = $8,
       open_slot = case when $2 in ('awaiting', 'pending_credit') then open_slot else null end,
       last_verify_at = now(),
       verify_attempts = verify_attempts + 1,
       updated_at = now()
     where reference = $1 and provider = 'payscribe'`,
    [
      input.reference,
      input.status,
      input.gatewayStatus.slice(0, 40),
      input.gatewayTxId.slice(0, 80),
      input.paymentType.slice(0, 24),
      Math.round(input.verifiedAmount || 0),
      input.ledgerRef || "",
      input.detail.slice(0, 240),
    ],
  );
}

export async function ownedPayscribeDeposit(reference: string, userId: string) {
  const clean = String(reference || "").trim();
  if (!isPayscribeReference(clean) || !userId) return false;
  const row = await loadDeposit(clean);
  return !!row && row.provider === "payscribe" && row.user_id === userId;
}

/** Credits at most once. The ledger reference payscribe:<deposit reference> is unique. */
export async function settlePayscribeDeposit(reference: string, tx: SafePayscribeTx | null, failure: "unavailable" | "not_found" | "mismatch" | "pending" | "failed" | "" = ""): Promise<PayscribeSettle> {
  const clean = String(reference || "").trim();
  if (!isPayscribeReference(clean)) return emptySettle(clean, "review", PAYSCRIBE_REVIEW);
  const row = await loadDeposit(clean);
  if (!row || row.provider !== "payscribe") return emptySettle(clean, "review", "That payment reference was not found.", 200);
  const ledgerRef = `payscribe:${clean}`;
  const sql = await getSql();
  if (row.status === "credited") {
    const balanceRows = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = $1", [row.user_id]);
    return {
      status: "credited",
      phase: "credited",
      userId: row.user_id,
      amount: Number(row.credit) || 0,
      charge: Number(row.charge) || 0,
      applied: false,
      balance: Number(balanceRows[0]?.balance) || 0,
      productId: row.product_id || "",
      reference: clean,
      message: "This payment was already credited.",
      http: 200,
    };
  }
  const keepCancelled = async (detail: string, gatewayStatus: string) => {
    await touchDeposit({
      reference: clean, status: "cancelled", gatewayStatus, gatewayTxId: tx?.id || "", paymentType: "",
      verifiedAmount: tx?.amount || 0, detail,
    });
    return { ...emptySettle(clean, "cancelled", PAYSCRIBE_CANCELLED), userId: row.user_id, amount: Number(row.credit) || 0, charge: Number(row.charge) || 0, productId: row.product_id || "" };
  };
  if (!tx || failure === "unavailable" || failure === "not_found" || failure === "pending") {
    if (row.status === "cancelled") return keepCancelled(PAYSCRIBE_CANCELLED, failure || "pending");
    const phase = failure === "unavailable" ? "delayed" : "pending";
    await touchDeposit({
      reference: clean, status: "awaiting", gatewayStatus: failure || "pending", gatewayTxId: tx?.id || "", paymentType: "",
      verifiedAmount: 0, detail: phase === "delayed" ? PAYSCRIBE_DELAYED : PAYSCRIBE_PENDING,
    });
    return { ...emptySettle(clean, phase, phase === "delayed" ? PAYSCRIBE_DELAYED : PAYSCRIBE_PENDING, 503), userId: row.user_id, amount: Number(row.credit) || 0, charge: Number(row.charge) || 0, productId: row.product_id || "" };
  }
  if (failure === "mismatch" || (tx.reference && isPayscribeReference(tx.reference) && tx.reference !== clean) || (row.gateway_tx_id && tx.id && row.gateway_tx_id !== tx.id)) {
    await touchDeposit({
      reference: clean, status: "needs_reconciliation", gatewayStatus: "mismatch", gatewayTxId: tx.id, paymentType: "",
      verifiedAmount: tx.amount || 0, detail: "Verified transaction does not match this deposit.",
    });
    return { ...emptySettle(clean, "review", PAYSCRIBE_REVIEW), userId: row.user_id };
  }
  if (failure === "failed" || tx.status === "failed" || tx.status === "cancelled" || tx.status === "canceled" || tx.status === "expired" || tx.status === "reversed") {
    if (row.status === "cancelled") return keepCancelled(PAYSCRIBE_CANCELLED, tx.status || "failed");
    const expired = tx.status === "expired";
    const cancelled = tx.status === "cancelled" || tx.status === "canceled";
    await touchDeposit({
      reference: clean, status: cancelled ? "cancelled" : "failed", gatewayStatus: tx.status || "failed", gatewayTxId: tx.id, paymentType: "",
      verifiedAmount: tx.amount || 0, detail: expired ? PAYSCRIBE_EXPIRED : cancelled ? PAYSCRIBE_CANCELLED : PAYSCRIBE_FAILED,
    });
    const phase = cancelled ? "cancelled" : "failed";
    return { ...emptySettle(clean, phase, expired ? PAYSCRIBE_EXPIRED : cancelled ? PAYSCRIBE_CANCELLED : PAYSCRIBE_FAILED), userId: row.user_id, amount: Number(row.credit) || 0, charge: Number(row.charge) || 0, productId: row.product_id || "" };
  }
  const charge = Number(row.charge) || 0;
  const credit = Number(row.credit) || 0;
  const email = await accountEmail(row.user_id);
  const amountOk = tx.amount !== null && sameNaira(tx.amount, charge);
  const currencyOk = !tx.currency || tx.currency === "NGN";
  const emailOk = !tx.email || !email || tx.email === email;
  const metaOk = !tx.metaUserId || tx.metaUserId === row.user_id;
  const accountOk = !tx.account || !row.transfer_account || tx.account === row.transfer_account;
  if (!amountOk || !currencyOk || !emailOk || !metaOk || !accountOk || credit < 100 || credit > charge) {
    await touchDeposit({
      reference: clean, status: "needs_reconciliation", gatewayStatus: "successful", gatewayTxId: tx.id, paymentType: "",
      verifiedAmount: tx.amount || 0, detail: !amountOk ? "Verified amount does not match the expected charge." : !currencyOk ? "Only a naira payment can fund the wallet." : "Verified customer does not match this deposit.",
    });
    return { ...emptySettle(clean, "review", PAYSCRIBE_REVIEW), userId: row.user_id, amount: credit, charge, productId: row.product_id || "" };
  }
  if (tx.id) {
    const other = await sql.query<{ reference: string }>(
      "select reference from shop_deposits where provider = 'payscribe' and gateway_tx_id = $1 and status = 'credited' and reference <> $2 limit 1",
      [tx.id, clean],
    );
    if (other[0]) {
      await touchDeposit({
        reference: clean, status: "needs_reconciliation", gatewayStatus: "duplicate", gatewayTxId: tx.id, paymentType: "",
        verifiedAmount: charge, detail: "This Payscribe transaction was already credited on another deposit.",
      });
      return { ...emptySettle(clean, "review", PAYSCRIBE_REVIEW), userId: row.user_id };
    }
  }
  const prior = await sql.query<{ ref: string }>("select ref from shop_ledger where ref = $1", [ledgerRef]);
  if (prior[0]) {
    await touchDeposit({
      reference: clean, status: "credited", gatewayStatus: "successful", gatewayTxId: tx.id, paymentType: "",
      verifiedAmount: charge, detail: "Already credited from this Payscribe reference.", ledgerRef,
    });
    const balanceRows = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = $1", [row.user_id]);
    return { status: "credited", phase: "credited", userId: row.user_id, amount: credit, charge, applied: false, balance: Number(balanceRows[0]?.balance) || 0, productId: row.product_id || "", reference: clean, message: "This payment was already credited.", http: 200 };
  }
  await touchDeposit({
    reference: clean, status: "pending_credit", gatewayStatus: "successful", gatewayTxId: tx.id, paymentType: "",
    verifiedAmount: charge, detail: "Payscribe confirmed the payment. Wallet credit is in progress.",
  });
  const moved = await creditBalance(row.user_id, credit, ledgerRef, `Wallet top up ${clean}`, "topup").catch(() => null);
  if (!moved || !moved.ok) {
    await touchDeposit({
      reference: clean, status: moved ? "needs_reconciliation" : "pending_credit", gatewayStatus: "successful", gatewayTxId: tx.id, paymentType: "",
      verifiedAmount: charge, detail: "Wallet credit did not finish. It will be retried. The reference was not credited twice.",
    });
    return { ...emptySettle(clean, moved ? "review" : "delayed", moved ? PAYSCRIBE_REVIEW : PAYSCRIBE_DELAYED, moved ? 200 : 503), userId: row.user_id, amount: credit, charge, productId: row.product_id || "" };
  }
  await touchDeposit({
    reference: clean, status: "credited", gatewayStatus: "successful", gatewayTxId: tx.id, paymentType: "",
    verifiedAmount: charge, detail: moved.applied ? PAYSCRIBE_CREDITED : "Already credited from this Payscribe reference.", ledgerRef,
  });
  return {
    status: "credited",
    phase: "credited",
    userId: row.user_id,
    amount: credit,
    charge,
    applied: moved.applied,
    balance: moved.balance,
    productId: row.product_id || "",
    reference: clean,
    message: moved.applied ? PAYSCRIBE_CREDITED : "This payment was already credited.",
    http: 200,
  };
}

async function payscribeSend(method: "GET" | "POST", url: string, payload: string, signed: boolean) {
  const secret = payscribeOutboundSecret();
  const headers: Record<string, string> = { Authorization: `Bearer ${secret}`, Accept: "application/json" };
  if (method === "POST") headers["Content-Type"] = "application/json";
  if (signed) {
    const signing = payscribeSigningSecret();
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const nonce = randomBytes(16).toString("hex");
    headers["X-Payscribe-Timestamp"] = timestamp;
    headers["X-Payscribe-Nonce"] = nonce;
    headers["X-Payscribe-Signature"] = payscribeRequestSignature({
      secret: signing,
      method,
      path: payscribeSignPath(url),
      body: payload,
      timestamp,
      nonce,
    });
  }
  const res = await fetcher(url, {
    method,
    headers,
    body: method === "POST" ? payload : undefined,
    signal: AbortSignal.timeout(method === "GET" ? 15000 : 20000),
  });
  const raw = await res.text();
  let parsed: unknown = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  return { network: true as const, ok: res.ok, http: res.status, body: parsed, raw };
}

/** Signs when a signing secret is set. If the dashboard has signing turned off, retries that one request unsigned. */
async function payscribeCall(method: "GET" | "POST", path: string, body?: unknown) {
  const secret = payscribeOutboundSecret();
  const url = endpoint(path);
  if (!secret || !url) return { network: false as const, ok: false as const, http: 0, body: null, raw: "" };
  const payload = body === undefined ? "" : JSON.stringify(body);
  const canSign = payscribeSigningSecret().length > 0;
  try {
    let result = await payscribeSend(method, url, payload, canSign);
    if (canSign && /request signing is not turned on/i.test(payscribeProviderNote(result.body))) {
      result = await payscribeSend(method, url, payload, false);
    }
    return result;
  } catch {
    return { network: false as const, ok: false as const, http: 0, body: null, raw: "" };
  }
}

async function payscribeGet(path: string) {
  const result = await payscribeCall("GET", path);
  if (!result.network) return { ok: false as const, http: 0, body: null };
  return { ok: true as const, http: result.http, body: result.body };
}

async function payscribePost(path: string, body: unknown) {
  const result = await payscribeCall("POST", path, body);
  return { ok: result.ok, http: result.http, body: result.body, raw: result.raw };
}

/** Reads a Payscribe transaction and does not credit a wallet. */
export async function inspectPayscribePayment(reference: string) {
  const clean = String(reference || "").trim();
  if (!clean) return "missing";
  const got = await payscribeGet(`requery?trans_id=${encodeURIComponent(clean)}`);
  if (!got.ok) return "unavailable";
  return readPayscribeVerification(got.http, got.body).state;
}

export async function verifyAndSettlePayscribe(reference: string) {
  const clean = String(reference || "").trim();
  if (!isPayscribeReference(clean)) return settlePayscribeDeposit(clean, null, "mismatch");
  const row = await loadDeposit(clean);
  if (!row || row.provider !== "payscribe") return settlePayscribeDeposit(clean, null, "mismatch");
  const key = row.gateway_tx_id || clean;
  const got = await payscribeGet(`requery?trans_id=${encodeURIComponent(key)}`);
  if (!got.ok) return settlePayscribeDeposit(clean, null, "unavailable");
  const parsed = readPayscribeVerification(got.http, got.body);
  if (parsed.state === "pending") return settlePayscribeDeposit(clean, parsed.tx, "pending");
  if (parsed.state === "not_found") return settlePayscribeDeposit(clean, null, "not_found");
  if (parsed.state === "unavailable") return settlePayscribeDeposit(clean, null, "unavailable");
  if (parsed.state === "failed") return settlePayscribeDeposit(clean, parsed.tx, "failed");
  return settlePayscribeDeposit(clean, parsed.tx, "");
}

export async function acceptPayscribeWebhook(raw: string, signature: string | null, timestamp = "", eventId = ""): Promise<PayscribeSettle & { event: string }> {
  const secrets = payscribeWebhookSecrets();
  if (!signature || !secrets.length || !verifyPayscribeWebhook(raw, signature, secrets, timestamp, eventId)) {
    console.error(`payscribe endpoint=POST /api/payscribe/webhook status=401 name=signature message=${signature ? "mismatch" : "missing"}`);
    try {
      const { recordWebhook } = await import("@/lib/fulfilment.server");
      await recordWebhook({ provider: "payscribe", eventKey: `rejected:${Date.now().toString(36)}`, status: "rejected", summary: "Rejected signature", error: signature ? "X-Payscribe-Signature did not match." : "The signature header was missing." });
    } catch {
      /* logging must not change the rejection */
    }
    return { ...emptySettle("", "review", "Rejected.", 401), event: "" };
  }
  const event = readPayscribeWebhook(raw);
  if (!event) return { ...emptySettle("", "review", "Ignored.", 400), event: "" };
  if (event.event && event.event !== "accounts.payment.status") {
    return { ...emptySettle("", "review", "Ignored.", 200), event: event.event };
  }
  let reference = isPayscribeReference(event.reference) ? event.reference : "";
  if (!reference && event.id) {
    const sql = await getSql();
    const rows = await sql.query<{ reference: string }>("select reference from shop_deposits where provider = 'payscribe' and gateway_tx_id = $1 limit 2", [event.id]);
    if (rows.length === 1) reference = rows[0].reference;
  }
  if (!reference && event.account) {
    const sql = await getSql();
    const rows = await sql.query<{ reference: string }>("select reference from shop_deposits where provider = 'payscribe' and transfer_account = $1 and status <> 'credited' order by updated_at desc limit 2", [event.account]);
    if (rows.length === 1) reference = rows[0].reference;
  }
  if (!reference) {
    try {
      const { recordWebhook } = await import("@/lib/fulfilment.server");
      await recordWebhook({ provider: "payscribe", eventKey: `unknown:${event.id || Date.now().toString(36)}`.slice(0, 180), status: "failed", summary: "Unknown reference", error: "No matching deposit" });
    } catch {
      /* ignore */
    }
    return { ...emptySettle("", "review", PAYSCRIBE_REVIEW, 200), event: event.event };
  }
  const settled = await verifyAndSettlePayscribe(reference);
  try {
    const { recordWebhook } = await import("@/lib/fulfilment.server");
    await recordWebhook({
      provider: "payscribe",
      eventKey: reference,
      status: settled.phase === "credited" ? "ok" : "failed",
      summary: `${event.event || "accounts.payment.status"} ${settled.phase}`.slice(0, 240),
      error: settled.phase === "credited" ? "" : settled.phase,
    });
  } catch (err) {
    console.error("payscribe webhook log skipped", err instanceof Error ? err.name : "failed");
  }
  return { ...settled, event: event.event };
}

const emptyTransfer = (error: string, reference = "") => ({
  error,
  reference,
  credit: 0,
  charge: 0,
  account: "",
  bank: "",
  accountName: "",
  transferAmount: 0,
  expiresAt: "",
  expiresMs: null as number | null,
  note: "",
  url: "",
  phase: "failed" as const,
  label: "Payment failed",
});

export type PayscribeTransferView = ReturnType<typeof emptyTransfer>;

function payscribeFailureLog(path: string, http: number, body: unknown, raw = "") {
  const root = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
  const clean = payscribeProviderNote(body) || payscribeProviderNote(raw);
  const keys = root ? Object.keys(root).slice(0, 12).join(",") : "none";
  const nestedSource = root && typeof root.data === "object" && root.data ? root.data : root && typeof root.message === "object" && root.message ? root.message : null;
  const nested = nestedSource && typeof nestedSource === "object" ? Object.keys(nestedSource as Record<string, unknown>).slice(0, 12).join(",") : "";
  const code = Number(root?.status_code) || http;
  console.error(`payscribe endpoint=POST /${path} status=${http} code=${code} keys=${keys} nested=${nested} description=${clean || "none"} signed=${payscribeSigningSecret() ? "yes" : "no"}`);
  return { clean, keys, nested, code };
}

function customerAccountError(description: string) {
  if (/phone|mobile/i.test(description)) return "Add a valid Nigerian phone number on your profile, then try again. Your wallet was not charged.";
  return PAYSCRIBE_ACCOUNT_FAILED;
}

function allowedReturn(url: string) {
  try {
    const parsed = new URL(url);
    const appHost = process.env.APP_URL ? new URL(process.env.APP_URL).hostname : "";
    const allowed = parsed.protocol === "https:" && (parsed.hostname === "veri-logs.com" || parsed.hostname === "www.veri-logs.com" || (appHost && parsed.hostname === appHost));
    return allowed ? parsed.toString() : "";
  } catch {
    return "";
  }
}

async function prepareDeposit(input: { userId: string; email: string; name: string; phone: string; credit: number; charge: number; productId: string; paymentType: string }) {
  const cfg = readPayscribeEnv();
  const secret = payscribeOutboundSecret();
  if (!cfg.checkoutReady || !secret) return { error: PAYSCRIBE_UNAVAILABLE, reference: "", credit: 0, charge: 0, email: "", name: "", phone: "" };
  const credit = Math.round(input.credit);
  const charge = Math.round(input.charge);
  const email = String(input.email || "").trim().toLowerCase();
  const name = payscribeFullName(input.name);
  const phone = payscribePhone(input.phone);
  if (!input.userId || !email || credit < 100 || credit > 500000 || charge < credit) {
    return { error: credit < 100 || credit > 500000 ? "Amount must be between ₦100 and ₦500,000." : PAYSCRIBE_CHECKOUT_FAILED, reference: "", credit, charge, email, name, phone, reused: false };
  }
  if (input.paymentType === "banktransfer" && charge > PAYSCRIBE_TRANSFER_MAX) {
    return { error: PAYSCRIBE_AMOUNT_REJECTED, reference: "", credit, charge, email, name, phone, reused: false };
  }
  if (charge > 2000000) return { error: PAYSCRIBE_CHECKOUT_FAILED, reference: "", credit, charge, email, name, phone, reused: false };
  if (!name) return { error: "Add your name on your profile before funding your wallet.", reference: "", credit, charge, email, name, phone, reused: false };
  if (!phone) return { error: "Add a Nigerian phone number on your profile before funding your wallet.", reference: "", credit, charge, email, name, phone, reused: false };
  const reference = "ps_" + crypto.randomUUID().replace(/-/g, "").slice(0, 24);
  const openSlot = input.paymentType === "banktransfer"
    ? `ps:${input.userId}:${credit}:${charge}:${input.productId || ""}`.slice(0, 240)
    : "";
  const sql = await getSql();
  const inserted = await sql.query<{ reference: string }>(
    `insert into shop_deposits (reference, user_id, credit, charge, product_id, status, provider, currency, payment_type, detail, open_slot)
     values ($1, $2, $3, $4, $5, 'awaiting', 'payscribe', 'NGN', $6, '', nullif($7, ''))
     on conflict (open_slot) do nothing
     returning reference`,
    [reference, input.userId, credit, charge, input.productId || "", input.paymentType, openSlot],
  );
  if (inserted[0]?.reference) return { error: "", reference: inserted[0].reference, credit, charge, email, name, phone, reused: false };
  if (!openSlot) return { error: PAYSCRIBE_UNAVAILABLE, reference: "", credit, charge, email, name, phone, reused: false };
  const existing = await sql.query<{ reference: string }>("select reference from shop_deposits where open_slot = $1 limit 1", [openSlot]);
  if (!existing[0]?.reference) return { error: PAYSCRIBE_UNAVAILABLE, reference: "", credit, charge, email, name, phone, reused: false };
  return { error: "", reference: existing[0].reference, credit, charge, email, name, phone, reused: true };
}

export async function createPayscribeCheckout(input: {
  userId: string;
  email: string;
  name: string;
  phone: string;
  credit: number;
  charge: number;
  productId: string;
  redirectUrl: string;
}) {
  const prepared = await prepareDeposit({ ...input, paymentType: "checkout" });
  if (prepared.error || !prepared.reference) return { ...emptyTransfer(prepared.error), reference: prepared.reference };
  const redirect = allowedReturn(input.redirectUrl);
  if (!redirect) {
    await failOpen(prepared.reference, PAYSCRIBE_CHECKOUT_FAILED);
    return emptyTransfer(PAYSCRIBE_CHECKOUT_FAILED, prepared.reference);
  }
  const origin = redirect.split("/dashboard")[0];
  const opened = await payscribePost("button/init", {
    currency: "NGN",
    reference: prepared.reference,
    name: prepared.name,
    email: prepared.email,
    phone: prepared.phone,
    origin,
    successUrl: redirect,
    cancelUrl: redirect,
  });
  const session = opened.ok ? readPayscribeCheckout(opened.body) : null;
  if (!session) {
    console.error(`payscribe endpoint=POST /button/init status=${opened.http} message=no-session`);
    await failOpen(prepared.reference, PAYSCRIBE_CHECKOUT_FAILED);
    return emptyTransfer(PAYSCRIBE_CHECKOUT_FAILED, prepared.reference);
  }
  const locked = await payscribePost("button/transfer/init", {
    token: session.token,
    name: prepared.name,
    email: prepared.email,
    amount: prepared.charge,
  });
  if (!locked.ok) {
    console.error(`payscribe endpoint=POST /button/transfer/init status=${locked.http} message=amount-not-locked`);
    await failOpen(prepared.reference, PAYSCRIBE_CHECKOUT_FAILED);
    return emptyTransfer(PAYSCRIBE_CHECKOUT_FAILED, prepared.reference);
  }
  const account = readPayscribeAccount(locked.body);
  const sql = await getSql();
  await sql.query(
    `update shop_deposits set checkout_token = $2, checkout_url = $3, transfer_expires = $4,
       transfer_account = $5, transfer_bank = $6, transfer_account_name = $7, transfer_amount = $8,
       gateway_tx_id = case when $9 <> '' then $9 else gateway_tx_id end, updated_at = now()
     where reference = $1 and provider = 'payscribe'`,
    [prepared.reference, session.token, session.url, account.details?.expiresAt || session.expiresAt, account.details?.account || "", account.details?.bank || "", account.details?.accountName || "", account.details ? prepared.charge : 0, account.details?.transactionId || ""],
  );
  const shown = payscribeCustomerStatus("awaiting", account.details?.expiresAt || session.expiresAt);
  return {
    error: "",
    reference: prepared.reference,
    credit: prepared.credit,
    charge: prepared.charge,
    account: account.details?.account || "",
    bank: account.details?.bank || "",
    accountName: account.details?.accountName || "",
    transferAmount: account.details ? prepared.charge : prepared.charge,
    expiresAt: account.details?.expiresAt || session.expiresAt,
    expiresMs: parsePayscribeExpiry(account.details?.expiresAt || session.expiresAt),
    note: account.details?.note || "",
    url: session.url,
    phase: shown.phase,
    label: shown.label,
  };
}

export async function createPayscribeBankTransfer(input: {
  userId: string;
  email: string;
  name: string;
  phone: string;
  credit: number;
  charge: number;
  productId: string;
}) {
  const prepared = await prepareDeposit({ ...input, paymentType: "banktransfer" });
  if (prepared.error || !prepared.reference) return { ...emptyTransfer(prepared.error), reference: prepared.reference };
  if (prepared.reused) {
    const existing = await readPayscribeTransfer(prepared.reference, input.userId);
    if (existing.account && existing.phase === "expired") {
      const sql = await getSql();
      await sql.query(
        "update shop_deposits set status = 'failed', open_slot = null, detail = $2, updated_at = now() where reference = $1 and provider = 'payscribe' and status = 'awaiting'",
        [prepared.reference, PAYSCRIBE_EXPIRED],
      );
      return emptyTransfer(PAYSCRIBE_EXPIRED, prepared.reference);
    }
    if (existing.account && (existing.phase === "awaiting" || existing.phase === "processing")) return existing;
    if (existing.phase === "awaiting" || existing.phase === "processing") return emptyTransfer(PAYSCRIBE_ALREADY_OPENING, prepared.reference);
    return emptyTransfer(PAYSCRIBE_ACCOUNT_FAILED, prepared.reference);
  }
  // Same body as @payscribe/sdk 0.3.8 createDynamic. The live API accepts it before auth.
  // duration_type must stay "hours" or "minutes"; /virtual-accounts/dynamic is not this endpoint.
  const opened = await payscribePost("collections/virtual-accounts/create", {
    account_type: "dynamic",
    ref: prepared.reference,
    currency: "NGN",
    order: {
      amount: prepared.charge,
      amount_type: "EXACT",
      description: `VeriLogs wallet ${prepared.reference}`,
      expiry: { duration: 1, duration_type: "hours" },
    },
    customer: { name: prepared.name, email: prepared.email, phone: prepared.phone },
  });
  const account = readPayscribeAccount(opened.body);
  if (!opened.ok || !account.ok || !account.details) {
    const failure = payscribeFailureLog("collections/virtual-accounts/create", opened.http, opened.body, opened.raw);
    const customer = customerAccountError(failure.clean);
    const checked = new Date().toISOString();
    const admin = [
      failure.clean || "No provider description.",
      `HTTP ${opened.http}.`,
      failure.code && failure.code !== opened.http ? `Provider code ${failure.code}.` : "",
      failure.clean ? "" : `Keys ${failure.keys}. Nested ${failure.nested || "none"}.`,
      "Account was not returned.",
      `Checked ${checked}.`,
    ].filter(Boolean).join(" ");
    await failOpen(prepared.reference, admin);
    return emptyTransfer(customer, prepared.reference);
  }
  const details = account.details;
  const sql = await getSql();
  await sql.query(
    `update shop_deposits set transfer_account = $2, transfer_bank = $3, transfer_account_name = $4, transfer_expires = $5,
       transfer_amount = $6, transfer_note = $7, gateway_tx_id = case when $8 <> '' then $8 else gateway_tx_id end, updated_at = now()
     where reference = $1 and provider = 'payscribe'`,
    [prepared.reference, details.account, details.bank, details.accountName, details.expiresAt, prepared.charge, details.note, details.transactionId],
  );
  const shown = payscribeCustomerStatus("awaiting", details.expiresAt);
  return {
    error: "",
    reference: prepared.reference,
    credit: prepared.credit,
    charge: prepared.charge,
    account: details.account,
    bank: details.bank,
    accountName: details.accountName,
    transferAmount: prepared.charge,
    expiresAt: details.expiresAt,
    expiresMs: parsePayscribeExpiry(details.expiresAt),
    note: details.note,
    url: "",
    phase: shown.phase,
    label: shown.label,
  };
}

async function failOpen(reference: string, detail: string) {
  const sql = await getSql();
  await sql.query(
    "update shop_deposits set status = 'failed', detail = $2, open_slot = null, updated_at = now() where reference = $1 and status = 'awaiting' and provider = 'payscribe'",
    [reference, detail.slice(0, 500)],
  );
}

export async function readPayscribeTransfer(reference: string, userId: string): Promise<PayscribeTransferView> {
  const clean = String(reference || "").trim();
  if (!isPayscribeReference(clean) || !userId) return emptyTransfer("That payment was not found.");
  const sql = await getSql();
  const rows = await sql.query<{
    reference: string; user_id: string; credit: number; charge: number; status: string;
    transfer_account: string; transfer_bank: string; transfer_account_name: string; transfer_expires: string;
    transfer_amount: number; transfer_note: string; checkout_url: string;
  }>(
    `select reference, user_id, credit, charge, status,
            coalesce(transfer_account,'') as transfer_account, coalesce(transfer_bank,'') as transfer_bank,
            coalesce(transfer_account_name,'') as transfer_account_name, coalesce(transfer_expires,'') as transfer_expires,
            coalesce(transfer_amount,0) as transfer_amount, coalesce(transfer_note,'') as transfer_note,
            coalesce(checkout_url,'') as checkout_url
     from shop_deposits where reference = $1 and provider = 'payscribe'`,
    [clean],
  );
  const row = rows[0];
  if (!row || row.user_id !== userId) return emptyTransfer("That payment was not found.");
  const shown = payscribeCustomerStatus(row.status, row.transfer_expires || "");
  return {
    error: "",
    reference: row.reference,
    credit: Number(row.credit) || 0,
    charge: Number(row.charge) || 0,
    account: String(row.transfer_account || ""),
    bank: String(row.transfer_bank || ""),
    accountName: String(row.transfer_account_name || ""),
    transferAmount: Number(row.transfer_amount) > 0 ? Number(row.transfer_amount) : Number(row.charge) || 0,
    expiresAt: String(row.transfer_expires || ""),
    expiresMs: parsePayscribeExpiry(row.transfer_expires || ""),
    note: String(row.transfer_note || ""),
    url: String(row.checkout_url || ""),
    phase: shown.phase,
    label: shown.label,
  };
}

export async function cancelPayscribeTransfer(reference: string, userId: string): Promise<PayscribeTransferView> {
  const clean = String(reference || "").trim();
  if (!isPayscribeReference(clean) || !userId) return emptyTransfer("That payment was not found.");
  const sql = await getSql();
  await sql.query(
    `update shop_deposits set status = 'cancelled', detail = $3, open_slot = null, updated_at = now()
     where reference = $1 and user_id = $2 and provider = 'payscribe' and status = 'awaiting'`,
    [clean, userId, PAYSCRIBE_CANCELLED],
  );
  return readPayscribeTransfer(clean, userId);
}

export async function recoverPayscribeDeposits() {
  const cfg = readPayscribeEnv();
  if (!cfg.checkoutReady || !payscribeOutboundSecret()) return { checked: 0, credited: 0, held: 0 };
  const sql = await getSql();
  const rows = await sql.query<{ reference: string }>(
    `select reference from shop_deposits
     where provider = 'payscribe'
       and status in ('awaiting', 'pending_credit', 'needs_reconciliation')
       and coalesce(verify_attempts, 0) < 20
       and (last_recover_at is null or last_recover_at < now() - interval '90 seconds')
     order by last_recover_at asc nulls first, updated_at asc
     limit 4`,
  );
  let credited = 0;
  let held = 0;
  for (const row of rows) {
    await sql.query("update shop_deposits set last_recover_at = now() where reference = $1", [row.reference]);
    const settled = await verifyAndSettlePayscribe(row.reference).catch(() => null);
    if (!settled) continue;
    if (settled.applied) credited += 1;
    else if (settled.phase === "review" || settled.phase === "delayed" || settled.phase === "pending") held += 1;
  }
  if (rows.length) console.error(`payscribe endpoint=GET /requery status=recover checked=${rows.length} credited=${credited} held=${held}`);
  return { checked: rows.length, credited, held };
}

function maskAccount(account: string) {
  const digits = String(account || "").replace(/\D/g, "");
  if (digits.length < 4) return "";
  return `${"•".repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;
}

export async function listPayscribePayments(query: string, filter: string) {
  const sql = await getSql();
  const deposits = await sql.query<{
    reference: string; user_id: string; credit: number; charge: number; status: string; currency: string;
    transfer_account: string; transfer_bank: string; transfer_account_name: string; transfer_note: string; transfer_expires: string;
    transfer_amount: number; gateway_tx_id: string;
    gateway_status: string; payment_type: string; detail: string; verify_attempts: number;
    last_verify_at: string | null; last_recover_at: string | null; paid_at: string | null; updated_at: string | null; created_at: string | null;
  }>(
    `select reference, user_id, credit, charge, status, coalesce(currency,'NGN') as currency,
            coalesce(transfer_account,'') as transfer_account, coalesce(transfer_bank,'') as transfer_bank,
            coalesce(transfer_account_name,'') as transfer_account_name, coalesce(transfer_note,'') as transfer_note,
            coalesce(transfer_expires,'') as transfer_expires,
            coalesce(transfer_amount,0) as transfer_amount, coalesce(gateway_tx_id,'') as gateway_tx_id,
            coalesce(gateway_status,'') as gateway_status, coalesce(payment_type,'') as payment_type,
            coalesce(detail,'') as detail, coalesce(verify_attempts,0) as verify_attempts,
            last_verify_at, last_recover_at, paid_at, updated_at, created_at
     from shop_deposits where provider = 'payscribe' order by updated_at desc limit 200`,
  );
  const [accounts, hooks, audits, balances, ledgerSums] = await Promise.all([
    sql.query<{ id: string; name: string; email: string }>(
      `select person->>'id' as id, coalesce(person->>'name','') as name, coalesce(person->>'email','') as email
       from shop_state, jsonb_array_elements(coalesce(doc::jsonb->'users','[]'::jsonb)) person where id = 'main'`,
    ).catch(() => []),
    sql.query<{ event_key: string; status: string; summary: string; error: string; duplicates: number; created_at: string }>(
      "select event_key, status, summary, error, duplicates, created_at from shop_webhook_events where provider = 'payscribe' order by created_at desc limit 200",
    ).catch(() => []),
    sql.query<{ target: string; created_at: string; action: string }>(
      "select target, created_at, action from shop_admin_log where action in ('payscribe.reconcile', 'payscribe.recover') order by created_at desc limit 200",
    ).catch(() => []),
    sql.query<{ user_id: string; balance: number }>("select user_id, balance from shop_balances").catch(() => []),
    sql.query<{ user_id: string; total: number }>("select user_id, coalesce(sum(amount),0)::int as total from shop_ledger group by user_id").catch(() => []),
  ]);
  const people = new Map(accounts.map((row) => [row.id, row]));
  const balanceOf = new Map(balances.map((row) => [row.user_id, Number(row.balance) || 0]));
  const ledgerOf = new Map(ledgerSums.map((row) => [row.user_id, Number(row.total) || 0]));
  const needle = query.trim().toLowerCase();
  const rows = deposits.map((row) => {
    const person = people.get(row.user_id);
    const hook = hooks.find((item) => item.event_key === row.reference);
    const audit = audits.find((item) => item.target === row.reference || item.target.startsWith(`${row.reference} `));
    const shown = payscribeCustomerStatus(row.status, "");
    return {
      reference: row.reference,
      userId: row.user_id,
      email: person?.email || "",
      customerName: person?.name || "",
      credit: Number(row.credit) || 0,
      charge: Number(row.charge) || 0,
      currency: row.currency || "NGN",
      transferAmount: Number(row.transfer_amount) || Number(row.charge) || 0,
      status: row.status,
      label: shown.label,
      gatewayTxId: row.gateway_tx_id || "",
      gatewayRef: row.reference,
      gatewayStatus: row.gateway_status || "",
      paymentType: row.payment_type || "",
      provider: "Payscribe",
      bank: row.transfer_bank || "",
      account: row.transfer_account || "",
      accountName: row.transfer_account_name || "",
      note: row.transfer_note || "",
      expiresAt: row.transfer_expires || "",
      accountHint: maskAccount(row.transfer_account || ""),
      detail: String(row.detail || "").slice(0, 500),
      verifyAttempts: Number(row.verify_attempts) || 0,
      lastVerifyAt: row.last_verify_at ? new Date(row.last_verify_at).toISOString() : "",
      lastRecoverAt: row.last_recover_at ? new Date(row.last_recover_at).toISOString() : "",
      paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : "",
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : "",
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : "",
      webhookStatus: hook?.status || "",
      webhookAt: hook?.created_at ? new Date(hook.created_at).toISOString() : "",
      recovery: audit ? `${audit.action} · ${new Date(audit.created_at).toISOString()}` : "",
      ledgerAgrees: (balanceOf.get(row.user_id) || 0) === (ledgerOf.get(row.user_id) || 0),
    };
  });
  const matched = needle
    ? rows.filter((row) => [row.reference, row.gatewayTxId, row.email, row.userId, row.customerName, row.account, row.accountName, row.note].some((value) => value.toLowerCase().includes(needle)))
    : rows;
  const filtered = matched.filter((row) => {
    if (filter === "successful") return row.status === "credited" || row.gatewayStatus === "successful";
    if (filter === "pending") return row.status === "awaiting" || row.status === "pending_credit";
    if (filter === "failed") return row.status === "failed" || row.status === "needs_reconciliation" || row.gatewayStatus === "failed";
    if (filter === "uncredited") return row.gatewayStatus === "successful" && row.status !== "credited";
    if (filter === "recovered") return !!row.recovery;
    if (filter === "webhook") return row.webhookStatus === "rejected" || row.webhookStatus === "failed";
    return true;
  });
  return {
    counts: {
      pending: rows.filter((row) => row.status === "awaiting" || row.status === "pending_credit").length,
      uncredited: rows.filter((row) => row.gatewayStatus === "successful" && row.status !== "credited").length,
      failed: rows.filter((row) => row.status === "failed" || row.status === "needs_reconciliation").length,
      rejectedWebhooks: hooks.filter((item) => item.status === "rejected").length,
      duplicateEvents: hooks.filter((item) => Number(item.duplicates) > 0).length,
      ledgerMismatches: new Set(rows.filter((row) => !row.ledgerAgrees).map((row) => row.userId)).size,
    },
    rows: filtered,
    webhooks: hooks.slice(0, 40).map((item) => ({
      eventKey: item.event_key,
      status: item.status,
      summary: item.summary,
      error: item.error,
      duplicates: Number(item.duplicates) || 0,
      createdAt: item.created_at ? new Date(item.created_at).toISOString() : "",
    })),
  };
}
