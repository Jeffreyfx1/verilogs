import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { interpretRakibBuy, pinsPurchaseKey, rakibAttemptDecision, rakibBuyBody, rakibFailureTrace, rakibImage, rakibKind, readRakibCategories, readRakibDelivery, readRakibProducts, RAKIB_BUSY, RAKIB_MISSING, RAKIB_ORDER_HELD, RAKIB_RETRY, RAKIB_STOCK, RAKIB_UNAVAILABLE, RAKIB_UNCONFIRMED, RAKIB_UNSAVED, RAKIB_WALLET_HELD, summarizeRakibFailure, supplierCanAfford } from "./rakib.ts";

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

test("the documented buy body sends the product id and quantity only", () => {
  const body = rakibBuyBody("128", 2);
  assert.deepEqual(body, { product: 128, quantity: 2 });
  assert.equal("product_id" in (body || {}), false);
  assert.equal("client_reference" in (body || {}), false);
  assert.equal(rakibBuyBody("proton", 1), null);
  assert.equal(rakibBuyBody("0", 1), null);
  const created = interpretRakibBuy(200, {
    order_id: 77213,
    product: "Facebook 2025",
    quantity: 2,
    charge: "7000.00",
    keys: ["purchased product information", "Email : ada@mail.com"],
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.orderId, "77213");
  assert.equal(created.quantity, 2);
  assert.equal(created.providerCharge, 7000);
  assert.equal(created.delivery, "Activation details : purchased product information\nEmail : ada@mail.com");
  assert.equal(created.delivery.includes("7000"), false);
  assert.equal(created.delivery.includes("Facebook"), false);
  assert.equal(created.delivery.includes("77213"), false);
});

test("a refused or unclear buy response is not a successful delivery", () => {
  const refused = interpretRakibBuy(422, { message: "The product is out of stock.", errors: { product: ["invalid"] } });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.uncertain, false);
  assert.equal(refused.orderId, "");
  assert.equal(refused.error.includes("rakibsocials"), false);
  assert.equal(refused.error.includes("out of stock"), false);
  assert.match(refused.error, /wallet was not charged/i);
  const missing = interpretRakibBuy(200, { order_id: 90, product: "Proton VPN", quantity: 1, charge: "1500.00", keys: [] });
  assert.equal(missing.ok, false);
  if (missing.ok) return;
  assert.equal(missing.uncertain, true);
  assert.equal(missing.orderId, "90");
  const down = interpretRakibBuy(503, {});
  assert.equal(down.ok, false);
  if (down.ok) return;
  assert.equal(down.uncertain, true);
  const denied = interpretRakibBuy(401, { message: "Invalid token secret-value" });
  assert.equal(denied.ok, false);
  if (denied.ok) return;
  assert.equal(denied.uncertain, false);
  assert.equal(denied.error.includes("secret-value"), false);
  assert.equal(readRakibDelivery({ order_id: 44, charge: "1500.00", keys: [] }), "");
  const wrapped = interpretRakibBuy(201, { data: { order_id: 15, charge: "1400", quantity: 1, product: "Nord VPN", keys: ["license-key"] } });
  assert.equal(wrapped.ok, true);
  if (!wrapped.ok) return;
  assert.equal(wrapped.orderId, "15");
  assert.equal(wrapped.delivery, "Activation details : license-key");
  assert.equal(wrapped.providerCharge, 1400);
  const objects = interpretRakibBuy(201, {
    order_id: 77213,
    product: "PIA VPN 7 DAYS",
    quantity: 1,
    charge: "1500.00",
    keys: [{ email: "ada@mail.com", password: "secret-value" }],
  });
  assert.equal(objects.ok, true);
  if (!objects.ok) return;
  assert.equal(objects.orderId, "77213");
  assert.equal(objects.delivery.includes("Email : ada@mail.com"), true);
  assert.equal(objects.delivery.includes("Password : secret-value"), true);
  assert.equal(objects.delivery.includes("1500"), false);
  const oneString = interpretRakibBuy(201, { order_id: "88", product: "TextPlus", quantity: 1, charge: "900", keys: "license-line" });
  assert.equal(oneString.ok, true);
  if (!oneString.ok) return;
  assert.equal(oneString.delivery, "Activation details : license-line");
  const captured401 = interpretRakibBuy(401, { error: "unauthorized", detail: "Invalid API key." });
  assert.equal(captured401.ok, false);
  if (captured401.ok) return;
  assert.equal(captured401.uncertain, false);
  const summary = summarizeRakibFailure(401, { error: "unauthorized", detail: "Invalid API key.", keys: ["secret-value"] });
  assert.equal(summary.includes("secret-value"), false);
  assert.equal(summary.includes("unauthorized"), true);
  assert.equal(summary.includes("fields "), true);
  const low = interpretRakibBuy(200, { error: "insufficient balance", detail: "Low balance" });
  assert.equal(low.ok, false);
  if (low.ok) return;
  assert.equal(low.uncertain, false);
  assert.equal(low.delivery, "");
  assert.equal(low.error, RAKIB_UNAVAILABLE);
  assert.equal(low.error.includes("balance"), false);
  const missingProduct = interpretRakibBuy(404, { error: "not_found", detail: "Product not found." });
  assert.equal(missingProduct.ok, false);
  if (missingProduct.ok) return;
  assert.equal(missingProduct.uncertain, false);
  assert.equal(missingProduct.error, RAKIB_MISSING);
  const stock = interpretRakibBuy(409, { error: "out_of_stock", detail: "none left" });
  assert.equal(stock.ok, false);
  if (stock.ok) return;
  assert.equal(stock.error, RAKIB_STOCK);
  const busy = interpretRakibBuy(429, { error: "rate_limited", detail: "slow down" });
  assert.equal(busy.ok, false);
  if (busy.ok) return;
  assert.equal(busy.error, RAKIB_BUSY);
  assert.equal(pinsPurchaseKey(busy.error), false);
  const supplierBalance = interpretRakibBuy(402, { error: "payment_required", detail: "Insufficient wallet balance" });
  assert.equal(supplierBalance.ok, false);
  if (supplierBalance.ok) return;
  assert.equal(supplierBalance.error, RAKIB_UNAVAILABLE);
  assert.equal(supplierBalance.error.includes("balance"), false);
  const trace = rakibFailureTrace({ status: 402, payload: { error: "payment_required", detail: "Insufficient wallet balance", keys: ["secret-value"] }, productId: 128, quantity: 1, ms: 180, json: true });
  assert.match(trace, /POST \/buy product 128 qty 1 status 402 low_balance/);
  assert.equal(trace.includes("secret-value"), false);
  assert.equal(trace.includes("Bearer"), false);
  const nested = interpretRakibBuy(201, {
    order_id: 44,
    product: "PIA VPN 7 DAYS",
    quantity: 1,
    charge: "1500.00",
    keys: [{ account: { email: "ada@mail.com", password: "secret-value" } }],
  });
  assert.equal(nested.ok, true);
  if (!nested.ok) return;
  assert.equal(nested.delivery.includes("Email : ada@mail.com"), true);
  assert.equal(nested.delivery.includes("Password : secret-value"), true);
  assert.equal(nested.delivery.includes("1500"), false);
  const keysOnly = interpretRakibBuy(201, { product: "PIA VPN 7 DAYS", keys: ["license-line"] });
  assert.equal(keysOnly.ok, false);
  if (keysOnly.ok) return;
  assert.equal(keysOnly.uncertain, true);
  assert.equal(keysOnly.orderId, "");
  assert.equal(keysOnly.delivery, "Activation details : license-line");
});

