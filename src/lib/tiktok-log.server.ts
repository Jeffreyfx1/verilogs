import { getSql } from "@/lib/db";
import {
  buildEventsApiBody,
  describeAccessToken,
  hashExternalId,
  postTikTokEvent,
  probeTikTokAccess,
  readAccessToken,
  readTestEventCode,
  redactSecret,
  serverEventRetryEligible,
  type ServerEventName,
} from "@/lib/tiktok-events.server";
import {
  TIKTOK_EVENTS,
  cleanLabel,
  purchaseTrackingDecision,
  safeSearchQuery,
  tiktokPixelId,
  walletTrackingDecision,
  type TikTokContent,
} from "@/lib/tiktok";

const SOFT = new Set(["ViewContent", "Search", "InitiateCheckout", "CompleteRegistration"]);

export type PixelClaimResult = {
  fire: boolean;
  duplicate: boolean;
  reason: string;
  eventId: string;
  eventName: "Purchase" | "WalletDeposit";
  props: TikTokContent | null;
};

type ClaimRow = {
  eventId: string;
  eventName: string;
  path: string;
  value: number;
  contentId: string;
  detail: string;
};

export async function savePixelClaim(input: ClaimRow): Promise<"inserted" | "sent" | "claimed"> {
  const sql = await getSql();
  const inserted = await sql.query<{ event_id: string }>(
    `insert into shop_pixel_events (event_id, event_name, status, path, value_ngn, content_id, detail)
     values ($1, $2, 'claimed', $3, $4, $5, $6)
     on conflict (event_id) do nothing
     returning event_id`,
    [input.eventId, input.eventName, input.path, Math.round(input.value) || 0, input.contentId, input.detail],
  );
  if (inserted[0]) return "inserted";
  const rows = await sql.query<{ status: string }>("select status from shop_pixel_events where event_id = $1", [input.eventId]);
  const status = rows[0]?.status || "claimed";
  if (status === "error") {
    const again = await sql.query<{ event_id: string }>(
      "update shop_pixel_events set status = 'claimed', detail = 'retry' where event_id = $1 and status = 'error' returning event_id",
      [input.eventId],
    );
    if (again[0]) return "inserted";
  }
  if (status === "sent" || status === "claimed") await noteDuplicate(input, status);
  return status === "sent" ? "sent" : "claimed";
}

async function noteDuplicate(input: ClaimRow, status: string) {
  const sql = await getSql();
  const id = `dup:${input.eventId}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 6)}`.slice(0, 160);
  await sql.query(
    `insert into shop_pixel_events (event_id, event_name, status, path, value_ngn, content_id, detail)
     values ($1, $2, 'duplicate', $3, $4, $5, $6)
     on conflict (event_id) do nothing`,
    [id, input.eventName, input.path, Math.round(input.value) || 0, input.contentId, `already ${status}`.slice(0, 80)],
  );
}

export async function finishPixelEvent(eventId: string, status: "sent" | "error") {
  const id = cleanLabel(eventId, 120);
  if (!id) return { ok: false, reason: "missing event" };
  const sql = await getSql();
  const next = status === "error" ? "error" : "sent";
  const updated = await sql.query<{ event_id: string }>(
    "update shop_pixel_events set status = $2, detail = $3 where event_id = $1 and status <> 'sent' returning event_id",
    [id, next, next === "sent" ? "browser accepted" : "browser dispatch failed"],
  );
  return { ok: !!updated[0], reason: updated[0] ? next : "already sent" };
}

export async function noteSoftPixel(input: { eventName: string; path: string; contentId: string; value: number; query: string }) {
  if (!SOFT.has(input.eventName)) return { ok: false, reason: "unsupported" };
  const query = input.eventName === "Search" ? safeSearchQuery(input.query) : "";
  if (input.eventName === "Search" && !query) return { ok: false, reason: "private" };
  const contentId = cleanLabel(input.eventName === "Search" ? query : input.contentId, 120);
  if (looksPrivate(contentId) || looksPrivate(input.path)) return { ok: false, reason: "private" };
  const value = Math.max(0, Math.round(Number(input.value) || 0));
  const eventId = `${input.eventName}:${contentId || "none"}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`.slice(0, 160);
  const sql = await getSql();
  await sql.query(
    `insert into shop_pixel_events (event_id, event_name, status, path, value_ngn, content_id, detail)
     values ($1, $2, 'sent', $3, $4, $5, $6)`,
    [eventId, input.eventName, cleanLabel(input.path, 120), value, contentId, input.eventName === "Search" ? "search" : "catalogue"],
  );
  return { ok: true, reason: "sent", eventId };
}

