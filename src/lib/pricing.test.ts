import assert from "node:assert/strict";
import test from "node:test";
import { defaultSettings, freshData, normalizeData, quoteProduct, type Product, type Provider } from "./catalog.ts";
import { customerPrice, profitFor, profitsFromSettings, profitsOf, sellQuote, summarizeProfit } from "./pricing.ts";
import { saveSettings } from "./shop-logic.ts";

test("logs and vpn profit is 2000 once, including when quantity raises the provider cost", () => {
  for (const category of ["logs", "vpn"]) {
    const quote = sellQuote({ category, unitCost: 10, currency: "USD", usdRate: 500, quantity: 3 });
    assert.equal(quote.ok && quote.costNgn, 15000);
    assert.equal(quote.ok && quote.profit, 2000);
    assert.equal(quote.ok && quote.charge, 17000);
  }
});

test("regular number services take 1500 once and do not follow the logs or general profit", () => {
  const profits = profitsOf({ general: 900, airtime: 300, data: 400, number: 1500, logs: 2000, rent: 1500 });
  for (const category of ["number", "numbers", "usa"]) {
    const quote = sellQuote({ category, unitCost: 0.5, currency: "USD", usdRate: 1600, quantity: 1, profits });
    assert.equal(quote.ok && quote.costNgn, 800);
    assert.equal(quote.ok && quote.profit, 1500);
    assert.equal(quote.ok && quote.charge, 2300);
  }
  const many = sellQuote({ category: "number", unitCost: 0.5, currency: "USD", usdRate: 1600, quantity: 4, profits });
  assert.equal(many.ok && many.costNgn, 3200);
  assert.equal(many.ok && many.profit, 1500);
  assert.equal(many.ok && many.charge, 4700);
  assert.equal(profitFor("smm", profits), 900);
  assert.equal(profitFor("logs", profits), 2000);
});

test("quantity adds provider cost repeatedly and profit once", () => {
  const quote = sellQuote({ category: "smm", unitCost: 2, currency: "NGN", usdRate: 1, quantity: 1000 });
  assert.equal(quote.ok && quote.costNgn, 2000);
  assert.equal(quote.ok && quote.charge, 3500);
});

test("airtime and data profits stay independent", () => {
  const profits = profitsOf({ general: 1500, airtime: 300, data: 400, logs: 2000, number: 1500 });
  assert.equal(profitFor("airtime", profits), 300);
  assert.equal(profitFor("data", profits), 400);
  assert.equal(profitFor("logs", profits), 2000);
  assert.equal(profitFor("vpn", profits), 2000);
  assert.equal(profitFor("number", profits), 1500);
  const airtime = sellQuote({ category: "airtime", unitCost: 0, currency: "NGN", usdRate: 1, variable: true, face: 1000, profits });
  const data = sellQuote({ category: "data", unitCost: 800, currency: "NGN", usdRate: 1, profits });
  assert.equal(airtime.ok && airtime.charge, 1300);
  assert.equal(airtime.ok && airtime.profit, 300);
  assert.equal(data.ok && data.charge, 1200);
  assert.equal(data.ok && data.profit, 400);
  const moved = profitsOf({ ...profits, logs: 9000, number: 7000 });
  assert.equal(profitFor("airtime", moved), 300);
  assert.equal(profitFor("data", moved), 400);
  assert.equal(sellQuote({ category: "data", unitCost: 800, currency: "NGN", usdRate: 1, profits: moved }).ok && sellQuote({ category: "data", unitCost: 800, currency: "NGN", usdRate: 1, profits: moved }).charge, 1200);
});

test("a missing dollar rate does not invent a price", () => {
  const quote = customerPrice({ cost: 1, currency: "USD", usdRate: 0, category: "number" });
  assert.equal(quote.price, 0);
});

test("negative profit settings fall back to the defaults and omitted profits stay independent", () => {
  assert.deepEqual(profitsOf({ general: -5, airtime: 300, data: Number.NaN }), {
    general: 1500,
    airtime: 300,
    data: 300,
    number: 1500,
    logs: 2000,
    rent: 1500,
  });
  assert.equal(profitFor("number", profitsOf({ general: 999 })), 1500);
  assert.equal(profitFor("usa", profitsOf({ general: 999 })), 1500);
  assert.equal(profitFor("logs", profitsOf({ general: 999 })), 2000);
  assert.equal(profitFor("rent", profitsOf({ general: 999 })), 1500);
  assert.equal(profitFor("smm", profitsOf({ general: 999 })), 999);
});