test("an open Rakib attempt does not block a different purchase", () => {
  const now = Date.parse("2026-12-11T04:00:00.000Z");
  const stale = [
    { status: "failed", createdAt: "2026-12-11T03:00:00.000Z" },
    { status: "completed", createdAt: "2026-12-11T03:00:00.000Z" },
    { status: "started", createdAt: "2026-12-11T03:59:30.000Z" },
    { status: "started", createdAt: "2026-12-11T03:00:00.000Z" },
    { status: "needs_review", createdAt: "2026-12-11T03:59:30.000Z", providerOrderId: "90" },
    { status: "needs_reconcile", createdAt: "2026-12-11T03:00:00.000Z" },
  ];
  assert.equal(rakibAttemptDecision(stale, now), "send");
  assert.equal(pinsPurchaseKey(RAKIB_UNCONFIRMED), false);
  assert.equal(pinsPurchaseKey(RAKIB_RETRY), false);
  assert.equal(pinsPurchaseKey(RAKIB_WALLET_HELD), false);
  assert.equal(pinsPurchaseKey(RAKIB_ORDER_HELD), false);
  assert.equal(pinsPurchaseKey(RAKIB_UNSAVED), true);
  assert.equal(RAKIB_WALLET_HELD.includes("balance"), false);
  assert.equal(RAKIB_ORDER_HELD.includes("balance"), false);
  assert.equal(pinsPurchaseKey("This purchase is already processing."), true);
  assert.match(RAKIB_UNCONFIRMED, /not charged/i);
  assert.match(RAKIB_RETRY, /not sent again/i);
});

