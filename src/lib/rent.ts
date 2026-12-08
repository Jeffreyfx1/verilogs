/** FiveSim guest catalogue for Rent numbers. It does not invent a country, service, or price. */

export type RentCountry = { slug: string; name: string; iso: string; prefix: string };
export type RentOffer = { country: string; service: string; operator: string; kind: "activation" | "hosting"; priceUsd: number; stock: number; rate?: number | null };

export type RentPricing = { usdNgn: number; marginPerUsd: number; marginEnabled: boolean; profit?: number | null };

export const DEFAULT_RENT_PROFIT = 1500;

/** One fixed profit. A missing profit uses the Rent Number default. Zero is an explicit setting. */
export function rentProfitAmount(pricing: { profit?: number | null }) {
  if (pricing.profit == null || pricing.profit === ("" as unknown)) return DEFAULT_RENT_PROFIT;
  const profit = Number(pricing.profit);
  if (!Number.isFinite(profit) || profit < 0) return DEFAULT_RENT_PROFIT;
  return Math.round(profit);
}

/** Naira charge = converted provider USD cost + one Rent Number profit. The old per-USD margin is not added. */
export function rentCharge(priceUsd: number, pricing: RentPricing): number | null {
  const cost = rentCostNgn(priceUsd, pricing);
  if (cost == null) return null;
  return cost + rentProfitAmount(pricing);
}

export function rentCostNgn(priceUsd: number, pricing: Pick<RentPricing, "usdNgn">): number | null {
  const usd = Number(priceUsd);
  const rate = Number(pricing.usdNgn);
  if (!(usd > 0) || !(rate > 0)) return null;
  return Math.round(usd * rate);
}

export function effectiveRentRate(pricing: RentPricing): number | null {
  const rate = Number(pricing.usdNgn);
  if (!(rate > 0)) return null;
  return rate;
}

export function rentServiceLabel(service: string, label?: string) {
  const custom = String(label || "").trim();
  if (custom) return custom.slice(0, 80);
  return String(service || "").replace(/[_-]+/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

/** Operators of one service share a group. A saved label merges only services an admin gave that same name. */
export function rentGroupKey(service: string, label?: string) {
  const custom = String(label || "").trim().toLowerCase();
  if (custom) return `label:${custom.slice(0, 80)}`;
  return `service:${rentSlug(service) || String(service || "").trim().toLowerCase()}`;
}

export type RentVariant = RentOffer & { id: string; label?: string };

/** Highest reported success rate wins. With no rate above zero, the largest stock wins, then the lower USD price. */
export function pickRentVariant(rows: RentVariant[]): RentVariant | null {
  const eligible = rows.filter((row) => row.stock > 0 && row.priceUsd > 0);
  if (!eligible.length) return null;
  const specific = eligible.filter((row) => row.operator !== "any");
  const pool = specific.length ? specific : eligible;
  const rated = pool.filter((row) => (row.rate || 0) > 0);
  const ranked = (rated.length ? rated : pool).slice().sort((a, b) => {
    if (rated.length && (b.rate || 0) !== (a.rate || 0)) return (b.rate || 0) - (a.rate || 0);
    if (!rated.length && b.stock !== a.stock) return b.stock - a.stock;
    if (a.priceUsd !== b.priceUsd) return a.priceUsd - b.priceUsd;
    return b.stock - a.stock;
  });
  return ranked[0] || null;
}

export function groupRentOffers(rows: RentVariant[]) {
  const groups = new Map<string, RentVariant[]>();
  for (const row of rows) {
    const key = rentGroupKey(row.service, row.label);
    const list = groups.get(key) || [];
    list.push(row);
    groups.set(key, list);
  }
  const out: { key: string; label: string; chosen: RentVariant; variants: number; options: RentVariant[] }[] = [];
  for (const [key, list] of groups) {
    const chosen = pickRentVariant(list);
    if (!chosen) continue;
    const named = list.find((row) => String(row.label || "").trim());
    out.push({
      key,
      label: rentServiceLabel(chosen.service, named?.label),
      chosen,
      variants: list.length,
      options: list.filter((row) => row.stock > 0 && row.priceUsd > 0),
    });
  }
  out.sort((a, b) => a.label.localeCompare(b.label));
  return out;
}

export function rentSearchHit(name: string, query: string) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  return String(name || "").toLowerCase().includes(q);
}

export function flagEmoji(iso: string) {
  const code = String(iso || "").trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(code)) return "";
  return String.fromCodePoint(...code.split("").map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 97));
}

export function parseFiveSimOperatorPrices(body: unknown, country: string): RentOffer[] {
  const place = rentSlug(country);
  if (!place || !body || typeof body !== "object" || Array.isArray(body)) return [];
  const root = body as Record<string, unknown>;
  const nested = root[place];
  const bucket = nested && typeof nested === "object" && !Array.isArray(nested) ? nested as Record<string, unknown> : root;
  const out: RentOffer[] = [];
  for (const [service, ops] of Object.entries(bucket)) {
    const name = rentSlug(service);
    if (!name || !ops || typeof ops !== "object" || Array.isArray(ops)) continue;
    const rec = ops as Record<string, unknown>;
    if ("Price" in rec || "Category" in rec || "cost" in rec) continue;
    for (const [operator, info] of Object.entries(rec)) {
      const who = rentSlug(operator);
      const row = info && typeof info === "object" ? info as Record<string, unknown> : null;
      if (!who || !row || !("cost" in row)) continue;
      const price = Number(row.cost);
      const stock = Math.max(0, Math.round(Number(row.count) || 0));
      const rate = Number(row.rate);
      if (!(price > 0)) continue;
      out.push({ country: place, service: name, operator: who, kind: "activation", priceUsd: price, stock, rate: rate > 0 ? rate : null });
    }
  }
  return out;
}