function looksPrivate(value: string) {
  if (!value) return false;
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(value)) return true;
  if (/(?:\+?\d[\d\s().-]{7,}\d)/.test(value)) return true;
  if (/password|otp|api[_ -]?key|secret|wallet balance/i.test(value)) return true;
  return false;
}

export async function claimPixel(kind: "purchase" | "wallet", id: string): Promise<PixelClaimResult> {
  if (kind === "wallet") return claimWallet(id);
  return claimPurchase(id);
}

async function claimPurchase(orderId: string): Promise<PixelClaimResult> {
  const { pixelPurchaseFacts } = await import("@/lib/shop-core.server");
  const looked = await pixelPurchaseFacts(orderId);
  const empty = (reason: string, eventId = ""): PixelClaimResult => ({
    fire: false, duplicate: false, reason, eventId, eventName: "Purchase", props: null,
  });
  if (looked.error || !looked.facts) return empty(looked.error || "missing order");
  const decision = purchaseTrackingDecision(looked.facts);
  if (!decision.fire || !decision.props) return { ...empty(decision.reason, decision.eventId) };
  const hints = await browserHints();
  const emitted = await emitServerEvent({
    eventName: "Purchase",
    eventId: decision.eventId,
    props: decision.props,
    userId: looked.facts.userId,
    pageUrl: pageUrl(`/purchase-result/${encodeURIComponent(looked.facts.orderId)}`),
    contentId: decision.props.content_id,
    value: decision.props.value || 0,
    detail: "purchase",
    ip: hints.ip,
    userAgent: hints.userAgent,
  });
  if (!emitted.inserted) {
    return { fire: false, duplicate: true, reason: emitted.reason, eventId: decision.eventId, eventName: "Purchase", props: null };
  }
  return { fire: true, duplicate: false, reason: "confirmed", eventId: decision.eventId, eventName: "Purchase", props: decision.props };
}

async function claimWallet(reference: string): Promise<PixelClaimResult> {
  const { pixelDepositFacts } = await import("@/lib/shop-core.server");
  const looked = await pixelDepositFacts(reference);
  const empty = (reason: string, eventId = ""): PixelClaimResult => ({
    fire: false, duplicate: false, reason, eventId, eventName: "WalletDeposit", props: null,
  });
  if (looked.error || !looked.facts) return empty(looked.error || "missing reference");
  const linked = await linkedPurchaseOrderId(looked.facts.reference);
  if (linked) return empty("purchase", `wallet:${looked.facts.reference}`);
  const decision = walletTrackingDecision(looked.facts);
  if (!decision.fire || !decision.props) return { ...empty(decision.reason, decision.eventId) };
  const hints = await browserHints();
  const emitted = await emitServerEvent({
    eventName: "WalletDeposit",
    eventId: decision.eventId,
    props: decision.props,
    userId: looked.facts.userId,
    pageUrl: pageUrl("/dashboard/wallet"),
    contentId: "wallet",
    value: decision.props.value || 0,
    detail: "wallet",
    ip: hints.ip,
    userAgent: hints.userAgent,
  });
  if (!emitted.inserted) {
    return { fire: false, duplicate: true, reason: emitted.reason, eventId: decision.eventId, eventName: "WalletDeposit", props: null };
  }
  return { fire: true, duplicate: false, reason: "credited", eventId: decision.eventId, eventName: "WalletDeposit", props: decision.props };
}

type EmitInput = {
  eventName: ServerEventName;
  eventId: string;
  props: TikTokContent;
  userId: string;
  pageUrl: string;
  contentId: string;
  value: number;
  detail: string;
  ip?: string;
  userAgent?: string;
  fetchImpl?: typeof fetch;
  attempts?: number;
  sleep?: (ms: number) => Promise<void>;
};

export async function emitServerEvent(input: EmitInput) {
  const saved = await savePixelClaim({
    eventId: input.eventId,
    eventName: input.eventName,
    path: "",
    value: input.value,
    contentId: input.contentId,
    detail: input.detail,
  });
  const delivery = await deliverStoredEvent(input);
  return { inserted: saved === "inserted", accepted: delivery.accepted, reason: delivery.reason, attempts: delivery.attempts };
}

