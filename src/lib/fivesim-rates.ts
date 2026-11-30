import { readFiveSimCatalogue } from "@/lib/categorize";

export type FiveSimOffer = {
  externalId: string;
  service: string;
  country: string;
  operator: string;
  cost: number;
  count: number;
  rate: number | null;
};

/** `rate` is FiveSim's delivery percentage. It is omitted under 20% or when there are too few orders. */
export function readFiveSimOffers(payload: unknown): FiveSimOffer[] {
  const audit = readFiveSimCatalogue(payload);
  if (!audit?.understood) return [];
  return audit.rows.map((row) => {
    const rate = Number(row.rate);
    return {
      externalId: String(row.id || ""),
      service: String(row.service || ""),
      country: String(row.country || ""),
      operator: String(row.operator || ""),
      cost: Number(row.cost) || 0,
      count: Number(row.count) || 0,
      rate: Number.isFinite(rate) && rate > 0 ? rate : null,
    };
  }).filter((row) => row.externalId && row.cost > 0 && row.count > 0);
}

export function sortBySuccessRate<T extends { rate: number; price: number }>(rows: T[], ascending: boolean) {
  return rows.slice().sort((a, b) => {
    const ar = a.rate > 0 ? a.rate : Number.POSITIVE_INFINITY;
    const br = b.rate > 0 ? b.rate : Number.POSITIVE_INFINITY;
    if (ascending) return ar - br || a.price - b.price || 0;
    const left = a.rate > 0 ? a.rate : -1;
    const right = b.rate > 0 ? b.rate : -1;
    return right - left || a.price - b.price;
  });
}

/** Highest genuine rate first. A missing rate stays last and is never treated as zero percent. */
export function rankOperators<T extends { rate: number; price: number }>(rows: T[]) {
  const sorted = sortBySuccessRate(rows, false);
  const best = sorted.find((row) => row.rate > 0) || null;
  return { rows: sorted, best };
}

/** Display text only. A missing or non-positive rate stays blank so the UI does not invent one. */
export function formatSuccessRate(rate: number) {
  if (!Number.isFinite(rate) || rate <= 0) return "";
  const cents = Math.round(rate * 100) / 100;
  if (Math.abs(cents - rate) < 1e-6) return cents.toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
  return String(rate);
}

export function successRateFollowsPrice(rows: { rate: number | null; cost: number }[]) {
  const ranked = rows.filter((row) => row.rate != null && row.rate > 0).slice().sort((a, b) => (a.rate || 0) - (b.rate || 0));
  for (let index = 1; index < ranked.length; index += 1) {
    if (ranked[index].cost + 1e-9 < ranked[index - 1].cost) return false;
  }
  return true;
}
