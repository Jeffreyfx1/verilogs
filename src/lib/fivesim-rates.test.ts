import assert from "node:assert/strict";
import test from "node:test";
import { formatSuccessRate, rankOperators, readFiveSimOffers, sortBySuccessRate, successRateFollowsPrice } from "./fivesim-rates.ts";

test("FiveSim success rate is copied exactly and a missing rate stays unavailable", () => {
  const rows = readFiveSimOffers({
    usa: {
      whatsapp: {
        virtual8: { cost: 0.22, count: 10, rate: 12.34 },
        virtual2: { cost: 0.9, count: 4 },
        virtual3: { cost: 0.1, count: 8, rate: 40.5 },
      },
    },
  });
  assert.equal(rows.find((row) => row.operator === "virtual8")?.rate, 12.34);
  assert.equal(rows.find((row) => row.operator === "virtual2")?.rate, null);
  assert.equal(rows.find((row) => row.operator === "virtual3")?.cost, 0.1);
  const sorted = sortBySuccessRate(rows.map((row) => ({ operator: row.operator, rate: row.rate || 0, price: row.cost })), true);
  assert.deepEqual(sorted.map((row) => row.operator), ["virtual8", "virtual3", "virtual2"]);
  assert.equal(sorted[0]?.price, 0.22);
  assert.equal(successRateFollowsPrice(rows), false);
});

test("operators rank by real success rate, highest first, with no invented badge", () => {
  const ranked = rankOperators([
    { id: "virtual8", rate: 8.47, price: 2733 },
    { id: "virtual63", rate: 51.35, price: 4241 },
    { id: "virtual28", rate: 52.38, price: 4288 },
    { id: "plain", rate: 0, price: 100 },
  ]);
  assert.deepEqual(ranked.rows.map((row) => row.id), ["virtual28", "virtual63", "virtual8", "plain"]);
  assert.equal(ranked.best?.id, "virtual28");
  assert.equal(ranked.rows.at(-1)?.id, "plain");
  const tied = rankOperators([
    { id: "high-price", rate: 40, price: 5000 },
    { id: "low-price", rate: 40, price: 2000 },
  ]);
  assert.equal(tied.best?.id, "low-price");
  const none = rankOperators([
    { id: "a", rate: 0, price: 20 },
    { id: "b", rate: 0, price: 10 },
  ]);
  assert.equal(none.best, null);
  assert.deepEqual(none.rows.map((row) => row.id), ["b", "a"]);
  const moved = rankOperators([
    { id: "virtual28", rate: 10, price: 4288 },
    { id: "virtual63", rate: 70, price: 4241 },
  ]);
  assert.equal(moved.best?.id, "virtual63");
  assert.equal(formatSuccessRate(8.47), "8.47");
  assert.equal(formatSuccessRate(52.38), "52.38");
  assert.equal(formatSuccessRate(40.5), "40.5");
  assert.equal(formatSuccessRate(0), "");
  assert.equal(formatSuccessRate(-1), "");
});

test("GET https://5sim.net/v1/guest/prices?country=usa&product=whatsapp returns the documented rate field", async () => {
  const res = await fetch("https://5sim.net/v1/guest/prices?country=usa&product=whatsapp");
  assert.equal(res.status, 200);
  const body = await res.json() as { usa?: { whatsapp?: Record<string, { cost?: number; count?: number; rate?: number }> } };
  const raw = body.usa?.whatsapp || {};
  const offers = readFiveSimOffers(body).filter((row) => row.service.toLowerCase() === "whatsapp");
  assert.ok(offers.length > 0);
  const rated = offers.filter((row) => row.rate != null && row.rate > 0);
  assert.ok(rated.length > 0, "FiveSim omitted every stocked WhatsApp USA rate on this response");
  for (const row of offers) {
    const quote = raw[row.operator];
    assert.ok(quote);
    assert.equal(row.cost, Number(quote.cost));
    assert.equal(row.rate, quote.rate == null || Number(quote.rate) <= 0 ? null : Number(quote.rate));
  }
  const pattern = successRateFollowsPrice(offers);
  if (!pattern) console.log("FiveSim USA WhatsApp: a higher success rate is not always a higher price. Selling prices were not rewritten.");
  assert.equal(pattern, successRateFollowsPrice(offers));
});
