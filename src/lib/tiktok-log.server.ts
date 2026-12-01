import { getSql } from "@/lib/db";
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
  const saved = await savePixelClaim({
    eventId: decision.eventId,
    eventName: "Purchase",
    path: "",
    value: decision.props.value || 0,
    contentId: decision.props.content_id,
    detail: "purchase",
  });
  if (saved !== "inserted") {
    return { fire: false, duplicate: true, reason: saved, eventId: decision.eventId, eventName: "Purchase", props: null };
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
  const decision = walletTrackingDecision(looked.facts);
  if (!decision.fire || !decision.props) return { ...empty(decision.reason, decision.eventId) };
  const saved = await savePixelClaim({
    eventId: decision.eventId,
    eventName: "WalletDeposit",
    path: "",
    value: decision.props.value || 0,
    contentId: "wallet",
    detail: "wallet",
  });
  if (saved !== "inserted") {
    return { fire: false, duplicate: true, reason: saved, eventId: decision.eventId, eventName: "WalletDeposit", props: null };
  }
  return { fire: true, duplicate: false, reason: "credited", eventId: decision.eventId, eventName: "WalletDeposit", props: decision.props };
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
    events: [...TIKTOK_EVENTS],
    omitted: [
      { event: "AddToCart", reason: "Verilogs has no cart. Purchases go straight to checkout." },
      { event: "AddPaymentInfo", reason: "Card details are entered on Paystack, not on Verilogs." },
    ],
    lastSent: null as { eventName: string; eventId: string; at: string; value: number; contentId: string } | null,
    duplicates: 0,
    errors: 0,
    sent: 0,
    rows: [] as { eventId: string; eventName: string; status: string; path: string; value: number; contentId: string; detail: string; at: string }[],
  };
  if (!admin) return empty;
  const sql = await getSql();
  const counts = await sql.query<{ status: string; n: number }>(
    "select status, count(*)::int as n from shop_pixel_events group by status",
  );
  const byStatus = new Map(counts.map((row) => [row.status, Number(row.n) || 0]));
  const last = await sql.query<{ event_name: string; event_id: string; created_at: string | Date; value_ngn: number; content_id: string }>(
    "select event_name, event_id, created_at, value_ngn, content_id from shop_pixel_events where status = 'sent' order by created_at desc limit 1",
  );
  const rows = await sql.query<{
    event_id: string; event_name: string; status: string; path: string; value_ngn: number; content_id: string; detail: string; created_at: string | Date;
  }>("select event_id, event_name, status, path, value_ngn, content_id, detail, created_at from shop_pixel_events order by created_at desc limit 40");
  const stamp = (value: string | Date) => value instanceof Date ? value.toISOString() : String(value || "");
  return {
    ...empty,
    error: null as string | null,
    eventsApi: !!(process.env.TIKTOK_EVENTS_API_TOKEN || process.env.TIKTOK_ACCESS_TOKEN),
    lastSent: last[0] ? {
      eventName: last[0].event_name,
      eventId: last[0].event_id,
      at: stamp(last[0].created_at),
      value: Number(last[0].value_ngn) || 0,
      contentId: last[0].content_id,
    } : null,
    duplicates: byStatus.get("duplicate") || 0,
    errors: byStatus.get("error") || 0,
    sent: byStatus.get("sent") || 0,
    rows: rows.map((row) => ({
      eventId: row.event_id,
      eventName: row.event_name,
      status: row.status,
      path: row.path,
      value: Number(row.value_ngn) || 0,
      contentId: row.content_id,
      detail: row.detail,
      at: stamp(row.created_at),
    })),
  };
}
