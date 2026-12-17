import { createHash } from "node:crypto";
import { getSql } from "@/lib/db";
import { creditBalance } from "@/lib/shop-wallet.server";
import {
  FLUTTERWAVE_AUTH_URL,
  FLUTTERWAVE_CANCELLED,
  FLUTTERWAVE_CHECKOUT_FAILED,
  FLUTTERWAVE_CREDITED,
  FLUTTERWAVE_DELAYED,
  FLUTTERWAVE_FAILED,
  FLUTTERWAVE_PAYMENTS_URL,
  FLUTTERWAVE_PENDING,
  FLUTTERWAVE_REVIEW,
  FLUTTERWAVE_UNAVAILABLE,
  flutterwaveAuthState,
  flutterwaveOutboundSecret,
  flutterwaveVerifyByIdUrl,
  flutterwaveVerifyByReferenceUrl,
  flutterwaveWebhookHttp,
  hostedCheckoutUrl,
  isFlutterwaveReference,
  isFlutterwaveTransactionId,
  normalizeFlutterwaveHash,
  paymentPhase,
  readFlutterwaveEnv,
  readFlutterwaveWebhook,
  readVerifyBody,
  sameNaira,
  verifyFlutterwaveWebhook,
  type FlutterwaveAuthState,
  type FlutterwaveWebhookHeader,
  type SafeFlutterwaveTx,
} from "@/lib/flutterwave";
import type { DepositStatus } from "@/lib/paystack-deposit";

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

let fetcher: Fetcher = (url, init) => fetch(url, init);

/** Tests inject a mock. Production uses fetch. Never points at a live charge from unit tests. */
export function setFlutterwaveFetcher(next: Fetcher | null) {
  fetcher = next || ((url, init) => fetch(url, init));
}

type AuthProbe = { state: FlutterwaveAuthState; http: number; checkedAt: string };
let authCache: { stamp: string; at: number; result: AuthProbe } | null = null;

export function clearFlutterwaveAuthCache() {
  authCache = null;
}

