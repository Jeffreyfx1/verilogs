import { phaseFromStored } from "./number-live.ts";
import { flagEmoji } from "./rent.ts";

export type NumberScope = "Server 1" | "Server 2" | "Server 3" | "USA" | "Rent number";
export type NumberView = "active" | "history";
export type NumberMode = "active" | "window";
export type HistoryFilter = "all" | "completed" | "cancelled" | "expired" | "refunded";

export type NumberOrderRow = {
  id: string;
  userId: string;
  category?: string;
  title?: string;
  server?: string;
  network?: string;
  amount?: number;
  phone?: string;
  code?: string;
  status?: string;
  createdAt?: string;
  providerOrderId?: string;
  providerStatus?: string;
  expiresAt?: string;
  country?: string;
  service?: string;
  messages?: { code?: string; text?: string }[];
};

const NUMBER_CATEGORIES = new Set(["number", "numbers", "rent", "usa"]);

const FLAGS: Record<string, string> = {
  "united states": "🇺🇸", usa: "🇺🇸", "united kingdom": "🇬🇧", england: "🇬🇧", uk: "🇬🇧",
  canada: "🇨🇦", nigeria: "🇳🇬", france: "🇫🇷", germany: "🇩🇪", india: "🇮🇳",
  brazil: "🇧🇷", mexico: "🇲🇽", spain: "🇪🇸", italy: "🇮🇹", netherlands: "🇳🇱",
  poland: "🇵🇱", russia: "🇷🇺", china: "🇨🇳", japan: "🇯🇵", "south africa": "🇿🇦",
  ghana: "🇬🇭", kenya: "🇰🇪", australia: "🇦🇺", indonesia: "🇮🇩", turkey: "🇹🇷",
  ukraine: "🇺🇦", philippines: "🇵🇭", pakistan: "🇵🇰", egypt: "🇪🇬", morocco: "🇲🇦",
};

export const NUMBER_TIPS = [
  "Having trouble receiving an SMS? Check the order status and request an SMS refresh.",
  "Check the service’s availability and success statistics before purchasing.",
  "Some services may require your connection location to be compatible with the country of the selected number. Follow the service’s official requirements.",
  "Open your active order to view its status, timer and available actions.",
] as const;

export function scopeFromServerLabel(label: string): NumberScope | null {
  if (label === "Server 1" || label === "Server 2" || label === "Server 3" || label === "USA" || label === "Rent number") return label;
  return null;
}

export function orderInScope(order: NumberOrderRow, scope: NumberScope): boolean {
  const category = String(order.category || "");
  if (!NUMBER_CATEGORIES.has(category)) return false;
  if (scope === "Rent number") return order.server === "Rent number";
  if (order.server === "Rent number" || category === "rent") return false;
  if (scope === "USA") return order.server === "USA" || category === "usa";
  if (order.server === "USA" || category === "usa") return false;
  return order.server === scope;
}

export function isActiveNumber(order: NumberOrderRow): boolean {
  const phase = phaseFromStored(order);
  return phase === "waiting" || phase === "received";
}

/** Open orders inside a real timer, plus open orders that were never given one. A past timer stays out of this view and is not a refund. */
export function inOrderWindow(order: NumberOrderRow, now: number): boolean {
  if (!isActiveNumber(order)) return false;
  if (!order.expiresAt) return true;
  const end = Date.parse(order.expiresAt);
  if (!Number.isFinite(end)) return true;
  return end > now;
}

export function matchesNumberQuery(order: NumberOrderRow, q: string): boolean {
  const query = String(q || "").trim().toLowerCase();
  if (!query) return true;
  const fields = [order.id, order.service, order.title, order.phone].map((value) => String(value || "").toLowerCase());
  if (fields.some((value) => value.includes(query))) return true;
  const digits = query.replace(/\D/g, "");
  if (digits.length >= 3) {
    const phoneDigits = String(order.phone || "").replace(/\D/g, "");
    if (phoneDigits.includes(digits)) return true;
  }
  return false;
}

export function historyPhase(order: NumberOrderRow): HistoryFilter | "other" {
  if (order.status === "refunded") return "refunded";
  const phase = phaseFromStored(order);
  if (phase === "completed") return "completed";
  if (phase === "cancelled") return "cancelled";
  if (phase === "expired") return "expired";
  return "other";
}

export function listNumberOrders(input: {
  orders: NumberOrderRow[];
  userId: string;
  scope: NumberScope;
  q?: string;
  view: NumberView;
  mode?: NumberMode;
  history?: HistoryFilter;
  now?: number;
}): NumberOrderRow[] {
  const now = input.now ?? Date.now();
  const mode = input.mode || "active";
  const history = input.history || "all";
  const seen = new Set<string>();
  const rows: NumberOrderRow[] = [];
  for (const order of input.orders) {
    if (!order?.id || order.userId !== input.userId) continue;
    if (!orderInScope(order, input.scope)) continue;
    if (!matchesNumberQuery(order, input.q || "")) continue;
    if (seen.has(order.id)) continue;
    if (input.view === "active") {
      if (mode === "window" ? !inOrderWindow(order, now) : !isActiveNumber(order)) continue;
    } else {
      const phase = historyPhase(order);
      if (phase === "other") continue;
      if (history !== "all" && phase !== history) continue;
    }
    seen.add(order.id);
    rows.push(order);
  }
  rows.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return rows;
}

/** Same rule as purchaseView.cancellable: waiting number, provider reference, Server 1 / USA / Rent only. */
export function numberCancelAvailable(order: NumberOrderRow): boolean {
  if (!NUMBER_CATEGORIES.has(String(order.category || ""))) return false;
  if (phaseFromStored(order) !== "waiting") return false;
  if (!String(order.providerOrderId || "").trim()) return false;
  return order.server === "Server 1" || order.server === "USA" || order.server === "Rent number";
}

/** Rent Finish stays on the rent page, and only while the stored rental is still waiting. */
export function rentFinishAvailable(order: NumberOrderRow): boolean {
  if (order.server !== "Rent number" || order.status !== "waiting") return false;
  const phase = phaseFromStored(order);
  return phase === "waiting" || phase === "received";
}

export function storedSmsCount(order: { code?: string; messages?: { code?: string; text?: string }[] }): number {
  const keys = new Set<string>();
  for (const message of order.messages || []) {
    const code = String(message?.code || "").trim();
    const text = String(message?.text || "").trim();
    if (code) keys.add(`c:${code}`);
    else if (text) keys.add(`t:${text}`);
  }
  const code = String(order.code || "").trim();
  if (code) keys.add(`c:${code}`);
  return keys.size;
}

export function numberStatusLabel(order: NumberOrderRow): string {
  if (order.status === "refunded") return "Refunded";
  const phase = phaseFromStored(order);
  if (phase === "received") return "SMS received";
  if (phase === "completed") return "Completed";
  if (phase === "cancelled") return "Cancelled";
  if (phase === "expired") return "Expired";
  return "Waiting";
}

export function countryFlag(country: string): string {
  const name = String(country || "").trim();
  if (!name) return "🌐";
  return flagEmoji(name) || FLAGS[name.toLowerCase()] || "🌐";
}
