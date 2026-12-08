import assert from "node:assert/strict";
import test from "node:test";
import { getSql } from "@/lib/db";
import { providerCallOutcome } from "./fulfill.server.ts";
import { classifyRentProviderBody, rentCharge, rentPurchaseDecision, requestRentBuy, retainRentAttempt } from "./rent.ts";
import { readRentPricing, rentCountries, rentGroups } from "./rent.server.ts";
import { beginPurchaseKey, markPurchaseKey } from "./shop-wallet.server.ts";

test("rent catalogue rows load and the price is conversion plus one profit", async () => {
  const sql = await getSql();
  const slug = `eng${Date.now().toString(36)}`;
  const before = await sql.query<{ usd_ngn: string; margin_per_usd: string; margin_enabled: number }>(
    "select usd_ngn, margin_per_usd, margin_enabled from shop_rent_pricing where id = 'default'",
  );
  await sql.query(
    "insert into shop_rent_countries (slug, name, iso, prefix, updated_at) values ($1, 'England Test', 'gb', '+44', $2)",
    [slug, new Date().toISOString()],
  );
  await sql.query(
    "insert into shop_rent_offers (id, country, service, operator, kind, price_usd, stock, rate, updated_at) values ($1,$2,'whatsapp','virtual8','activation','2',4,'20',$3)",
    [`${slug}|whatsapp|virtual8|activation`, slug, new Date().toISOString()],
  );
  await sql.query(
    "update shop_rent_pricing set usd_ngn = '1500', margin_per_usd = '100', margin_enabled = 1 where id = 'default'",
  );
  try {
    const countries = await rentCountries();
    assert.equal(countries.some((row) => row.slug === slug && row.name === "England Test"), true);
    const groups = await rentGroups(slug);
    assert.equal(groups.length, 1);
    assert.equal(groups[0]?.chosen.service, "whatsapp");
    assert.equal(groups[0]?.chosen.stock, 4);
    const pricing = await readRentPricing();
    assert.equal(pricing.usdNgn, 1500);
    assert.equal(pricing.marginEnabled, true);
    const price = rentCharge(groups[0]!.chosen.priceUsd, { ...pricing, profit: 1500 });
    assert.equal(price, 4500);
    assert.equal(rentCharge(groups[0]!.chosen.priceUsd, { ...pricing, profit: 1500, marginEnabled: false, marginPerUsd: 900 }), 4500);
    assert.equal(rentCharge(groups[0]!.chosen.priceUsd, { ...pricing, usdNgn: 0, profit: 1500 }), null);
  } finally {
    await sql.query("delete from shop_rent_offers where country = $1", [slug]);
    await sql.query("delete from shop_rent_countries where slug = $1", [slug]);
    const row = before[0];
    if (row) {
      await sql.query(
        "update shop_rent_pricing set usd_ngn = $1, margin_per_usd = $2, margin_enabled = $3 where id = 'default'",
        [row.usd_ngn, row.margin_per_usd, row.margin_enabled],
      );
    }
  }
});

test("a confirmed rental is the only response that can charge, and it is not bought twice", async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ id: 99, phone: "+447700900123", status: "PENDING", expires: "2026-12-08T12:00:00Z" }), { status: 200 });
  };
  const bought = await requestRentBuy("https://5sim.net/v1/user/buy/activation/england/virtual8/whatsapp", "secret", fetchImpl);
  assert.equal(calls, 1);
  assert.equal(bought.outcome, "success");
  if (bought.outcome === "success") {
    assert.equal(bought.phone, "+447700900123");
    assert.equal(bought.id, "99");
  }
  const decision = rentPurchaseDecision(bought);
  assert.equal(decision.chargeWallet, true);
  assert.equal(decision.createOrder, true);
  const charge = rentCharge(2, { usdNgn: 1500, marginPerUsd: 100, marginEnabled: true, profit: 1500 });
  const cost = Math.round(2 * 1500);
  assert.equal(charge, 4500);
  assert.equal((charge || 0) - cost, 1500);

  calls = 0;
  const refusedFetch: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ message: "no free phones" }), { status: 400 });
  };
  const refused = await requestRentBuy("https://5sim.net/v1/user/buy/activation/england/virtual8/whatsapp", "secret", refusedFetch);
  assert.equal(calls, 1);
  assert.equal(refused.outcome, "refused");
  assert.equal(rentPurchaseDecision(refused).chargeWallet, false);
  assert.equal(rentPurchaseDecision(refused).createOrder, false);
  assert.equal(rentPurchaseDecision(refused).key, "failed");
  assert.match(refused.outcome === "refused" ? refused.error : "", /Nothing was charged/);
  assert.equal(JSON.stringify(refused).toLowerCase().includes("5sim"), false);
});

test("provider timeout, HTML, and server errors do not retry or charge", async () => {
  let calls = 0;
  const timeoutFetch: typeof fetch = async () => {
    calls += 1;
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  };
  await assert.rejects(() => requestRentBuy("https://5sim.net/v1/user/buy/activation/england/any/whatsapp", "secret", timeoutFetch));
  assert.equal(calls, 1);
  const timeout = providerCallOutcome(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  assert.equal(timeout.uncertain, true);
  assert.match(timeout.error, /not charged/);

  calls = 0;
  const htmlFetch: typeof fetch = async () => {
    calls += 1;
    return new Response("<!doctype html><html>cloudflare challenge 5sim.net</html>", { status: 200 });
  };
  const html = await requestRentBuy("https://5sim.net/v1/user/buy/activation/england/any/whatsapp", "secret", htmlFetch);
  assert.equal(calls, 1);
  assert.equal(html.outcome, "uncertain");
  assert.equal(rentPurchaseDecision(html).chargeWallet, false);
  assert.equal(rentPurchaseDecision(html).key, "needs_review");
  assert.equal(JSON.stringify(html).toLowerCase().includes("5sim"), false);
  assert.equal(JSON.stringify(html).toLowerCase().includes("cloudflare"), false);
  assert.equal(JSON.stringify(html).includes("http"), false);

  const crashed = classifyRentProviderBody(502, false, JSON.stringify({ id: 5, phone: "+100", message: "bad gateway" }));
  assert.equal(crashed.outcome, "uncertain");
  assert.equal(rentPurchaseDecision(crashed).chargeWallet, false);
  const leaked = classifyRentProviderBody(400, false, JSON.stringify({ message: "5sim.net balance https://5sim.net/v1" }));
  assert.equal(leaked.outcome, "refused");
  assert.equal(rentPurchaseDecision(leaked).chargeWallet, false);
  assert.equal(JSON.stringify(leaked).toLowerCase().includes("5sim"), false);
  assert.equal(JSON.stringify(leaked).includes("http"), false);
});

test("the same rent attempt cannot be sent again while it is processing or in reconciliation", async () => {
  const key = `rent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const userId = `usr_${key}`;
  const productId = "rent:england|whatsapp|virtual8|activation";
  assert.equal(await beginPurchaseKey({ key, userId, productId }), "new");
  assert.equal(await beginPurchaseKey({ key, userId, productId }), "busy");
  await markPurchaseKey(key, "needs_review", { amount: 4500, detail: "timeout" });
  assert.equal(await beginPurchaseKey({ key, userId, productId }), "review");
  assert.equal(retainRentAttempt("This rental is already processing."), true);
  assert.equal(retainRentAttempt("This rental is already in reconciliation. The wallet was not charged again."), true);
  assert.equal(retainRentAttempt("No numbers are free for that option right now. Try another. Nothing was charged."), false);
});
