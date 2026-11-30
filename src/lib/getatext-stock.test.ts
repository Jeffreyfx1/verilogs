import assert from "node:assert/strict";
import test from "node:test";
import type { Product, Provider } from "./catalog.ts";
import { getSql } from "./db.ts";
import { extractCatalog, shapeImport } from "./categorize.ts";
import { getatextPurchaseBody, placeOnProvider } from "./fulfill.server.ts";
import { refreshGetaTextUsa } from "./getatext-sync.server.ts";
import { readGetaTextAreaStock, readGetaTextPrices, resolveGetaTextStock, stockCaption } from "./import-source.ts";
import { queryOperators, updateGetaTextUsaQuote, upsertProductRows } from "./product-rows.server.ts";

test("missing GetaText stock is unknown, and a real success rate is kept only when sent", () => {
  const missing = readGetaTextPrices([{ service_name: "Whatsapp", api_name: "whatsapp", price: "1.00", ttl: 5 }]);
  assert.equal(missing?.rows[0]?.count, -1);
  assert.equal("rate" in (missing?.rows[0] || {}), false);
  const shaped = shapeImport(extractCatalog(missing?.rows).items, "usa", []);
  assert.equal(shaped[0]?.stock, -1);
  assert.equal(shaped[0]?.service, "whatsapp");
  assert.equal(shaped[0]?.importType, "USA_IMPORT");
  const rated = readGetaTextPrices([{ service_name: "Whatsapp", api_name: "whatsapp", price: "1.00", stock: 4, ttl: 5, success_rate: 18.5 }]);
  assert.equal(rated?.rows[0]?.count, 4);
  assert.equal(rated?.rows[0]?.rate, 18.5);
  assert.equal(stockCaption(-1), "Stock not reported");
  assert.equal(stockCaption(0), "0 numbers");
  assert.equal(stockCaption(7), "7 numbers");
});

test("GetaText area-code stock overrides a catalogue zero and does not invent a rate", () => {
  const area = readGetaTextAreaStock({ status: "success", errors: null, service: "whatsapp", stock: { "555": 9, "852": 3 } });
  assert.equal(area?.service, "whatsapp");
  assert.equal(area?.count, 12);
  assert.equal(readGetaTextAreaStock({ status: "error", errors: "Stock is being calculated, please try again in a few minutes" }), null);
  assert.equal(resolveGetaTextStock(0, 12), 12);
  assert.equal(resolveGetaTextStock(66, null), 66);
  assert.equal(resolveGetaTextStock(0, 0), 0);
  assert.equal(resolveGetaTextStock(-1, null), -1);
  assert.deepEqual(getatextPurchaseBody({ service: "WhatsApp", operator: "" }), { service: "whatsapp" });
  assert.deepEqual(getatextPurchaseBody({ service: "whatsapp", operator: "at&t" }), { service: "whatsapp", carrier: "at&t" });
});

test("a USA stock update does not change Server 1 and keeps an unconfirmed zero from wiping stock", async () => {
  const providerId = "prov-geta-stock";
  const base = {
    providerId,
    country: "United States",
    network: "",
    price: 3385,
    cost: 0.55,
    operator: "",
    rate: 0,
    rates: "",
    enabled: true,
    validity: "",
    variable: false,
    description: "",
  } satisfies Partial<Product>;
  await upsertProductRows([
    { ...base, id: "prd-usa-wa", externalId: "whatsapp", category: "usa", name: "Whatsapp", service: "whatsapp", stock: 0, importType: "USA_IMPORT", serverId: "usa" },
    { ...base, id: "prd-s1-wa", externalId: "usa|whatsapp|virtual8", category: "number", name: "WhatsApp", service: "WhatsApp", stock: 9, operator: "virtual8", importType: "NUMBER_IMPORT", serverId: "1" },
  ], "job-geta-stock");
  const kept = await updateGetaTextUsaQuote({ providerId, service: "whatsapp", operator: "", cost: 1, stock: 0, price: 3100, rate: 0, confirmed: false });
  assert.equal(kept, 1);
  const sql = await getSql();
  const before = await sql.query<{ id: string; stock: number; price: number; import_type: string }>("select id, stock, price, import_type from shop_products where id in ('prd-usa-wa', 'prd-s1-wa') order by id");
  assert.equal(Number(before.find((row) => row.id === "prd-usa-wa")?.stock), 0);
  assert.equal(Number(before.find((row) => row.id === "prd-s1-wa")?.stock), 9);
  assert.equal(before.find((row) => row.id === "prd-s1-wa")?.import_type, "NUMBER_IMPORT");
  await sql.query("update shop_products set stock = 15 where id = 'prd-usa-wa'");
  await updateGetaTextUsaQuote({ providerId, service: "whatsapp", operator: "", cost: 1, stock: 0, price: 3100, rate: 0, confirmed: false });
  const held = await sql.query<{ stock: number }>("select stock from shop_products where id = 'prd-usa-wa'");
  assert.equal(Number(held[0]?.stock), 15);
  await updateGetaTextUsaQuote({ providerId, service: "whatsapp", operator: "", cost: 1, stock: 7, price: 3100, rate: 0, confirmed: true });
  const ops = await queryOperators({ providerId, category: "usa", service: "whatsapp", country: "usa", admin: true });
  assert.equal(ops[0]?.stock, 7);
  assert.equal(ops[0]?.price, 3100);
  assert.equal(ops[0]?.importType, "USA_IMPORT");
});