test("catalogue price adds the category profit once", () => {
  const settings = { ...defaultSettings(), logsProfit: 2000, numberProfit: 1500, dataProfit: 300, airtimeProfit: 300, generalProfit: 1500 };
  const provider = { id: "p", currency: "USD", usdRate: 500, operatorPrices: {} } as Provider;
  const base = { id: "x", providerId: "p", cost: 10, price: 1, variable: false, operator: "", category: "logs" } as Product;
  const logs = quoteProduct(base, { providers: [provider], settings });
  const numbers = quoteProduct({ ...base, category: "number" }, { providers: [provider], settings });
  const vpn = quoteProduct({ ...base, category: "vpn" }, { providers: [provider], settings });
  const data = quoteProduct({ ...base, category: "data", cost: 800 }, { providers: [{ ...provider, currency: "NGN" }], settings });
  assert.equal(logs.price, 7000);
  assert.equal(numbers.price, 6500);
  assert.equal(vpn.price, 7000);
  assert.equal(data.price, 1100);
  const again = customerPrice({ cost: 10, currency: "USD", usdRate: 500, category: "logs", profits: profitsFromSettings(settings) });
  assert.equal(again.price, logs.price);
  assert.equal(again.price - again.purchaseNgn, again.profit);
});

test("profit settings save separately and survive a reload", () => {
  const data = freshData();
  const rejected = saveSettings(data, "usr_admin", { logsProfit: -1 });
  assert.match(rejected.error || "", /valid naira/);
  assert.equal(rejected.data.settings.logsProfit, 2000);
  assert.equal(rejected.data.settings.airtimeProfit, 300);
  const saved = saveSettings(data, "usr_admin", {
    numberProfit: 1500,
    logsProfit: 2200,
    rentProfit: 1500,
    airtimeProfit: 300,
    dataProfit: 350,
    generalProfit: 1500,
  });
  assert.equal(saved.error, null);
  const loaded = normalizeData(JSON.parse(JSON.stringify(saved.data)));
  assert.equal(loaded.settings.numberProfit, 1500);
  assert.equal(loaded.settings.logsProfit, 2200);
  assert.equal(loaded.settings.rentProfit, 1500);
  assert.equal(loaded.settings.airtimeProfit, 300);
  assert.equal(loaded.settings.dataProfit, 350);
  assert.equal(loaded.settings.generalProfit, 1500);
  const profits = profitsFromSettings(loaded.settings);
  assert.equal(profitFor("number", profits), 1500);
  assert.equal(profitFor("numbers", profits), 1500);
  assert.equal(profitFor("usa", profits), 1500);
  assert.equal(profitFor("rent", profits), 1500);
  assert.equal(profitFor("logs", profits), 2200);
  assert.equal(profitFor("vpn", profits), 2200);
  assert.equal(profitFor("airtime", profits), 300);
  assert.equal(profitFor("data", profits), 350);
  assert.equal(profitFor("smm", profits), 1500);
});

test("profit report uses stored cost and skips unverified orders", () => {
  const report = summarizeProfit([
    { status: "completed", amount: 6500, cost: 5000, category: "logs", server: "" },
    { status: "completed", amount: 1800, cost: 1500, category: "airtime", server: "" },
    { status: "completed", amount: 2000, cost: 0, category: "smm", server: "" },
    { status: "waiting", amount: 4000, cost: 2500, category: "number", server: "Server 1" },
    { status: "refunded", amount: 4000, cost: 2500, category: "number", server: "Server 2" },
    { status: "completed", amount: 3000, cost: 1500, category: "number", server: "Server 3" },
  ]);
  assert.equal(report.total, 1500 + 300 + 1500);
  assert.equal(report.unverified, 1);
  assert.equal(report.rows.find((row) => row.category === "Number Server 3")?.profit, 1500);
  assert.equal(report.rows.find((row) => row.category === "Number Server 1")?.profit, 0);
});