test("nested keys, several accounts, and a JSON string are still the delivered product", () => {
  const nestedOrder = interpretRakibBuy(200, {
    order: { order_id: 61, quantity: 1, charge: "1500.00", product: "PIA VPN", keys: { username: "ada", password: "secret-value" } },
  });
  assert.equal(nestedOrder.ok, true);
  if (!nestedOrder.ok) return;
  assert.equal(nestedOrder.orderId, "61");
  assert.equal(nestedOrder.delivery.includes("Username : ada"), true);
  assert.equal(nestedOrder.delivery.includes("Password : secret-value"), true);
  assert.equal(nestedOrder.delivery.includes("1500"), false);
  const many = interpretRakibBuy(200, {
    order_id: 50,
    quantity: 2,
    charge: "3000",
    product: "TextPlus",
    data: [
      { keys: { email: "a@mail.com", password: "alpha" } },
      { keys: { email: "b@mail.com", password: "beta" } },
    ],
  });
  assert.equal(many.ok, true);
  if (!many.ok) return;
  assert.equal(many.quantity, 2);
  assert.equal(many.delivery.includes("Email : a@mail.com"), true);
  assert.equal(many.delivery.includes("Email : b@mail.com"), true);
  assert.equal(many.delivery.includes("3000"), false);
  assert.equal(many.delivery.includes("TextPlus"), false);
  const asString = interpretRakibBuy(201, {
    order_id: "62",
    quantity: 1,
    charge: "900",
    keys: JSON.stringify([{ email: "ada@mail.com", password: "secret-value" }]),
  });
  assert.equal(asString.ok, true);
  if (!asString.ok) return;
  assert.equal(asString.delivery.includes("Email : ada@mail.com"), true);
  assert.equal(asString.delivery.includes("Password : secret-value"), true);
  assert.equal(readRakibDelivery({ order_id: 70, keys: [] }), "");
  assert.equal(readRakibDelivery({ data: [{ keys: [] }, { order_id: 71 }] }), "");
});

test("catalogue reads stay on GET and purchases are not sent there", () => {
  const source = readFileSync(new URL("./logs-import.server.ts", import.meta.url), "utf8");
  assert.match(source, /rakibGet\(row, "\/categories"/);
  assert.match(source, /\/products"/);
  assert.match(source, /method: "GET"/);
  assert.equal(source.includes("/buy"), false);
});

test("supplier balance blocks a purchase only when the number and currency can be compared", () => {
  assert.equal(supplierCanAfford({ amount: 100, currency: "NGN" }, 250, "NGN"), false);
  assert.equal(supplierCanAfford({ amount: 250, currency: "NGN" }, 250, "NGN"), true);
  assert.equal(supplierCanAfford({ amount: 1, currency: "USD" }, 250, "NGN"), true);
  assert.equal(supplierCanAfford(null, 250, "NGN"), true);
});
