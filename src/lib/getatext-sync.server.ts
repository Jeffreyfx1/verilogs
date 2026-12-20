import type { Provider } from "@/lib/catalog";
import { getSql } from "@/lib/db";
import { readGetaTextAreaStock, readGetaTextPrices, resolveGetaTextStock } from "@/lib/import-source";
import { customerPrice, profitsOf, type FixedProfits } from "@/lib/pricing";
import { updateGetaTextUsaQuote } from "@/lib/product-rows.server";
import { getatextRequestKey } from "@/lib/getatext-key";

type FetchLike = typeof fetch;

type CatalogueRow = { service: string; operator: string; cost: number; count: number; rate: number };

let catalogueAt = 0;
let catalogueKey = "";
let catalogueRows: CatalogueRow[] = [];
const areaStamp = new Map<string, number>();
const areaValue = new Map<string, number>();

function usaProviders(providers: Provider[]) {
  return providers.filter((item) => item.enabled !== false && (item.importType === "USA_IMPORT" || item.serverId === "usa" || /getatext\.com/i.test(item.baseUrl || "")));
}

async function providerKey(id: string) {
  const sql = await getSql();
  const rows = await sql<{ api_key: string }>`select api_key from provider_keys where provider_id = ${id}`;
  return getatextRequestKey(String(rows[0]?.api_key || ""));
}

function catalogueOf(payload: unknown): CatalogueRow[] {
  const read = readGetaTextPrices(payload);
  if (!read?.rows.length) return [];
  return read.rows
    .map((row) => ({
      service: String(row.service || "").trim().toLowerCase(),
      operator: String(row.operator || ""),
      cost: Number(row.cost) || 0,
      count: Number.isFinite(Number(row.count)) ? Math.trunc(Number(row.count)) : -1,
      rate: Number(row.rate) > 0 ? Number(row.rate) : 0,
    }))
    .filter((row) => row.service);
}

export async function loadGetaTextCatalogue(apiKey: string, fetcher: FetchLike = fetch) {
  if (catalogueRows.length && catalogueKey === apiKey && Date.now() - catalogueAt < 120_000) return catalogueRows;
  const res = await fetcher("https://getatext.com/api/v1/prices-info", {
    headers: { Auth: apiKey, Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`GetaText prices-info returned ${res.status}`);
  const rows = catalogueOf(await res.json());
  if (!rows.length) throw new Error("GetaText prices-info had no USA services");
  catalogueRows = rows;
  catalogueKey = apiKey;
  catalogueAt = Date.now();
  return rows;
}

async function areaCount(apiKey: string, service: string, fetcher: FetchLike) {
  const seen = areaStamp.get(service) || 0;
  if (seen && Date.now() - seen < 60_000 && areaValue.has(service)) return areaValue.get(service) ?? null;
  const res = await fetcher("https://getatext.com/api/v1/prices-info-stock", {
    method: "POST",
    headers: { Auth: apiKey, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ service }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 503 || !res.ok) return null;
  const read = readGetaTextAreaStock(await res.json().catch(() => null));
  if (!read) return null;
  areaStamp.set(service, Date.now());
  areaValue.set(service, read.count);
  return read.count;
}

export async function refreshGetaTextUsa(input: {
  providers: Provider[];
  profits?: Partial<FixedProfits> | null;
  usdNgn?: number;
  service?: string;
  fetcher?: FetchLike;
}) {
  const wanted = String(input.service || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  const fetcher = input.fetcher || fetch;
  let updated = 0;
  for (const provider of usaProviders(input.providers)) {
    const key = await providerKey(provider.id);
    if (!key) continue;
    let rows: CatalogueRow[] = [];
    try {
      rows = await loadGetaTextCatalogue(key, fetcher);
    } catch {
      continue;
    }
    const chosen = wanted ? rows.filter((row) => row.service.replace(/[^a-z0-9]/g, "") === wanted) : rows;
    const missing = chosen.filter((row) => !(row.count > 0));
    const prioritized = [...missing.filter((row) => row.service === "whatsapp"), ...missing.filter((row) => row.service !== "whatsapp")].slice(0, wanted ? 4 : 20);
    const area = new Map<string, number | null>();
    for (const row of prioritized) {
      try {
        area.set(row.service, await areaCount(key, row.service, fetcher));
      } catch {
        area.set(row.service, null);
      }
    }
    for (const row of chosen) {
      const checked = area.has(row.service);
      const counted = checked ? (area.get(row.service) ?? null) : null;
      const stock = resolveGetaTextStock(row.count, counted);
      const confirmed = row.count > 0 || counted != null;
      const price = customerPrice({
        cost: row.cost,
        currency: provider.currency === "NGN" ? "NGN" : "USD",
        usdRate: provider.usdRate || input.usdNgn || 0,
        category: "usa",
        profits: profitsOf(input.profits),
      }).price;
      updated += await updateGetaTextUsaQuote({
        providerId: provider.id,
        service: row.service,
        operator: row.operator,
        cost: row.cost,
        stock,
        price,
        rate: row.rate,
        confirmed,
      });
    }
  }
  return updated;
}