test("mocked GetaText prices-info zero is replaced by prices-info-stock", async () => {
  const providerId = "prov-geta-live-mock";
  const provider = {
    id: providerId,
    name: "GetaText",
    baseUrl: "https://getatext.com/api/v1/prices-info",
    hasKey: true,
    servesNumbers: false,
    enabled: true,
    currency: "USD",
    usdRate: 1600,
    markup: 1,
    operatorMarkups: {},
    operatorPrices: {},
    importType: "USA_IMPORT",
    serverId: "usa",
    createdAt: "2026-01-01T00:00:00.000Z",
    lastSync: null,
  } satisfies Provider;
  await upsertProductRows([
    {
      id: "prd-mock-wa",
      providerId,
      externalId: "whatsapp",
      category: "usa",
      name: "Whatsapp",
      service: "whatsapp",
      country: "United States",
      network: "",
      price: 3385,
      cost: 0.55,
      stock: 0,
      operator: "",
      rate: 0,
      rates: "",
      enabled: true,
      validity: "",
      variable: false,
      description: "",
      importType: "USA_IMPORT",
      serverId: "usa",
    },
    {
      id: "prd-mock-s1",
      providerId,
      externalId: "usa|whatsapp|virtual8",
      category: "number",
      name: "WhatsApp",
      service: "WhatsApp",
      country: "United States",
      network: "",
      price: 2700,
      cost: 0.85,
      stock: 24,
      operator: "virtual8",
      rate: 8,
      rates: "",
      enabled: true,
      validity: "",
      variable: false,
      description: "",
      importType: "NUMBER_IMPORT",
      serverId: "1",
    },
  ], "job-geta-mock");
  const sql = await getSql();
  await sql.query("insert into provider_keys (provider_id, api_key) values ($1, $2) on conflict (provider_id) do update set api_key = excluded.api_key", [providerId, "test-getatext-key"]);
  const calls: string[] = [];
  const fetcher = (async (url: string | URL) => {
    const target = String(url);
    if (target.includes("prices-info-stock")) {
      calls.push("stock");
      return new Response(JSON.stringify({ status: "success", errors: null, service: "whatsapp", stock: { "555": 4, "212": 3 } }), { status: 200 });
    }
    calls.push("prices");
    return new Response(JSON.stringify([
      { service_name: "Whatsapp", api_name: "whatsapp", multiple_sms: "true", price: "1.00", ttl: 5, stock: 0, cashback: false },
      { service_name: "Telegram", api_name: "telegram", price: "0.97", ttl: 20, stock: 40, cashback: false },
    ]), { status: 200 });
  }) as typeof fetch;
  const updated = await refreshGetaTextUsa({ providers: [provider], profits: { general: 1500 }, usdNgn: 1600, service: "whatsapp", fetcher });
  assert.equal(updated, 1);
  assert.deepEqual(calls, ["prices", "stock"]);
  const rows = await sql.query<{ id: string; stock: number; cost: number; price: number; rate: number }>("select id, stock, cost, price, rate from shop_products where id in ('prd-mock-wa', 'prd-mock-s1') order by id");
  const whatsapp = rows.find((row) => row.id === "prd-mock-wa");
  const server1 = rows.find((row) => row.id === "prd-mock-s1");
  assert.equal(Number(whatsapp?.stock), 7);
  assert.equal(Number(whatsapp?.cost), 1);
  assert.equal(Number(whatsapp?.price), 3100);
  assert.equal(Number(whatsapp?.rate), 0);
  assert.equal(Number(server1?.stock), 24);
  assert.equal(Number(server1?.price), 2700);
  assert.equal(Number(server1?.rate), 8);
});

test("GetaText buy posts the whatsapp service id", async () => {
  const product = {
    id: "prd",
    providerId: "geta",
    externalId: "whatsapp",
    category: "usa",
    name: "Whatsapp",
    service: "whatsapp",
    country: "United States",
    network: "",
    price: 3385,
    cost: 1,
    stock: 7,
    operator: "",
    rate: 0,
    rates: "",
    enabled: true,
    validity: "",
    variable: false,
    description: "",
  } satisfies Product;
  const provider = {
    id: "geta",
    name: "GetaText",
    baseUrl: "https://getatext.com/api/v1/prices-info",
    hasKey: true,
    servesNumbers: false,
    enabled: true,
    currency: "USD",
    usdRate: 1600,
    markup: 1,
    operatorMarkups: {},
    operatorPrices: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    lastSync: null,
  } satisfies Provider;
  let body = "";
  let url = "";
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    url = String(input);
    body = String(init?.body || "");
    return new Response(JSON.stringify({ status: "success", id: 44, number: "12125550199", end_time: "2026-12-01 18:00:00" }), { status: 200 });
  }) as typeof fetch;
  try {
    const placed = await placeOnProvider({ product, provider, apiKey: "test-key", phone: "", amount: 1 });
    assert.equal(placed.ok, true);
    assert.equal(url, "https://getatext.com/api/v1/rent-a-number");
    assert.deepEqual(JSON.parse(body), { service: "whatsapp" });
    const carrier = await placeOnProvider({ product: { ...product, operator: "tmobile" }, provider, apiKey: "test-key", phone: "", amount: 1 });
    assert.equal(carrier.ok, true);
    assert.deepEqual(JSON.parse(body), { service: "whatsapp", carrier: "tmobile" });
  } finally {
    globalThis.fetch = original;
  }
});