const SLUG = /^[a-z0-9][a-z0-9._-]{0,60}$/;

export function rentSlug(value: string) {
  const slug = String(value || "").trim().toLowerCase();
  return SLUG.test(slug) ? slug : "";
}

export function parseFiveSimCountries(body: unknown): RentCountry[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) return [];
  const out: RentCountry[] = [];
  for (const [slug, info] of Object.entries(body as Record<string, unknown>)) {
    const safe = rentSlug(slug);
    const row = info && typeof info === "object" ? info as Record<string, unknown> : null;
    if (!safe || !row) continue;
    const name = String(row.text_en || "").trim();
    if (!name) continue;
    const iso = row.iso && typeof row.iso === "object" ? Object.keys(row.iso as object)[0] || "" : "";
    const prefix = row.prefix && typeof row.prefix === "object" ? Object.keys(row.prefix as object)[0] || "" : "";
    out.push({ slug: safe, name, iso: iso.slice(0, 8), prefix: prefix.slice(0, 8) });
  }
  return out;
}

export function parseFiveSimProducts(body: unknown, country: string, operator = "any"): RentOffer[] {
  const place = rentSlug(country);
  const who = rentSlug(operator);
  if (!place || !who || !body || typeof body !== "object" || Array.isArray(body)) return [];
  const out: RentOffer[] = [];
  for (const [service, info] of Object.entries(body as Record<string, unknown>)) {
    const name = rentSlug(service);
    const row = info && typeof info === "object" ? info as Record<string, unknown> : null;
    if (!name || !row) continue;
    const kind = String(row.Category || row.category || "").toLowerCase();
    if (kind !== "activation" && kind !== "hosting") continue;
    const price = Number(row.Price ?? row.price);
    const stock = Math.round(Number(row.Qty ?? row.count ?? row.quantity) || 0);
    if (!(price > 0) || stock <= 0) continue;
    out.push({ country: place, service: name, operator: who, kind, priceUsd: price, stock });
  }
  return out;
}

export function fiveSimBuyUrl(offer: Pick<RentOffer, "kind" | "country" | "operator" | "service">) {
  const mode = offer.kind === "hosting" ? "hosting" : "activation";
  return `https://5sim.net/v1/user/buy/${mode}/${offer.country}/${offer.operator}/${offer.service}`;
}

const RENT_UNCONFIRMED = "The number service did not confirm the rental. The wallet was not charged. It is held for reconciliation and will not be purchased again.";
const RENT_REFUSED = "The number service refused the order. The wallet was not charged.";

export type RentBuyResult =
  | { outcome: "success"; phone: string; id: string; status: string; expires: string }
  | { outcome: "refused"; error: string }
  | { outcome: "uncertain"; error: string };

function htmlBody(text: string) {
  return /<!doctype|<html|cloudflare|cf-ray|cf-browser/i.test(text);
}

function safeRentRefusal(message: string) {
  const raw = message.trim();
  if (!raw || htmlBody(raw) || /5sim|https?:\/\/|bearer|api[_-]?key|cloudflare/i.test(raw)) return RENT_REFUSED;
  if (/no free phones|no numbers|not enough/i.test(raw)) return "No numbers are free for that option right now. Try another. Nothing was charged.";
  if (/\bbalance\b|\bfunds\b|not enough money/i.test(raw)) return "The number service wallet is empty. Nothing was charged.";
  if (/bad country|bad operator|bad product|not found/i.test(raw)) return "That country or service is not available. Nothing was charged.";
  return RENT_REFUSED;
}

/** A buy response is success only when the provider returned a phone and a numeric order id. HTML is never success. */
export function classifyRentProviderBody(status: number, ok: boolean, text: string): RentBuyResult {
  const body = String(text || "");
  if (htmlBody(body)) return { outcome: "uncertain", error: RENT_UNCONFIRMED };
  let json: Record<string, unknown> | null = null;
  if (body.trim()) {
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) json = parsed as Record<string, unknown>;
    } catch {
      json = null;
    }
  }
  if (!json) return { outcome: "uncertain", error: RENT_UNCONFIRMED };
  const phone = typeof json.phone === "string" ? json.phone.trim() : "";
  const id = json.id == null || json.id === "" ? "" : String(json.id).trim();
  if (ok && status > 0 && status < 500 && phone && /^\d+$/.test(id)) {
    return {
      outcome: "success",
      phone,
      id,
      status: typeof json.status === "string" && json.status.trim() ? json.status : "PENDING",
      expires: typeof json.expires === "string" ? json.expires : "",
    };
  }
  const message = String(json.message || json.error || "");
  if (status >= 400 && status < 500) return { outcome: "refused", error: safeRentRefusal(message) };
  return { outcome: "uncertain", error: RENT_UNCONFIRMED };
}

export function rentPurchaseDecision(result: RentBuyResult) {
  if (result.outcome === "success") return { chargeWallet: true, createOrder: true, key: "completed" as const };
  if (result.outcome === "uncertain") return { chargeWallet: false, createOrder: false, key: "needs_review" as const };
  return { chargeWallet: false, createOrder: false, key: "failed" as const };
}

/** One request. A timeout, HTML page, or 5xx is not sent again. */
export async function requestRentBuy(url: string, apiKey: string, fetchImpl: typeof fetch = fetch): Promise<RentBuyResult> {
  const res = await fetchImpl(url, {
    headers: { Authorization: "Bearer " + apiKey, Accept: "application/json", "User-Agent": "Verilogs/1.0" },
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  return classifyRentProviderBody(res.status, res.ok, text);
}

export function retainRentAttempt(error: string) {
  return /already processing|reconciliation|reconciled/i.test(error);
}
