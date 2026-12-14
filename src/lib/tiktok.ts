/** TikTok pixel parameters. No network, no database, no customer secrets. */

export const TIKTOK_PIXEL_NAME = "VERILOGS";
export const TIKTOK_PIXEL_DEFAULT_ID = "DA1P8LRC77U575JECKR0";

const RETIRED = new Set(["airtime", "smm", "cable", "electricity", "exam", "giftcard", "betting"]);
const PURCHASE_STATUS = new Set(["waiting", "received", "completed"]);
const BLOCKED_PHASE = new Set(["cancelled", "expired"]);

export type TikTokContent = {
  content_id: string;
  content_type: "product";
  content_name: string;
  content_category: string;
  quantity: number;
  value?: number;
  currency: "NGN";
  content_ids: string[];
  contents: Array<{
    content_id: string;
    content_type: "product";
    content_name: string;
    content_category: string;
    quantity: number;
    price?: number;
  }>;
  description?: string;
  order_id?: string;
};

export type PurchaseTrackInput = {
  orderId: string;
  productId?: string;
  title?: string;
  service?: string;
  category?: string;
  amount?: number;
  status?: string;
  phase?: string;
  quantity?: number;
};

export function tiktokPixelId(override?: string) {
  const fromEnv = override ?? readPixelEnv();
  const chosen = String(fromEnv || TIKTOK_PIXEL_DEFAULT_ID).trim().toUpperCase();
  return /^[A-Z0-9]{8,32}$/.test(chosen) ? chosen : "";
}

/** Official browser base code. One load and one initial page view. Empty when the id is not usable. */
export function tiktokBaseSnippet(pixelId = tiktokPixelId()) {
  if (!/^[A-Z0-9]{8,32}$/.test(pixelId)) return "";
  return `!function(w,d,t){w.TiktokAnalyticsObject=t;var ttq=w[t]=w[t]||[];ttq.methods=["page","track","identify","instances","debug","on","off","once","ready","alias","group","enableCookie","disableCookie","holdConsent","revokeConsent","grantConsent"],ttq.setAndDefer=function(t,e){t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}};for(var i=0;i<ttq.methods.length;i++)ttq.setAndDefer(ttq,ttq.methods[i]);ttq.instance=function(t){for(var e=ttq._i[t]||[],n=0;n<ttq.methods.length;n++)ttq.setAndDefer(e,ttq.methods[n]);return e},ttq.load=function(e,n){if(ttq._i&&ttq._i[e]&&ttq._i[e]._u)return;var r="https://analytics.tiktok.com/i18n/pixel/events.js",o=n&&n.partner;ttq._i=ttq._i||{},ttq._i[e]=[],ttq._i[e]._u=r,ttq._t=ttq._t||{},ttq._t[e]=+new Date,ttq._o=ttq._o||{},ttq._o[e]=n||{};n=document.createElement("script");n.type="text/javascript",n.async=!0,n.src=r+"?sdkid="+e+"&lib="+t;e=document.getElementsByTagName("script")[0];e.parentNode.insertBefore(n,e)};if(!(ttq._i&&ttq._i['${pixelId}']&&ttq._i['${pixelId}']._u)){ttq.load('${pixelId}');ttq.page();}w.__vlTikTokBase='${pixelId}'}(window,document,'ttq');`;
}

function readPixelEnv() {
  try {
    const env = (import.meta as { env?: { VITE_TIKTOK_PIXEL_ID?: string } }).env;
    return env?.VITE_TIKTOK_PIXEL_ID || "";
  } catch {
    return "";
  }
}

export function cleanLabel(value: unknown, max = 80) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Remove phone-shaped text. Product names must not carry a customer number. */
export function scrubContact(value: unknown, max = 120) {
  return cleanLabel(value, max).replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, " ").replace(/\s+/g, " ").trim();
}

/** Drop searches that look like a phone, email, code, or secret. */
export function safeSearchQuery(raw: unknown) {
  const query = cleanLabel(raw, 80);
  if (!query) return "";
  if (/password|otp|one[-\s]?time|api[_ -]?key|secret|token|pin\b|wallet|balance/i.test(query)) return "";
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(query)) return "";
  if (/(?:\+?\d[\d\s().-]{7,}\d)/.test(query)) return "";
  if (/^\d{4,}$/.test(query.replace(/\s/g, ""))) return "";
  return query.replace(/[^\p{L}\p{N}\s._+-]/gu, "").trim();
}