async function deliverStoredEvent(input: EmitInput) {
  const token = readAccessToken();
  const pixelId = tiktokPixelId();
  const sql = await getSql();
  if (!token || !pixelId) {
    await sql.query(
      `update shop_pixel_events set api_status = 'unconfigured', api_code = 'unconfigured', api_detail = $2, api_at = now()
       where event_id = $1 and api_status in ('', 'error')`,
      [input.eventId, "Events API token is not set"],
    );
    return { accepted: false, reason: "unconfigured", attempts: 0 };
  }
  if (!input.userId) {
    await sql.query(
      `update shop_pixel_events set api_status = 'error', api_code = 'missing', api_detail = 'missing customer key', api_at = now()
       where event_id = $1 and api_status in ('', 'error', 'sending')`,
      [input.eventId],
    );
    return { accepted: false, reason: "missing customer key", attempts: 0 };
  }
  const claimed = await sql.query<{ event_id: string }>(
    `update shop_pixel_events set api_status = 'sending', api_at = now()
     where event_id = $1 and (
       api_status in ('', 'error', 'unconfigured')
       or (api_status = 'sending' and (api_at is null or api_at < now() - interval '60 seconds'))
     )
     returning event_id`,
    [input.eventId],
  );
  if (!claimed[0]) return { accepted: false, reason: "duplicate", attempts: 0 };
  const body = buildEventsApiBody({
    pixelId,
    event: input.eventName,
    eventId: input.eventId,
    eventTime: Math.floor(Date.now() / 1000),
    props: input.props,
    pageUrl: input.pageUrl,
    externalId: hashExternalId(input.userId),
    ip: cleanIp(input.ip || ""),
    userAgent: cleanAgent(input.userAgent || "", token),
    testEventCode: readTestEventCode(),
  });
  const result = await postTikTokEvent({ body, token, fetchImpl: input.fetchImpl, attempts: input.attempts, sleep: input.sleep });
  const detail = redactSecret(result.detail, token);
  await sql.query(
    `update shop_pixel_events set api_status = $2, api_code = $3, api_detail = $4, api_at = now() where event_id = $1`,
    [input.eventId, result.accepted ? "accepted" : "error", result.code, detail],
  );
  return { accepted: result.accepted, reason: result.accepted ? "accepted" : detail || result.code, attempts: result.attempts };
}

export async function retryServerPixel(kind: "purchase" | "wallet", id: string) {
  if (kind === "wallet") {
    const { pixelDepositFacts } = await import("@/lib/shop-core.server");
    const looked = await pixelDepositFacts(id);
    if (looked.error || !looked.facts) return { accepted: false, reason: looked.error || "missing reference" };
    if (await linkedPurchaseOrderId(looked.facts.reference)) return { accepted: false, reason: "purchase" };
    const decision = walletTrackingDecision(looked.facts);
    if (!decision.fire || !decision.props) return { accepted: false, reason: decision.reason };
    const hints = await browserHints();
    const emitted = await emitServerEvent({
      eventName: "WalletDeposit",
      eventId: decision.eventId,
      props: decision.props,
      userId: looked.facts.userId,
      pageUrl: pageUrl("/dashboard/wallet"),
      contentId: "wallet",
      value: decision.props.value || 0,
      detail: "wallet",
      ip: hints.ip,
      userAgent: hints.userAgent,
    });
    return { accepted: emitted.accepted, reason: emitted.reason };
  }
  const { pixelPurchaseFacts } = await import("@/lib/shop-core.server");
  const looked = await pixelPurchaseFacts(id);
  if (looked.error || !looked.facts) return { accepted: false, reason: looked.error || "missing order" };
  const decision = purchaseTrackingDecision(looked.facts);
  if (!decision.fire || !decision.props) return { accepted: false, reason: decision.reason };
  const hints = await browserHints();
  const emitted = await emitServerEvent({
    eventName: "Purchase",
    eventId: decision.eventId,
    props: decision.props,
    userId: looked.facts.userId,
    pageUrl: pageUrl(`/purchase-result/${encodeURIComponent(looked.facts.orderId)}`),
    contentId: decision.props.content_id,
    value: decision.props.value || 0,
    detail: "purchase",
    ip: hints.ip,
    userAgent: hints.userAgent,
  });
  return { accepted: emitted.accepted, reason: emitted.reason };
}

