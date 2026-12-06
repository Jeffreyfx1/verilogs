import assert from "node:assert/strict";
import test from "node:test";
import { interpretRakibBuy, rakibBuyBody, rakibImage, rakibKind, readRakibCategories, readRakibProducts, supplierCanAfford } from "./rakib.ts";

// These fixtures are mocked. They are not a live RakibSocials response, and no purchase was sent.

test("only VPN and TextPlus products qualify", () => {
  assert.equal(rakibKind({ category: "PREMIUM VPN", name: "HMA VPN" }), "vpn");
  assert.equal(rakibKind({ category: "PREMIUM VPN", name: "EXPRESS VPN 1 MONTHS FOR PC" }), "vpn");
  assert.equal(rakibKind({ category: "Tools", name: "1 Month SURFSHARK VPN" }), "vpn");
  assert.equal(rakibKind({ category: "A - USA TEXTING LOGS NUMBER", name: "TEXTPLUS STRONG MICROSOFT LOGIN" }), "textplus");
  assert.equal(rakibKind({ category: "TextPlus", name: "Gmail login" }), "textplus");
  assert.equal(rakibKind({ category: "TextPlus", name: "Google Voice" }), "");
  assert.equal(rakibKind({ category: "A - USA TEXTING LOGS NUMBER", name: "TALKATONE" }), "");
  assert.equal(rakibKind({ category: "A - USA TEXTING LOGS NUMBER", name: "GOOGLE VOICE" }), "");
  assert.equal(rakibKind({ category: "PREMIUM VPN", name: "TALKATONE" }), "");
  assert.equal(rakibKind({ category: "INSTAGRAM ACCOUNT", name: "USA Instagram" }), "");
  assert.equal(rakibKind({ category: "HG TIKTOK", name: "TikTok followers" }), "");
  assert.equal(rakibKind({ category: "PREMIUM VPN", name: "VPN followers" }), "");
});

test("a catalogue page keeps VPN and TextPlus and drops everything else", () => {
  const categories = readRakibCategories({
    categories: [
      { id: 2, name: "PREMIUM VPN", image: "https://rakibsocials.com/assets/images/product/vpn.png" },
      { id: 9, name: "TextPlus", logo: "https://cdn.example.com/textplus.png" },
      { id: 3, name: "INSTAGRAM ACCOUNT", image: "https://rakibsocials.com/assets/images/product/ig.png" },
    ],
  });
  assert.equal(categories.ok, true);
  if (!categories.ok) return;
  const page = readRakibProducts({
    products: [
      { id: 1, name: "HMA VPN", price: "1400.00", stock: 13, category_id: 2, description: "1 month premium" },
      { id: 8, name: "TEXTPLUS Gmail Login", price: 1400, in_stock: true, category: { id: 9, name: "TextPlus" }, image: "/assets/images/product/6809f547a46151745483079.png" },
      { id: 7, name: "TALKATONE", price: 1400, stock: 4, category_id: 1, description: "Connect cheap vpn then direct login Talkatone" },
      { id: 11, name: "Instagram followers", price: 500, stock: 100, category_id: 3 },
      { id: 12, name: "Broken", price: 0, stock: 3, category_id: 2 },
    ],
    meta: { last_page: 3 },
  }, categories.categories);
  assert.equal(page.ok, true);
  if (!page.ok) return;
  assert.deepEqual(page.rows.map((row) => [row.externalId, row.kind, row.imageUrl.endsWith("vpn.png") || row.imageUrl.includes("6809f547")]), [
    ["1", "vpn", true],
    ["8", "textplus", true],
  ]);
  assert.equal(page.rows[0]?.imageUrl.includes("ig.png"), false);
  assert.equal(page.rows[1]?.imageUrl.includes("ig.png"), false);
  assert.equal(page.skipped, 2);
  assert.equal(page.failed, 1);
  assert.equal(page.logos, 2);
  assert.equal(page.missingLogos, 0);
  assert.equal(page.page.lastPage, 3);
  assert.equal(page.ids.includes("7"), true);
});

test("an unrecognised catalogue is rejected instead of invented", () => {
  const read = readRakibProducts({ status: "ok", payload: { weird: true } }, new Map());
  assert.equal(read.ok, false);
  if (read.ok) return;
  assert.deepEqual(read.keys, ["status", "payload"]);
  const empty = readRakibProducts({ products: [] }, new Map());
  assert.equal(empty.ok, true);
  if (!empty.ok) return;
  assert.equal(empty.empty, true);
});

test("nested product pages and relative logos are read only when the fields exist", () => {
  const page = readRakibProducts({
    data: {
      products: [{ product_id: "vp-1", title: "NORD VPN", unit_price: "9.50", quantity: 2, logo: "/uploads/nord.png" }],
      next: null,
    },
  }, new Map());
  assert.equal(page.ok, true);
  if (!page.ok) return;
  assert.equal(page.rows[0]?.externalId, "vp-1");
  assert.equal(page.rows[0]?.price, 9.5);
  assert.equal(page.rows[0]?.stock, 2);
  assert.equal(page.rows[0]?.imageUrl, "https://rakibsocials.com/uploads/nord.png");
  assert.equal(page.page.done, true);
  assert.equal(rakibImage("http://rakibsocials.com/uploads/nord.png"), "");
  assert.equal(rakibImage("/etc/passwd"), "");
});

test("buy success requires supplier delivery, and the same reference is reused", () => {
  const body = rakibBuyBody("10", 1, "key-1");
  assert.deepEqual(body, rakibBuyBody("10", 1, "key-1"));
  assert.equal(body.product_id, 10);
  assert.equal(body.quantity, 1);
  assert.equal(body.client_reference, "key-1");
  const ok = interpretRakibBuy(200, { data: { order_id: "rs-9", accounts: ["user:pass"] } });
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.delivery, "user:pass");
  assert.equal(ok.orderId, "rs-9");
  const objectDelivery = interpretRakibBuy(200, { accounts: [{ login: "a@b.com", password: "secret" }] });
  assert.equal(objectDelivery.ok, true);
  if (!objectDelivery.ok) return;
  assert.match(objectDelivery.delivery, /a@b.com/);
  assert.match(objectDelivery.delivery, /secret/);
});

test("buy failures and unclear responses are not success", () => {
  const refused = interpretRakibBuy(400, { error: "out of stock", detail: "raw supplier text" });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.uncertain, false);
  assert.equal(refused.error.includes("rakibsocials"), false);
  assert.equal(refused.error.includes("raw supplier"), false);
  assert.match(refused.error, /wallet was not charged/i);
  const missing = interpretRakibBuy(200, { status: "success", order_id: "rs-1" });
  assert.equal(missing.ok, false);
  if (missing.ok) return;
  assert.equal(missing.uncertain, true);
  const down = interpretRakibBuy(503, {});
  assert.equal(down.ok, false);
  if (down.ok) return;
  assert.equal(down.uncertain, true);
});

test("supplier balance blocks a purchase only when the number and currency can be compared", () => {
  assert.equal(supplierCanAfford({ amount: 100, currency: "NGN" }, 250, "NGN"), false);
  assert.equal(supplierCanAfford({ amount: 250, currency: "NGN" }, 250, "NGN"), true);
  assert.equal(supplierCanAfford({ amount: 1, currency: "USD" }, 250, "NGN"), true);
  assert.equal(supplierCanAfford(null, 250, "NGN"), true);
});
