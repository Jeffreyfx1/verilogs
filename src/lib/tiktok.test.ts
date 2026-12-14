import assert from "node:assert/strict";
import test from "node:test";
import { finishPixelEvent, noteSoftPixel, savePixelClaim } from "@/lib/tiktok-log.server";
import { getSql } from "@/lib/db";
import {
  contentParams,
  purchaseTrackingDecision,
  safeSearchQuery,
  searchParams,
  tiktokBaseSnippet,
  tiktokPixelId,
  walletTrackingDecision,
} from "@/lib/tiktok";

test("TikTok pixel id falls back to the VERILOGS pixel and rejects junk", () => {
  assert.equal(tiktokPixelId(""), "DA1P8LRC77U575JECKR0");
  assert.equal(tiktokPixelId("da1p8lrc77u575jeckr0"), "DA1P8LRC77U575JECKR0");
  assert.equal(tiktokPixelId("nope"), "");
  const snippet = tiktokBaseSnippet();
  assert.equal(snippet.split("ttq.load(").length - 1, 1);
  assert.match(snippet, /ttq\.load\('DA1P8LRC77U575JECKR0'\)/);
  assert.match(snippet, /ttq\.page\(\)/);
  assert.match(snippet, /analytics\.tiktok\.com\/i18n\/pixel\/events\.js/);
  assert.equal(snippet.includes("DC7C2RJC77UEMI1PSVN0"), false);
  assert.equal(tiktokBaseSnippet("nope"), "");
});

test("search parameters drop phones, emails and secrets", () => {
  assert.deepEqual(searchParams("whatsapp"), { query: "whatsapp", search_string: "whatsapp" });
  assert.equal(safeSearchQuery("08031234567"), "");
  assert.equal(safeSearchQuery("user@example.com"), "");
  assert.equal(safeSearchQuery("my password"), "");
  assert.equal(safeSearchQuery("otp 4412"), "");
  assert.equal(searchParams("+234 803 123 4567"), null);
});

test("content parameters are naira product fields without a phone", () => {
  const row = contentParams({ id: "prod-1", name: "WhatsApp 08031234567", category: "usa", value: 3385, orderId: "ord-1" });
  assert.equal(row.currency, "NGN");
  assert.equal(row.value, 3385);
  assert.equal(row.content_id, "prod-1");
  assert.equal(row.content_type, "product");
  assert.equal(row.content_name.includes("0803"), false);
  assert.equal(row.description, row.content_name);
  assert.equal(row.order_id, "ord-1");
  assert.deepEqual(row.content_ids, ["prod-1"]);
  assert.equal(row.contents[0].price, 3385);
});

test("Purchase fires only for a confirmed operational order", () => {
  const bought = purchaseTrackingDecision({
    orderId: "ord-9",
    productId: "wa-1",
    title: "WhatsApp",
    service: "whatsapp",
    category: "usa",
    amount: 3385,
    status: "waiting",
    phase: "waiting",
  });
  assert.equal(bought.fire, true);
  assert.equal(bought.eventId, "purchase:ord-9");
  assert.equal(bought.props?.content_id, "wa-1");
  assert.equal(bought.props?.currency, "NGN");
  assert.equal(bought.props?.value, 3385);

  assert.equal(purchaseTrackingDecision({ ...boughtInput(), status: "refunded" }).fire, false);
  assert.equal(purchaseTrackingDecision({ ...boughtInput(), status: "completed", phase: "cancelled" }).fire, false);
  assert.equal(purchaseTrackingDecision({ ...boughtInput(), status: "waiting", phase: "expired" }).fire, false);
  assert.equal(purchaseTrackingDecision({ ...boughtInput(), status: "failed" }).fire, false);
  assert.equal(purchaseTrackingDecision({ ...boughtInput(), category: "airtime", status: "completed" }).fire, false);
  assert.equal(purchaseTrackingDecision({ ...boughtInput(), category: "smm", status: "completed" }).fire, false);
  assert.equal(purchaseTrackingDecision({ ...boughtInput(), amount: 0 }).fire, false);
  assert.equal(purchaseTrackingDecision({ ...boughtInput(), status: "pending" }).reason, "unconfirmed");
});

test("wallet funding is not a Purchase", () => {
  const funded = walletTrackingDecision({ reference: "ref-1", amount: 5000, status: "credited" });
  assert.equal(funded.fire, true);
  assert.equal(funded.eventId, "wallet:ref-1");
  assert.equal(funded.props?.content_category, "wallet");
  assert.equal(funded.props?.value, 5000);
  assert.equal(funded.props?.currency, "NGN");
  assert.equal(funded.eventId.startsWith("purchase:"), false);
  assert.equal(walletTrackingDecision({ reference: "ref-1", amount: 5000, status: "pending" }).fire, false);
  assert.equal(walletTrackingDecision({ reference: "ref-1", amount: 5000, status: "failed" }).fire, false);
  assert.equal(walletTrackingDecision({ reference: "", amount: 5000, status: "credited" }).fire, false);
});

function boughtInput() {
  return {
    orderId: "ord-9",
    productId: "wa-1",
    title: "WhatsApp",
    service: "whatsapp",
    category: "usa",
    amount: 3385,
    status: "waiting",
    phase: "waiting",
  };
}

test("pixel claim deduplicates a purchase event id", async () => {
  const sql = await getSql();
  const eventId = "purchase:ttqtest-order";
  try {
    const first = await savePixelClaim({ eventId, eventName: "Purchase", path: "", value: 1500, contentId: "wa-1", detail: "purchase" });
    assert.equal(first, "inserted");
    const second = await savePixelClaim({ eventId, eventName: "Purchase", path: "", value: 1500, contentId: "wa-1", detail: "purchase" });
    assert.equal(second, "claimed");
    await finishPixelEvent(eventId, "sent");
    const third = await savePixelClaim({ eventId, eventName: "Purchase", path: "", value: 1500, contentId: "wa-1", detail: "purchase" });
    assert.equal(third, "sent");
    const rows = await sql.query<{ status: string }>("select status from shop_pixel_events where event_id = $1 or event_id like $2", [eventId, "dup:purchase:ttqtest-order%"]);
    assert.equal(rows.some((row) => row.status === "sent"), true);
    assert.equal(rows.some((row) => row.status === "duplicate"), true);
    const leaked = await noteSoftPixel({ eventName: "Search", path: "/dashboard/data", contentId: "", value: 0, query: "08031234567" });
    assert.equal(leaked.ok, false);
    const kept = await noteSoftPixel({ eventName: "Search", path: "/dashboard/numbers", contentId: "", value: 0, query: "whatsapp" });
    assert.equal(kept.ok, true);
  } finally {
    await sql.query("delete from shop_pixel_events where event_id = $1 or event_id like $2 or content_id = $3", [eventId, "dup:purchase:ttqtest-order%", "whatsapp"]);
  }
});