export async function reportSettledPaystack(reference: string) {
  const clean = String(reference || "").replace(/[^\w-]/g, "").slice(0, 80);
  if (!clean) return { sent: false, accepted: false, reason: "missing reference" };
  const sql = await getSql();
  const deposits = await sql.query<{ reference: string; user_id: string; credit: number; status: string; product_id: string }>(
    "select reference, user_id, credit, status, product_id from shop_deposits where reference = $1",
    [clean],
  );
  const deposit = deposits[0];
  if (!deposit || deposit.status !== "credited") return { sent: false, accepted: false, reason: "unverified" };
  const orderId = await linkedPurchaseOrderId(clean);
  if (orderId) {
    const order = await readShopOrder(orderId);
    if (!order || order.userId !== deposit.user_id) return { sent: false, accepted: false, reason: "missing order" };
    const { purchaseView } = await import("@/lib/fulfilment");
    const view = purchaseView(order, order.messages || []);
    const decision = purchaseTrackingDecision({
      orderId: order.id,
      productId: order.productId || "",
      title: view.title,
      service: view.service || order.service || "",
      category: order.category,
      amount: Math.round(Number(order.amount) || 0),
      status: order.status,
      phase: view.phase,
      quantity: 1,
    });
    if (!decision.fire || !decision.props) return { sent: false, accepted: false, reason: decision.reason };
    const emitted = await emitServerEvent({
      eventName: "Purchase",
      eventId: decision.eventId,
      props: decision.props,
      userId: order.userId,
      pageUrl: pageUrl(`/purchase-result/${encodeURIComponent(order.id)}`),
      contentId: decision.props.content_id,
      value: decision.props.value || 0,
      detail: "purchase",
    });
    return { sent: true, accepted: emitted.accepted, reason: emitted.reason, duplicate: !emitted.inserted };
  }
  if (deposit.product_id) {
    return { sent: false, accepted: false, reason: "purchase pending" };
  }
  const decision = walletTrackingDecision({ reference: deposit.reference, amount: Number(deposit.credit) || 0, status: deposit.status });
  if (!decision.fire || !decision.props) return { sent: false, accepted: false, reason: decision.reason };
  const emitted = await emitServerEvent({
    eventName: "WalletDeposit",
    eventId: decision.eventId,
    props: decision.props,
    userId: deposit.user_id,
    pageUrl: pageUrl("/dashboard/wallet"),
    contentId: "wallet",
    value: decision.props.value || 0,
    detail: "wallet",
  });
  return { sent: true, accepted: emitted.accepted, reason: emitted.reason, duplicate: !emitted.inserted };
}

async function linkedPurchaseOrderId(reference: string) {
  const sql = await getSql();
  const rows = await sql.query<{ order_id: string }>(
    "select order_id from shop_idempotency where key = $1 or key = $2",
    [`paystack:${reference}`.slice(0, 80), `flutterwave:${reference}`.slice(0, 80)],
  );
  return String(rows[0]?.order_id || "");
}

async function readShopOrder(orderId: string) {
  const sql = await getSql();
  const rows = await sql.query<{ doc: string }>("select doc from shop_state where id = 'main'", []);
  try {
    const doc = rows[0]?.doc ? JSON.parse(rows[0].doc) as { orders?: Array<{ id: string; userId: string; productId?: string; title?: string; service?: string; category: string; amount: number; status: string; phone?: string; code?: string; server?: string; network?: string; detail?: string; providerStatus?: string; providerOrderId?: string; delivery?: string; country?: string; messages?: { at: string; sender: string; text: string; code: string }[]; createdAt?: string; expiresAt?: string }> } : null;
    return doc?.orders?.find((item) => item.id === orderId) || null;
  } catch {
    return null;
  }
}

function pageUrl(path: string) {
  return `${siteOrigin()}${path.startsWith("/") ? path : `/${path}`}`;
}

function siteOrigin() {
  const raw = String(process.env.APP_URL || "https://veri-logs.com").trim();
  try {
    return new URL(raw.includes("://") ? raw : `https://${raw}`).origin;
  } catch {
    return "https://veri-logs.com";
  }
}