export function contentParams(input: {
  id: string;
  name: string;
  category: string;
  value?: number;
  quantity?: number;
  orderId?: string;
}): TikTokContent {
  const contentId = cleanLabel(input.id, 120);
  const category = scrubContact(input.category, 40) || "product";
  const name = scrubContact(input.name, 120) || (looksLikePhone(contentId) ? category : contentId);
  const quantity = Math.max(1, Math.round(Number(input.quantity) || 1));
  const amount = Math.round(Number(input.value) || 0);
  const row: TikTokContent = {
    content_id: contentId,
    content_type: "product",
    content_name: name,
    content_category: category,
    description: name,
    quantity,
    currency: "NGN",
    content_ids: contentId ? [contentId] : [],
    contents: [{
      content_id: contentId,
      content_type: "product",
      content_name: name,
      content_category: category,
      quantity,
      ...(amount > 0 ? { price: amount } : {}),
    }],
  };
  if (amount > 0) row.value = amount;
  const orderId = cleanLabel(input.orderId, 80);
  if (orderId) row.order_id = orderId;
  return row;
}

function looksLikePhone(value: string) {
  const digits = value.replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15 && digits.length >= value.replace(/\s/g, "").length - 2;
}

export function searchParams(query: string) {
  const safe = safeSearchQuery(query);
  if (!safe) return null;
  return { query: safe, search_string: safe };
}

export function isOperationalCategory(category: string) {
  const name = cleanLabel(category, 40).toLowerCase();
  if (!name || RETIRED.has(name)) return false;
  return true;
}

export function purchaseTrackingDecision(input: PurchaseTrackInput) {
  const orderId = cleanLabel(input.orderId, 80);
  const status = cleanLabel(input.status, 40).toLowerCase();
  const phase = cleanLabel(input.phase, 40).toLowerCase();
  const category = cleanLabel(input.category, 40).toLowerCase();
  const eventId = orderId ? `purchase:${orderId}` : "";
  const blocked = (reason: string) => ({ fire: false as const, reason, eventId, props: null as TikTokContent | null });
  if (!orderId) return blocked("missing order");
  if (status === "refunded" || status === "cancelled" || status === "failed") return blocked(status);
  if (BLOCKED_PHASE.has(phase)) return blocked(phase);
  if (!PURCHASE_STATUS.has(status)) return blocked("unconfirmed");
  if (!isOperationalCategory(category)) return blocked("retired");
  const amount = Math.round(Number(input.amount) || 0);
  if (!(amount > 0)) return blocked("no value");
  const contentId = cleanLabel(input.productId, 120) || cleanLabel(input.service, 120) || orderId;
  const name = cleanLabel(input.title, 120) || cleanLabel(input.service, 120) || contentId;
  return {
    fire: true as const,
    reason: "confirmed",
    eventId,
    props: contentParams({
      id: contentId,
      name,
      category,
      value: amount,
      quantity: input.quantity,
      orderId,
    }),
  };
}

export function walletTrackingDecision(input: { reference: string; amount: number; status: string }) {
  const reference = cleanLabel(input.reference, 80);
  const eventId = reference ? `wallet:${reference}` : "";
  if (!reference) return { fire: false as const, reason: "missing reference", eventId, props: null as TikTokContent | null };
  if (cleanLabel(input.status, 40).toLowerCase() !== "credited") return { fire: false as const, reason: "unverified", eventId, props: null };
  const amount = Math.round(Number(input.amount) || 0);
  if (!(amount > 0)) return { fire: false as const, reason: "no value", eventId, props: null };
  return {
    fire: true as const,
    reason: "credited",
    eventId,
    props: contentParams({ id: "wallet", name: "Wallet top up", category: "wallet", value: amount, quantity: 1 }),
  };
}

export const TIKTOK_EVENTS = [
  "PageView",
  "ViewContent",
  "Search",
  "InitiateCheckout",
  "CompleteRegistration",
  "Purchase",
  "WalletDeposit",
] as const;

export type TikTokEventName = (typeof TIKTOK_EVENTS)[number] | "AddToCart" | "AddPaymentInfo";