/** Confirms the secret is accepted by Flutterwave. Does not create a payment. A live secret is not sent while FLW_ENV is sandbox. */
export async function probeFlutterwaveAuth(): Promise<AuthProbe> {
  const checkedAt = new Date().toISOString();
  const cfg = readFlutterwaveEnv();
  const secret = flutterwaveOutboundSecret();
  if (!secret) {
    const result: AuthProbe = { state: "skipped", http: 0, checkedAt };
    if (cfg.secretKeySet && cfg.secretKeyMode !== "unknown") {
      const stamp = `blocked:${cfg.mode}:${cfg.secretKeyMode}`;
      if (authCache && authCache.stamp === stamp && Date.now() - authCache.at < 120000) return authCache.result;
      console.error(`flutterwave endpoint=GET /v3/transactions status=0 name=auth message=skipped mode=${cfg.mode || "unset"} secret=${cfg.secretKeyMode}`);
      authCache = { stamp, at: Date.now(), result };
    }
    return result;
  }
  const stamp = createHash("sha256").update(secret).digest("hex").slice(0, 16);
  if (authCache && authCache.stamp === stamp && Date.now() - authCache.at < 120000) return authCache.result;
  let result: AuthProbe;
  try {
    const res = await fetcher(FLUTTERWAVE_AUTH_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${secret}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    const body = await res.json().catch(() => null) as { status?: string; message?: string } | null;
    const state = flutterwaveAuthState(res.status, body);
    result = { state, http: res.status, checkedAt };
  } catch {
    result = { state: "unreachable", http: 0, checkedAt };
  }
  authCache = { stamp, at: Date.now(), result };
  if (result.state !== "ok") {
    console.error(`flutterwave endpoint=GET /v3/transactions status=${result.http} name=auth message=${result.state} mode=${cfg.mode || "unset"} secret=${cfg.secretKeyMode}`);
  }
  return result;
}

export async function latestFlutterwaveSignals() {
  const hashSet = readFlutterwaveEnv().secretHashSet;
  const sql = await getSql();
  let webhook: "unset" | "ready" | "rejected" | "received" | "failed" = hashSet ? "ready" : "unset";
  let webhookAt = "";
  let webhookError = "";
  try {
    const rows = await sql.query<{ status: string; created_at: string; error: string }>(
      "select status, created_at, error from shop_webhook_events where provider = 'flutterwave' order by created_at desc limit 1",
    );
    const row = rows[0];
    if (row) {
      webhookAt = String(row.created_at || "").slice(0, 40);
      webhookError = String(row.error || "").replace(/[\r\n]/g, " ").replace(/FLWSECK[A-Za-z0-9_-]*/g, "[redacted]").slice(0, 180);
      webhook = row.status === "rejected" ? "rejected" : row.status === "failed" ? "failed" : "received";
    }
  } catch {
    webhook = hashSet ? "ready" : "unset";
  }
  let lastVerify = "";
  try {
    const rows = await sql.query<{ gateway_status: string; status: string; detail: string }>(
      "select gateway_status, status, detail from shop_deposits where provider = 'flutterwave' order by updated_at desc limit 1",
    );
    const row = rows[0];
    if (row) {
      const detail = String(row.detail || "").replace(/[\r\n]/g, " ").replace(/FLWSECK[A-Za-z0-9_-]*/g, "[redacted]").slice(0, 160);
      lastVerify = `${row.gateway_status || row.status || "unknown"}${detail ? ` — ${detail}` : ""}`;
    }
  } catch {
    lastVerify = "";
  }
  return { webhook, webhookAt, webhookError, lastVerify };
}

export type FlutterwavePhase = "credited" | "failed" | "cancelled" | "pending" | "delayed" | "review";

export type FlutterwaveSettle = {
  status: DepositStatus;
  phase: FlutterwavePhase;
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

const emptySettle = (reference: string, phase: FlutterwavePhase, message: string, http = 200): FlutterwaveSettle => ({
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
  email?: string;
};

async function accountEmail(userId: string) {
  if (!userId) return "";
  const sql = await getSql();
  const rows = await sql.query<{ email: string }>(
    `select coalesce(person->>'email', '') as email
     from shop_state, jsonb_array_elements(coalesce(doc::jsonb->'users', '[]'::jsonb)) person
     where id = 'main' and person->>'id' = $1
     limit 1`,
    [userId],
  );
  return String(rows[0]?.email || "").trim().toLowerCase();
}

async function loadDeposit(reference: string) {
  const sql = await getSql();
  const rows = await sql.query<DepositRow>(
    "select reference, user_id, credit, charge, product_id, status, provider from shop_deposits where reference = $1",
    [reference],
  );
  return rows[0] || null;
}

async function touchDeposit(input: {
  reference: string;
  status: DepositStatus;
  gatewayStatus: string;
  gatewayTxId: string;
  gatewayRef: string;
  paymentType: string;
  verifiedAmount: number;
  detail: string;
  paidAt?: string;
  ledgerRef?: string;
}) {
  const sql = await getSql();
  await sql.query(
    `update shop_deposits set
       status = case when status = 'credited' and $2 <> 'credited' then status else $2 end,
       gateway_status = case when $3 <> '' then $3 else gateway_status end,
       gateway_tx_id = case when $4 <> '' then $4 else gateway_tx_id end,
       gateway_ref = case when $5 <> '' then $5 else gateway_ref end,
       payment_type = case when $6 <> '' then $6 else payment_type end,
       verified_amount = case when $7 > 0 then $7 else verified_amount end,
       currency = 'NGN',
       ledger_ref = case when $8 <> '' then $8 else ledger_ref end,
       detail = $9,
       paid_at = coalesce($10, paid_at),
       last_verify_at = now(),
       updated_at = now()
     where reference = $1 and provider = 'flutterwave'`,
    [
      input.reference,
      input.status,
      input.gatewayStatus.slice(0, 40),
      input.gatewayTxId.slice(0, 40),
      input.gatewayRef.slice(0, 80),
      input.paymentType.slice(0, 24),
      Math.round(input.verifiedAmount || 0),
      input.ledgerRef || "",
      input.detail.slice(0, 240),
      input.paidAt || null,
    ],
  );
}

function customerMessage(phase: FlutterwavePhase, creditedMessage = FLUTTERWAVE_CREDITED) {
  if (phase === "credited") return creditedMessage;
  if (phase === "cancelled") return FLUTTERWAVE_CANCELLED;
  if (phase === "failed") return FLUTTERWAVE_FAILED;
  if (phase === "pending") return FLUTTERWAVE_PENDING;
  if (phase === "delayed") return FLUTTERWAVE_DELAYED;
  return FLUTTERWAVE_REVIEW;
}

async function finishCredited(row: DepositRow, tx: SafeFlutterwaveTx, ledgerRef: string, applied: boolean, balance: number, detail: string): Promise<FlutterwaveSettle> {
  await touchDeposit({
    reference: row.reference,
    status: "credited",
    gatewayStatus: "successful",
    gatewayTxId: tx.id,
    gatewayRef: tx.flwRef,
    paymentType: tx.paymentType,
    verifiedAmount: Number(row.charge) || 0,
    detail,
    paidAt: tx.createdAt,
    ledgerRef,
  });
  return {
    status: "credited",
    phase: "credited",
    userId: row.user_id,
    amount: Number(row.credit) || 0,
    charge: Number(row.charge) || 0,
    applied,
    balance,
    productId: row.product_id || "",
    reference: row.reference,
    message: FLUTTERWAVE_CREDITED,
    http: 200,
  };
}

/** Credits at most once. The ledger reference flutterwave:<tx_ref> is unique. */
export async function settleFlutterwaveDeposit(reference: string, tx: SafeFlutterwaveTx | null, failure: "unavailable" | "not_found" | "mismatch" | "" = ""): Promise<FlutterwaveSettle> {
  const clean = String(reference || "").trim();
  if (!isFlutterwaveReference(clean)) return emptySettle(clean, "review", FLUTTERWAVE_REVIEW);
  const row = await loadDeposit(clean);
  if (!row || row.provider !== "flutterwave") return emptySettle(clean, "review", "That payment reference was not found.", 200);
  const ledgerRef = `flutterwave:${clean}`;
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
  if (!tx) {
    if (failure === "mismatch") {
      await touchDeposit({
        reference: clean, status: "needs_reconciliation", gatewayStatus: "mismatch", gatewayTxId: "", gatewayRef: "",
        paymentType: "", verifiedAmount: 0, detail: "Verified transaction does not match this deposit.",
      });
      return { ...emptySettle(clean, "review", FLUTTERWAVE_REVIEW, 200), userId: row.user_id, amount: Number(row.credit) || 0, charge: Number(row.charge) || 0, productId: row.product_id || "" };
    }
    const phase = failure === "not_found" ? "pending" : "delayed";
    await touchDeposit({
      reference: clean,
      status: "awaiting",
      gatewayStatus: failure === "not_found" ? "not_found" : "",
      gatewayTxId: "",
      gatewayRef: "",
      paymentType: "",
      verifiedAmount: 0,
      detail: customerMessage(phase),
    });
    return { ...emptySettle(clean, phase, customerMessage(phase), phase === "delayed" || phase === "pending" ? 503 : 200), userId: row.user_id, amount: Number(row.credit) || 0, charge: Number(row.charge) || 0, productId: row.product_id || "" };
  }
  if (tx.txRef !== clean) {
    await touchDeposit({
      reference: clean, status: "needs_reconciliation", gatewayStatus: tx.status, gatewayTxId: tx.id, gatewayRef: tx.flwRef,
      paymentType: tx.paymentType, verifiedAmount: tx.amount || 0, detail: "Verified reference does not match this deposit.",
    });
    return { ...emptySettle(clean, "review", FLUTTERWAVE_REVIEW), userId: row.user_id };
  }
  const phase = paymentPhase(tx.status);
  if (phase === "pending" || phase === "unknown") {
    await touchDeposit({
      reference: clean, status: "awaiting", gatewayStatus: tx.status || "pending", gatewayTxId: tx.id, gatewayRef: tx.flwRef,
      paymentType: tx.paymentType, verifiedAmount: tx.amount || 0, detail: phase === "pending" ? FLUTTERWAVE_PENDING : FLUTTERWAVE_DELAYED,
    });
    const pendingPhase = phase === "pending" ? "pending" : "delayed";
    return { ...emptySettle(clean, pendingPhase, customerMessage(pendingPhase), 503), userId: row.user_id, amount: Number(row.credit) || 0, charge: Number(row.charge) || 0, productId: row.product_id || "" };
  }
  if (phase === "failed" || phase === "cancelled") {
    const customerPhase = phase === "cancelled" ? "cancelled" : "failed";
    await touchDeposit({
      reference: clean, status: "failed", gatewayStatus: phase === "cancelled" ? "cancelled" : "failed", gatewayTxId: tx.id, gatewayRef: tx.flwRef,
      paymentType: tx.paymentType, verifiedAmount: tx.amount || 0, detail: customerMessage(customerPhase),
    });
    return { ...emptySettle(clean, customerPhase, customerMessage(customerPhase)), userId: row.user_id, amount: Number(row.credit) || 0, charge: Number(row.charge) || 0, productId: row.product_id || "" };
  }
  if (phase === "reversed") {
    await touchDeposit({
      reference: clean, status: "needs_reconciliation", gatewayStatus: "reversed", gatewayTxId: tx.id, gatewayRef: tx.flwRef,
      paymentType: tx.paymentType, verifiedAmount: tx.amount || 0, detail: "Flutterwave reversed this payment. The wallet was not changed.",
    });
    return { ...emptySettle(clean, "review", FLUTTERWAVE_REVIEW), userId: row.user_id };
  }
  const charge = Number(row.charge) || 0;
  const credit = Number(row.credit) || 0;
  const amountOk = tx.amount !== null && sameNaira(tx.amount, charge) && (tx.chargedAmount === null || nairaAtLeast(tx.chargedAmount, charge));
  const currencyOk = tx.currency === "NGN";
  const email = await accountEmail(row.user_id);
  const emailOk = !tx.email || !email || tx.email === email;
  const metaOk = !tx.metaUserId || tx.metaUserId === row.user_id;
  if (!amountOk || !currencyOk || !emailOk || !metaOk || credit < 100 || credit > charge) {
    const detail = !currencyOk ? "Only a naira payment can fund the wallet." : !amountOk ? "Verified amount does not match the expected charge." : !metaOk || !emailOk ? "Verified customer does not match this deposit." : "Wallet credit does not match the charge.";
    await touchDeposit({
      reference: clean, status: "needs_reconciliation", gatewayStatus: "successful", gatewayTxId: tx.id, gatewayRef: tx.flwRef,
      paymentType: tx.paymentType, verifiedAmount: tx.amount || 0, detail, paidAt: tx.createdAt,
    });
    return { ...emptySettle(clean, "review", FLUTTERWAVE_REVIEW), userId: row.user_id, amount: credit, charge, productId: row.product_id || "" };
  }
  const prior = await sql.query<{ ref: string }>("select ref from shop_ledger where ref = $1", [ledgerRef]);
  if (prior[0]) return finishCredited(row, tx, ledgerRef, false, await balanceOf(row.user_id), "Already credited from this Flutterwave reference.");
  await touchDeposit({
    reference: clean, status: "pending_credit", gatewayStatus: "successful", gatewayTxId: tx.id, gatewayRef: tx.flwRef,
    paymentType: tx.paymentType, verifiedAmount: charge, detail: "Flutterwave confirmed the payment. Wallet credit is in progress.", paidAt: tx.createdAt,
  });
  const moved = await creditBalance(row.user_id, credit, ledgerRef, `Flutterwave · ${clean}`, "topup").catch(() => null);
  if (!moved) {
    await touchDeposit({
      reference: clean, status: "pending_credit", gatewayStatus: "successful", gatewayTxId: tx.id, gatewayRef: tx.flwRef,
      paymentType: tx.paymentType, verifiedAmount: charge, detail: "Wallet credit did not finish. It will be retried. The reference was not credited twice.", paidAt: tx.createdAt,
    });
    return { ...emptySettle(clean, "delayed", FLUTTERWAVE_DELAYED, 503), userId: row.user_id, amount: credit, charge, productId: row.product_id || "" };
  }
  if (!moved.ok) {
    await touchDeposit({
      reference: clean, status: "needs_reconciliation", gatewayStatus: "successful", gatewayTxId: tx.id, gatewayRef: tx.flwRef,
      paymentType: tx.paymentType, verifiedAmount: charge, detail: "Wallet credit did not apply. It can be retried.", paidAt: tx.createdAt,
    });
    return { ...emptySettle(clean, "review", "Wallet credit did not apply. It can be retried."), userId: row.user_id, amount: credit, charge, balance: moved.balance, productId: row.product_id || "" };
  }
  return finishCredited(row, tx, ledgerRef, moved.applied, moved.balance, moved.applied ? "Flutterwave confirmed the payment and the wallet was credited." : "Already credited from this Flutterwave reference.");
}

function nairaAtLeast(paid: number, expected: number) {
  const left = Math.round(paid * 100);
  const right = Math.round(expected * 100);
  return left >= right;
}

async function balanceOf(userId: string) {
  const sql = await getSql();
  const rows = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = $1", [userId]);
  return Number(rows[0]?.balance) || 0;
}

async function flutterwaveGet(url: string): Promise<{ ok: true; body: unknown } | { ok: false; unavailable: boolean; notFound: boolean }> {
  const secret = flutterwaveOutboundSecret();
  const cfg = readFlutterwaveEnv();
  if (!cfg.checkoutReady || !secret) return { ok: false, unavailable: true, notFound: false };
  let res: Response;
  try {
    res = await fetcher(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${secret}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return { ok: false, unavailable: true, notFound: false };
  }
  const body = await res.json().catch(() => null);
  if (res.status >= 500 || body == null) return { ok: false, unavailable: true, notFound: false };
  const parsed = readVerifyBody(body);
  if (parsed.notFound || res.status === 404) return { ok: false, unavailable: false, notFound: true };
  if (!res.ok || parsed.apiStatus !== "success" || !parsed.tx) return { ok: false, unavailable: true, notFound: false };
  return { ok: true, body };
}

export async function verifyFlutterwave(input: { id?: string; txRef: string }): Promise<{ ok: true; tx: SafeFlutterwaveTx } | { ok: false; state: "unavailable" | "not_found" | "mismatch"; message: string }> {
  const id = String(input.id || "").trim();
  const txRef = String(input.txRef || "").trim();
  const url = isFlutterwaveTransactionId(id)
    ? flutterwaveVerifyByIdUrl(id)
    : isFlutterwaveReference(txRef)
      ? flutterwaveVerifyByReferenceUrl(txRef)
      : "";
  if (!url) return { ok: false, state: "not_found", message: FLUTTERWAVE_REVIEW };
  const got = await flutterwaveGet(url);
  if (!got.ok) {
    return got.notFound
      ? { ok: false, state: "not_found", message: FLUTTERWAVE_PENDING }
      : { ok: false, state: "unavailable", message: FLUTTERWAVE_DELAYED };
  }
  const parsed = readVerifyBody(got.body);
  if (!parsed.tx) return { ok: false, state: "unavailable", message: FLUTTERWAVE_DELAYED };
  if (isFlutterwaveTransactionId(id) && parsed.tx.id !== id) return { ok: false, state: "mismatch", message: FLUTTERWAVE_REVIEW };
  if (parsed.tx.txRef && txRef && parsed.tx.txRef !== txRef) return { ok: false, state: "mismatch", message: FLUTTERWAVE_REVIEW };
  return { ok: true, tx: parsed.tx };
}

export async function verifyAndSettleFlutterwave(input: { txRef: string; transactionId?: string }) {
  const txRef = String(input.txRef || "").trim();
  const checked = await verifyFlutterwave({ id: input.transactionId, txRef });
  if (!checked.ok) return settleFlutterwaveDeposit(txRef, null, checked.state === "not_found" ? "not_found" : checked.state === "mismatch" ? "mismatch" : "unavailable");
  return settleFlutterwaveDeposit(txRef, checked.tx);
}

export async function acceptFlutterwaveWebhook(raw: string, hashHeader: string | null | FlutterwaveWebhookHeader[], seen: string[] = []): Promise<FlutterwaveSettle & { event: string }> {
  const hash = normalizeFlutterwaveHash(String(process.env.FLW_SECRET_HASH || ""));
  const presented = Array.isArray(hashHeader) ? hashHeader : [{ name: "verif-hash", value: String(hashHeader || "") }];
  const verdict = verifyFlutterwaveWebhook(raw, presented, hash);
  const seenLabel = [...new Set([...seen.map((name) => name.toLowerCase()), verdict.seen].filter(Boolean))].join(",").slice(0, 120);
  if (!verdict.ok) {
    const safe = verdict.reason === "hash-missing"
      ? "FLW_SECRET_HASH was not set. The webhook was rejected."
      : verdict.reason === "header-missing"
        ? "The verif-hash header was missing. No unsigned webhook was accepted."
        : `${verdict.header || "signature"} did not match the current FLW_SECRET_HASH (header length ${verdict.headerLen}, configured length ${verdict.hashLen}). An older hash is not accepted.`;
    console.error(`flutterwave endpoint=POST /api/flutterwave/webhook status=401 name=signature message=${verdict.reason} header=${verdict.header || "missing"} headerLen=${verdict.headerLen} hashSet=${verdict.hashLen ? "yes" : "no"} hashLen=${verdict.hashLen} seen=${seenLabel || "none"}`);
    try {
      const { recordWebhook } = await import("@/lib/fulfilment.server");
      await recordWebhook({ provider: "flutterwave", eventKey: `rejected:${Date.now().toString(36)}`, status: "rejected", summary: "Rejected signature", error: safe });
    } catch {
      /* logging must not change the rejection */
    }
    return { ...emptySettle("", "review", "Rejected.", 401), event: "" };
  }
  const event = readFlutterwaveWebhook(raw);
  if (!event) return { ...emptySettle("", "review", "Ignored.", 400), event: "" };
  if (event.event !== "charge.completed") {
    return { ...emptySettle(event.txRef, "review", "Ignored.", flutterwaveWebhookHttp({ signatureOk: true, event: event.event, phase: "ignored" })), event: event.event };
  }
  if (!isFlutterwaveReference(event.txRef)) {
    try {
      const { recordWebhook } = await import("@/lib/fulfilment.server");
      await recordWebhook({ provider: "flutterwave", eventKey: `unknown:${event.id || Date.now().toString(36)}`.slice(0, 180), status: "failed", summary: "Unknown reference", error: "No matching deposit" });
    } catch {
      /* ignore */
    }
    return { ...emptySettle(event.txRef, "review", FLUTTERWAVE_REVIEW, 200), event: event.event };
  }
  const settled = await verifyAndSettleFlutterwave({ txRef: event.txRef, transactionId: event.id });
  try {
    const { recordWebhook } = await import("@/lib/fulfilment.server");
    const ok = settled.phase === "credited";
    await recordWebhook({
      provider: "flutterwave",
      eventKey: event.txRef,
      status: ok ? "ok" : settled.phase === "pending" || settled.phase === "delayed" ? "failed" : "failed",
      summary: `charge.completed ${settled.phase}`.slice(0, 240),
      error: ok ? "" : settled.phase,
    });
  } catch (err) {
    console.error("flutterwave webhook log skipped", err instanceof Error ? err.name : "failed");
  }
  return { ...settled, event: event.event, http: flutterwaveWebhookHttp({ signatureOk: true, event: event.event, phase: settled.phase === "review" ? "review" : settled.phase }) };
}

export async function createFlutterwaveCheckout(input: {
  userId: string;
  email: string;
  name: string;
  phone: string;
  credit: number;
  charge: number;
  productId: string;
  redirectUrl: string;
}) {
  const cfg = readFlutterwaveEnv();
  const secret = flutterwaveOutboundSecret();
  if (!cfg.checkoutReady || !secret) return { error: FLUTTERWAVE_UNAVAILABLE, url: "", reference: "" };
  const credit = Math.round(input.credit);
  const charge = Math.round(input.charge);
  const email = String(input.email || "").trim().toLowerCase();
  if (!input.userId || !email || credit < 100 || credit > 500000 || charge < credit || charge > 2000000) {
    return { error: credit < 100 || credit > 500000 ? "Amount must be between ₦100 and ₦500,000." : FLUTTERWAVE_CHECKOUT_FAILED, url: "", reference: "" };
  }
  let redirect = "";
  try {
    const url = new URL(input.redirectUrl);
    const appHost = process.env.APP_URL ? new URL(process.env.APP_URL).hostname : "";
    const allowed = url.protocol === "https:" && (url.hostname === "veri-logs.com" || url.hostname === "www.veri-logs.com" || (appHost && url.hostname === appHost));
    if (allowed) redirect = url.toString();
  } catch {
    redirect = "";
  }
  if (!redirect) return { error: FLUTTERWAVE_CHECKOUT_FAILED, url: "", reference: "" };
  const reference = "fw_" + crypto.randomUUID().replace(/-/g, "").slice(0, 24);
  const sql = await getSql();
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, product_id, status, provider, currency, detail)
     values ($1, $2, $3, $4, $5, 'awaiting', 'flutterwave', 'NGN', '')`,
    [reference, input.userId, credit, charge, input.productId || ""],
  );
  const customer: { email: string; name?: string; phonenumber?: string } = { email };
  const name = String(input.name || "").trim().slice(0, 120);
  const phone = String(input.phone || "").replace(/[^\d+]/g, "").slice(0, 16);
  if (name) customer.name = name;
  if (/^\+?\d{7,16}$/.test(phone)) customer.phonenumber = phone;
  let res: Response;
  try {
    res = await fetcher(FLUTTERWAVE_PAYMENTS_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        tx_ref: reference,
        amount: charge,
        currency: "NGN",
        redirect_url: redirect,
        customer,
        customizations: { title: "VeriLogs", description: "Wallet deposit" },
        meta: { user_id: input.userId, credit, product_id: input.productId || "" },
      }),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    await sql.query("update shop_deposits set status = 'failed', detail = $2, updated_at = now() where reference = $1 and status = 'awaiting' and provider = 'flutterwave'", [reference, FLUTTERWAVE_CHECKOUT_FAILED]);
    return { error: FLUTTERWAVE_CHECKOUT_FAILED, url: "", reference };
  }
  const body = await res.json().catch(() => null) as { status?: string; data?: { link?: string } } | null;
  const link = hostedCheckoutUrl(String(body?.data?.link || ""));
  if (!res.ok || String(body?.status || "") !== "success" || !link) {
    await sql.query("update shop_deposits set status = 'failed', detail = $2, updated_at = now() where reference = $1 and status = 'awaiting' and provider = 'flutterwave'", [reference, FLUTTERWAVE_CHECKOUT_FAILED]);
    return { error: FLUTTERWAVE_CHECKOUT_FAILED, url: "", reference };
  }
  return { error: "", url: link, reference };
}

export async function recoverFlutterwaveDeposits() {
  const cfg = readFlutterwaveEnv();
  if (!cfg.checkoutReady) return { checked: 0, credited: 0, held: 0 };
  const sql = await getSql();
  const rows = await sql.query<{ reference: string; gateway_tx_id: string }>(
    `select reference, gateway_tx_id from shop_deposits
     where provider = 'flutterwave' and status in ('awaiting', 'pending_credit')
     order by updated_at asc
     limit 20`,
  );
  let credited = 0;
  let held = 0;
  for (const row of rows) {
    await sql.query("update shop_deposits set last_recover_at = now() where reference = $1", [row.reference]);
    const settled = await verifyAndSettleFlutterwave({ txRef: row.reference, transactionId: row.gateway_tx_id }).catch(() => null);
    if (!settled) continue;
    if (settled.applied) credited += 1;
    else if (settled.phase === "review" || settled.phase === "delayed" || settled.phase === "pending") held += 1;
  }
  return { checked: rows.length, credited, held };
}

export async function depositProvider(reference: string) {
  const sql = await getSql();
  const rows = await sql.query<{ provider: string }>("select provider from shop_deposits where reference = $1", [reference]);
  return rows[0]?.provider || "";
}