function cleanIp(value: string) {
  const ip = String(value || "").split(",")[0].trim();
  return /^[\d.a-fA-F:]{3,64}$/.test(ip) ? ip : "";
}

function cleanAgent(value: string, token: string) {
  const agent = String(value || "").replace(/[\r\n]/g, " ").trim().slice(0, 180);
  if (!agent || (token && agent.includes(token))) return "";
  return agent;
}

async function browserHints() {
  try {
    const { getRequest } = await import("@tanstack/react-start/server");
    const request = getRequest();
    if (!request) return { ip: "", userAgent: "" };
    return {
      ip: cleanIp(request.headers.get("x-forwarded-for") || ""),
      userAgent: request.headers.get("user-agent") || "",
    };
  } catch {
    return { ip: "", userAgent: "" };
  }
}

async function countPendingRetries() {
  const sql = await getSql();
  const rows = await sql.query<{ event_id: string; event_name: string; api_status: string; api_code: string }>(
    `select event_id, event_name, api_status, api_code from shop_pixel_events
     where event_name in ('Purchase', 'WalletDeposit') and api_status in ('error', 'unconfigured')`,
  );
  return rows.filter((row) => serverEventRetryEligible({
    eventId: row.event_id,
    eventName: row.event_name,
    apiStatus: row.api_status,
    apiCode: row.api_code,
  })).length;
}

async function markPixelSkipped(eventId: string, reason: string) {
  const sql = await getSql();
  await sql.query(
    `update shop_pixel_events set api_status = 'skipped', api_code = 'ineligible', api_detail = $2, api_at = now()
     where event_id = $1 and api_status <> 'accepted'`,
    [eventId, cleanLabel(reason, 80) || "not eligible"],
  );
  return { accepted: false, skipped: true as const };
}

async function resendStoredEvent(eventId: string, eventName: string, options?: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> }) {
  if (eventName === "Purchase") {
    const orderId = eventId.slice("purchase:".length).slice(0, 80);
    if (!orderId || eventId !== `purchase:${orderId}`) return markPixelSkipped(eventId, "bad id");
    const order = await readShopOrder(orderId);
    if (!order?.userId) return markPixelSkipped(eventId, "order missing");
    const { purchaseView } = await import("@/lib/fulfilment");
    const view = purchaseView(order, order.messages || []);
    const decision = purchaseTrackingDecision({
      orderId: order.id,
      productId: order.productId || "",
      title: view.title,
      service: view.service || order.service || "",
      category: order.category,
      amount: Math.round(Number(order.amount) || 0),
      status: order.status,
      phase: view.phase,
      quantity: 1,
    });
    if (!decision.fire || !decision.props || decision.eventId !== eventId) return markPixelSkipped(eventId, decision.reason || "not eligible");
    const delivery = await deliverStoredEvent({
      eventName: "Purchase",
      eventId,
      props: decision.props,
      userId: order.userId,
      pageUrl: pageUrl(`/purchase-result/${encodeURIComponent(order.id)}`),
      contentId: decision.props.content_id,
      value: decision.props.value || 0,
      detail: "purchase",
      fetchImpl: options?.fetchImpl,
      sleep: options?.sleep,
    });
    return { accepted: delivery.accepted, skipped: delivery.reason === "duplicate" };
  }
  if (eventName === "WalletDeposit") {
    const reference = eventId.slice("wallet:".length).replace(/[^\w-]/g, "").slice(0, 80);
    if (!reference || eventId !== `wallet:${reference}`) return markPixelSkipped(eventId, "bad id");
    const sql = await getSql();
    const deposits = await sql.query<{ reference: string; user_id: string; credit: number; status: string }>(
      "select reference, user_id, credit, status from shop_deposits where reference = $1",
      [reference],
    );
    const deposit = deposits[0];
    if (!deposit || deposit.status !== "credited") return markPixelSkipped(eventId, deposit ? "unverified" : "deposit missing");
    if (await linkedPurchaseOrderId(reference)) return markPixelSkipped(eventId, "purchase");
    const decision = walletTrackingDecision({ reference: deposit.reference, amount: Number(deposit.credit) || 0, status: deposit.status });
    if (!decision.fire || !decision.props || decision.eventId !== eventId) return markPixelSkipped(eventId, decision.reason || "not eligible");
    const delivery = await deliverStoredEvent({
      eventName: "WalletDeposit",
      eventId,
      props: decision.props,
      userId: deposit.user_id,
      pageUrl: pageUrl("/dashboard/wallet"),
      contentId: "wallet",
      value: decision.props.value || 0,
      detail: "wallet",
      fetchImpl: options?.fetchImpl,
      sleep: options?.sleep,
    });
    return { accepted: delivery.accepted, skipped: delivery.reason === "duplicate" };
  }
  return markPixelSkipped(eventId, "unsupported");
}

