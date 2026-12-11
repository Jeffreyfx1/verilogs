/** Customer purchase history. Reads existing orders. It does not create or change them. */

import { deliveryFormatHint } from "@/lib/account-delivery";

export const BILL_CATEGORIES = new Set(["cable", "electricity", "exam", "giftcard", "betting"]);
export const AIRTIME_CLOSED = "Airtime is coming soon. Nothing was sent.";
export const SMM_CLOSED = "SMM is coming soon. Nothing was sent.";
export const BILL_CLOSED = "Bill payment is no longer available. Nothing was sent.";

export function airtimeSalesOpen() {
  return false;
}

export function smmSalesOpen() {
  return false;
}

export function isRetiredBill(category: string) {
  return BILL_CATEGORIES.has(category);
}

export type HistoryFilter = "all" | "logs" | "vpn" | "numbers" | "other" | "data" | "rent" | "bought";

export type HistoryGroup = "logs" | "vpn" | "numbers" | "other";

export type HistoryOrder = {
  id: string;
  userId: string;
  category: string;
  title: string;
  amount: number;
  status: string;
  createdAt: string;
  phone?: string;
  code?: string;
  server?: string;
  network?: string;
  detail?: string;
  delivery?: string;
  providerStatus?: string;
  providerOrderId?: string;
  refillId?: string;
  refillAvailable?: boolean;
};

export function purchaseGroup(category: string): HistoryGroup {
  if (category === "logs") return "logs";
  if (category === "vpn") return "vpn";
  if (category === "numbers" || category === "rent" || category === "number" || category === "usa") return "numbers";
  return "other";
}

export function matchesHistoryFilter(category: string, filter: HistoryFilter) {
  if (filter === "all") return true;
  if (filter === "data") return category === "data";
  if (filter === "rent") return category === "rent";
  if (filter === "bought") return category === "numbers" || category === "number" || category === "usa";
  return purchaseGroup(category) === filter;
}

export function purchaseTypeLabel(category: string) {
  const group = purchaseGroup(category);
  if (group === "logs") return "Logs";
  if (group === "vpn") return "VPN";
  if (category === "rent") return "Rent";
  if (group === "numbers") return "Numbers";
  if (category === "smm") return "SMM";
  if (category === "data") return "Data";
  if (category === "airtime") return "Airtime";
  if (isRetiredBill(category)) return "Bills";
  return "Other products";
}

/** Facebook account deliveries stay unparsed until a mapping is confirmed. Followers packs are not included. */
export function isRawFacebookDelivery(order: { category?: string; title?: string; service?: string; detail?: string }) {
  if (order.category && order.category !== "logs" && order.category !== "vpn") return false;
  const text = `${order.title || ""}\n${order.service || ""}\n${order.detail || ""}`;
  if (!/\b(facebook|fb)\b/i.test(text)) return false;
  if (/\b(followers|likes|views|comments|shares|reactions|subscribers)\b/i.test(text) && !/\b(account format|password|2fa|uid|login|email)\b/i.test(text)) return false;
  return true;
}

/** Delivery that belongs to this order. A provider reference or a shared listing description is not delivery. */
export function verifiedDeliveryText(order: { category?: string; delivery?: string; code?: string; providerOrderId?: string }) {
  const category = order.category || "";
  const delivery = String(order.delivery || "").trim();
  const code = String(order.code || "").trim();
  const ref = String(order.providerOrderId || "").trim();
  if (category === "logs" || category === "vpn") {
    if (delivery) return delivery;
    if (code && code !== ref) return code;
    return "";
  }
  if (category === "number" || category === "numbers" || category === "rent" || category === "usa") return "";
  return delivery || code;
}

/** A later read may fill an empty delivery. It must not wipe a delivery already stored on the order. */
export function mergeStoredDelivery(orderDelivery: string, fulfilmentDelivery: string) {
  const own = String(orderDelivery || "").trim();
  if (own) return own;
  return String(fulfilmentDelivery || "").trim();
}

export function purchaseAccess(order: { userId?: string } | null | undefined, viewer: { id?: string; role?: string } | null | undefined) {
  if (!order || !viewer?.id) return false;
  return viewer.role === "admin" || order.userId === viewer.id;
}

export function orderQuantity(detail: string) {
  const text = String(detail || "").trim();
  if (!text) return 1;
  const first = text.startsWith("{") ? text.split("\n")[0] : text;
  try {
    const parsed = JSON.parse(first) as { quantity?: number };
    const qty = Math.round(Number(parsed?.quantity) || 0);
    return qty > 0 ? qty : 1;
  } catch {
    return 1;
  }
}

/** Format lines from the listing, plus quantity when more than one account was bought. Admin notes stay out. */
export function logsPurchaseDetail(description: string, quantity: number) {
  const format = deliveryFormatHint(description);
  const units = Math.round(Number(quantity) || 0);
  const qty = units > 1 ? JSON.stringify({ quantity: units }) : "";
  const hint = format.startsWith("{") ? "" : format;
  return [qty, hint].filter(Boolean).join("\n");
}

export function historyFilterFromHash(hash: string): HistoryFilter {
  const name = hash.replace(/^#/, "");
  if (name === "logs" || name === "vpn" || name === "numbers" || name === "other" || name === "data" || name === "rent" || name === "bought") return name;
  if (name === "usa") return "bought";
  return "all";
}

export function listPurchases<T extends HistoryOrder>(orders: T[], input: { userId: string; filter: HistoryFilter; q?: string }) {
  const q = (input.q || "").trim().toLowerCase();
  const seen = new Set<string>();
  return orders
    .filter((order) => order.userId === input.userId)
    .filter((order) => {
      if (!order.id || seen.has(order.id)) return false;
      seen.add(order.id);
      return true;
    })
    .filter((order) => matchesHistoryFilter(order.category, input.filter))
    .filter((order) => {
      if (!q) return true;
      return [order.title, order.category, purchaseTypeLabel(order.category), order.status, order.phone, order.code, order.delivery, order.server, order.network, order.detail, order.providerStatus]
        .join(" ")
        .toLowerCase()
        .includes(q);
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

export function pagePurchases<T>(rows: T[], pageSize: number, page: number) {
  const end = Math.max(1, pageSize) * Math.max(1, page);
  return { rows: rows.slice(0, end), more: rows.length > end };
}

/** Customer-facing status. Uses the stored order, not a guessed "completed". */
export function purchaseStatusLabel(order: {
  status: string;
  category: string;
  providerStatus?: string;
  code?: string;
  delivery?: string;
  providerOrderId?: string;
  expiresAt?: string;
}, _now = Date.now()) {
  const provider = order.providerStatus || "";
  const numberLike = order.category === "numbers" || order.category === "number" || order.category === "usa" || order.category === "rent";
  if (order.status === "refunded") {
    if (/timeout|expir/i.test(provider)) return "Expired";
    if (/cancel|banned/i.test(provider)) return "Cancelled";
    return "Refunded";
  }
  if (/^(expired|timeout)$/i.test(provider)) return "Expired";
  if (/^(cancelled|canceled|banned)$/i.test(provider)) return "Cancelled";
  if (/fail/i.test(provider) && order.status !== "completed" && order.status !== "received") return "Failed";
  if (order.status === "completed") {
    if ((order.category === "logs" || order.category === "vpn") && !verifiedDeliveryText(order)) return "Delivery needs support";
    return "Completed";
  }
  if (order.status === "received" || order.code) return numberLike ? "OTP received" : "Completed";
  if (numberLike) return "Waiting for SMS";
  if (order.status === "waiting") return "Processing";
  return order.status;
}