export async function retryEligibleServerEvents(options?: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> }) {
  const described = describeAccessToken();
  const pendingNow = async () => {
    try {
      return await countPendingRetries();
    } catch {
      return 0;
    }
  };
  if (!described.configured) {
    return {
      error: described.note || "TIKTOK_ACCESS_TOKEN is not set on the server.",
      state: "not_configured" as const,
      code: "",
      detail: described.note,
      checked: 0,
      accepted: 0,
      failed: 0,
      skipped: 0,
      pending: await pendingNow(),
    };
  }
  const auth = await probeTikTokAccess({ fetchImpl: options?.fetchImpl });
  if (auth.state !== "verified") {
    return {
      error: "TikTok did not authenticate this token, so no event was retried.",
      state: auth.state,
      code: auth.code,
      detail: auth.detail,
      checked: 0,
      accepted: 0,
      failed: 0,
      skipped: 0,
      pending: await pendingNow(),
    };
  }
  const sql = await getSql();
  const rows = await sql.query<{ event_id: string; event_name: string; api_status: string; api_code: string }>(
    `select event_id, event_name, api_status, api_code from shop_pixel_events
     where event_name in ('Purchase', 'WalletDeposit') and api_status in ('error', 'unconfigured')
     order by created_at asc
     limit 30`,
  );
  let checked = 0;
  let accepted = 0;
  let failed = 0;
  let skipped = 0;
  for (const row of rows) {
    const eligible = serverEventRetryEligible({
      eventId: row.event_id,
      eventName: row.event_name,
      apiStatus: row.api_status,
      apiCode: row.api_code,
    });
    if (!eligible) {
      skipped += 1;
      continue;
    }
    checked += 1;
    const result = await resendStoredEvent(row.event_id, row.event_name, options);
    if (result.accepted) accepted += 1;
    else if (result.skipped) skipped += 1;
    else failed += 1;
  }
  return {
    error: null as string | null,
    state: "verified" as const,
    code: auth.code,
    detail: auth.detail,
    checked,
    accepted,
    failed,
    skipped,
    pending: await pendingNow(),
  };
}

export async function pixelDeskData() {
  const { adminContext } = await import("@/lib/shop-core.server");
  const admin = await adminContext();
  const pixelId = tiktokPixelId();
  const empty = {
    error: admin ? null as string | null : "Only an admin can do that.",
    configured: !!pixelId,
    pixelId: pixelId || "",
    pixelName: "VERILOGS",
    eventsApi: false,
    tokenConfigured: false,
    tokenNote: "",
    authState: "not_configured" as "not_configured" | "verified" | "failed" | "unreachable",
    authCode: "",
    authDetail: "",
    pendingRetries: 0,
    eventsApiTest: false,
    events: [...TIKTOK_EVENTS],
    omitted: [
      { event: "AddToCart", reason: "Verilogs has no cart. Purchases go straight to checkout." },
      { event: "AddPaymentInfo", reason: "Card details are entered on Flutterwave, not on Verilogs." },
    ],
    lastSent: null as { eventName: string; eventId: string; at: string; value: number; contentId: string } | null,
    lastServer: null as { eventName: string; eventId: string; at: string; value: number; contentId: string; apiCode: string } | null,
    lastFailed: null as { eventName: string; eventId: string; at: string; value: number; contentId: string; apiCode: string; detail: string } | null,
    duplicates: 0,
    errors: 0,
    apiErrors: 0,
    sent: 0,
    rows: [] as { eventId: string; eventName: string; status: string; path: string; value: number; contentId: string; detail: string; at: string; apiStatus: string; apiCode: string; apiDetail: string }[],
  };
  if (!admin) return empty;
  const sql = await getSql();
  const token = readAccessToken();
  const counts = await sql.query<{ status: string; n: number }>(
    "select status, count(*)::int as n from shop_pixel_events group by status",
  );
  const byStatus = new Map(counts.map((row) => [row.status, Number(row.n) || 0]));
  const apiCounts = await sql.query<{ api_status: string; n: number }>(
    "select api_status, count(*)::int as n from shop_pixel_events where api_status <> '' group by api_status",
  );
  const byApi = new Map(apiCounts.map((row) => [row.api_status, Number(row.n) || 0]));
  const last = await sql.query<{ event_name: string; event_id: string; created_at: string | Date; value_ngn: number; content_id: string }>(
    "select event_name, event_id, created_at, value_ngn, content_id from shop_pixel_events where status = 'sent' order by created_at desc limit 1",
  );
  const lastServer = await sql.query<{ event_name: string; event_id: string; api_at: string | Date | null; created_at: string | Date; value_ngn: number; content_id: string; api_code: string }>(
    "select event_name, event_id, api_at, created_at, value_ngn, content_id, api_code from shop_pixel_events where api_status = 'accepted' order by coalesce(api_at, created_at) desc limit 1",
  );
  const lastFailed = await sql.query<{ event_name: string; event_id: string; api_at: string | Date | null; created_at: string | Date; value_ngn: number; content_id: string; api_code: string; api_detail: string }>(
    "select event_name, event_id, api_at, created_at, value_ngn, content_id, api_code, api_detail from shop_pixel_events where api_status = 'error' order by coalesce(api_at, created_at) desc limit 1",
  );
  const rows = await sql.query<{
    event_id: string; event_name: string; status: string; path: string; value_ngn: number; content_id: string; detail: string; created_at: string | Date;
    api_status: string; api_code: string; api_detail: string;
  }>("select event_id, event_name, status, path, value_ngn, content_id, detail, created_at, api_status, api_code, api_detail from shop_pixel_events order by created_at desc limit 40");
  const stamp = (value: string | Date | null | undefined) => value instanceof Date ? value.toISOString() : String(value || "");
  const serverOf = (row: { event_name: string; event_id: string; api_at: string | Date | null; created_at: string | Date; value_ngn: number; content_id: string; api_code: string }) => ({
    eventName: row.event_name,
    eventId: row.event_id,
    at: stamp(row.api_at || row.created_at),
    value: Number(row.value_ngn) || 0,
    contentId: row.content_id,
    apiCode: row.api_code,
  });
  const described = describeAccessToken();
  let auth: { state: "not_configured" | "verified" | "failed" | "unreachable"; code: string; detail: string } = {
    state: described.configured ? "failed" : "not_configured",
    code: "",
    detail: described.note,
  };
  if (described.configured) {
    try {
      auth = await probeTikTokAccess();
    } catch {
      auth = { state: "unreachable", code: "network", detail: "TikTok could not be reached. Nothing was marked accepted." };
    }
  }
  let pendingRetries = 0;
  try {
    pendingRetries = await countPendingRetries();
  } catch {
    pendingRetries = 0;
  }
  return {
    ...empty,
    error: null as string | null,
    eventsApi: described.configured,
    tokenConfigured: described.configured,
    tokenNote: described.note,
    authState: auth.state,
    authCode: auth.code,
    authDetail: redactSecret(auth.detail, token),
    pendingRetries,
    eventsApiTest: !!readTestEventCode(),
    lastSent: last[0] ? {
      eventName: last[0].event_name,
      eventId: last[0].event_id,
      at: stamp(last[0].created_at),
      value: Number(last[0].value_ngn) || 0,
      contentId: last[0].content_id,
    } : null,
    lastServer: lastServer[0] ? serverOf(lastServer[0]) : null,
    lastFailed: lastFailed[0] ? { ...serverOf(lastFailed[0]), detail: redactSecret(lastFailed[0].api_detail, token) } : null,
    duplicates: byStatus.get("duplicate") || 0,
    errors: byStatus.get("error") || 0,
    apiErrors: byApi.get("error") || 0,
    sent: byStatus.get("sent") || 0,
    rows: rows.map((row) => ({
      eventId: row.event_id,
      eventName: row.event_name,
      status: row.status,
      path: row.path,
      value: Number(row.value_ngn) || 0,
      contentId: row.content_id,
      detail: redactSecret(row.detail, token),
      at: stamp(row.created_at),
      apiStatus: row.api_status || "",
      apiCode: row.api_code || "",
      apiDetail: redactSecret(row.api_detail || "", token),
    })),
  };
}
