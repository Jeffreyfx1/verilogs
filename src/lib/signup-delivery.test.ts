import assert from "node:assert/strict";
import test from "node:test";
import { freshData, type Order, type Product, type Provider } from "./catalog.ts";
import { customerEventNote } from "./complaints.ts";
import { getSql } from "./db.ts";
import { buyProduct, presentOrder, projectShop, registerUser } from "./shop-logic.ts";
import { beginPurchaseKey, markPurchaseKey } from "./shop-wallet.server.ts";
import { releaseLogStock, reserveLogStock } from "./product-rows.server.ts";
import { signupIssues, signupReady } from "./signup.ts";

const valid = {
  name: "Ada Buyer",
  email: "ada-signup@example.com",
  phone: "+2348012345678",
  password: "password1",
  confirm: "password1",
  terms: true as const,
};

test("signup stays invalid until every required field passes", () => {
  assert.ok(signupIssues({ name: "", email: "", phone: "", password: "", confirm: "", terms: false }).length >= 5);
  assert.ok(signupIssues({ ...valid, name: "A" }).length > 0);
  assert.ok(signupIssues({ ...valid, email: "not-an-email" }).length > 0);
  assert.ok(signupIssues({ ...valid, phone: "12345" }).length > 0);
  assert.ok(signupIssues({ ...valid, phone: "call-me-now" }).length > 0);
  assert.ok(signupIssues({ ...valid, password: "short", confirm: "short" }).length > 0);
  assert.ok(signupIssues({ ...valid, confirm: "password2" }).length > 0);
  assert.ok(signupIssues({ ...valid, terms: false }).length > 0);
  assert.equal(signupReady(valid), true);
  assert.equal(customerEventNote("Reopened", false), "Reopened");
  assert.equal(customerEventNote("Supplier key sk-live", false), "");
  assert.equal(customerEventNote("Supplier key sk-live", true), "Supplier key sk-live");
});

test("the server rejects a crafted registration and accepts one complete registration", async () => {
  const data = freshData();
  const missingTerms = await registerUser(data, { ...valid, terms: false });
  assert.match(missingTerms.error || "", /terms/i);
  const mismatch = await registerUser(data, { ...valid, confirm: "other-password" });
  assert.match(mismatch.error || "", /match/i);
  const badPhone = await registerUser(data, { ...valid, phone: "12" });
  assert.match(badPhone.error || "", /phone/i);
  assert.equal(data.users.some((user) => user.email === valid.email), false);
  const created = await registerUser(data, valid);
  assert.equal(created.error, null);
  const duplicate = await registerUser(created.data, valid);
  assert.match(duplicate.error || "", /already exists/i);
  assert.equal(created.data.users.filter((user) => user.email === valid.email).length, 1);
});

test("logs delivery is per order and listing notes are not given to the customer", () => {
  const data = freshData();
  data.users.push({
    id: "cust",
    name: "Ada",
    email: "cust@example.com",
    phone: "08030000000",
    passwordHash: "x",
    google: false,
    role: "customer",
    balance: 9000,
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  const provider: Provider = {
    id: "prv",
    name: "AccsZone",
    baseUrl: "https://accszone.com",
    hasKey: true,
    servesNumbers: false,
    enabled: true,
    currency: "NGN",
    usdRate: 1,
    markup: 0,
    operatorMarkups: {},
    operatorPrices: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    lastSync: null,
  };
  const product: Product = {
    id: "prd",
    providerId: "prv",
    externalId: "9",
    category: "logs",
    name: "Gmail",
    service: "gmail",
    country: "",
    network: "",
    price: 1500,
    cost: 800,
    stock: 2,
    operator: "",
    rate: 0,
    rates: "",
    enabled: true,
    validity: "",
    variable: false,
    description: "ADMIN NOTE shared listing",
  };
  data.providers = [provider];
  data.products = [product];
  const first = buyProduct(data, "cust", "prd", { charge: 1500, delivery: "first-secret", code: "first-secret", providerOrderId: "prov-1" });
  assert.equal(first.error, null);
  assert.equal(first.data.orders[0]?.detail, "");
  assert.equal(first.data.orders[0]?.delivery, "first-secret");
  const second = buyProduct(first.data, "cust", "prd", { charge: 1500, delivery: "second-secret", code: "second-secret", providerOrderId: "prov-2" });
  assert.equal(second.data.orders[0]?.delivery, "second-secret");
  assert.equal(second.data.orders[1]?.delivery, "first-secret");
  const foreign: Order = {
    id: "foreign",
    userId: "bola",
    productId: "prd",
    category: "logs",
    title: "Foreign",
    server: "AccsZone",
    network: "",
    amount: 1500,
    phone: "",
    code: "bola-secret",
    status: "completed",
    detail: "ADMIN NOTE shared listing",
    cost: 9,
    gain: 4,
    createdAt: "2026-01-03T00:00:00.000Z",
    delivery: "bola-secret",
    providerOrderId: "prov-foreign",
  };
  const shop = {
    ...second.data,
    orders: [foreign, ...second.data.orders],
    notifications: [
      { id: "ntf-admin", userId: "usr_admin", title: "Internal", body: "ADMIN NOTE shared listing", read: false, createdAt: "2026-01-03T00:00:00.000Z", kind: "order" as const },
      ...second.data.notifications,
    ],
  };
  const customer = projectShop(shop, "cust", null);
  const body = JSON.stringify(customer);
  assert.equal(customer.orders.some((order) => order.userId === "bola"), false);
  assert.equal(body.includes("ADMIN NOTE"), false);
  assert.equal(body.includes("bola-secret"), false);
  assert.equal(body.includes("first-secret"), true);
  assert.equal(body.includes("second-secret"), true);
  assert.equal(customer.orders.every((order) => order.cost === 0 && order.gain === 0 && order.server === ""), true);
  assert.equal(customer.notifications.some((note) => note.userId === "usr_admin"), false);
  const admin = projectShop(shop, "usr_admin", null);
  assert.equal(admin.orders.some((order) => order.id === "foreign" && order.detail === "ADMIN NOTE shared listing"), true);
  const qty = presentOrder({ ...foreign, userId: "cust", detail: JSON.stringify({ quantity: 2, note: "hidden note" }) }, false);
  assert.equal(qty.detail, JSON.stringify({ quantity: 2 }));
});

test("one logs unit is reserved once and a completed purchase key is not started again", async () => {
  const sql = await getSql();
  const id = "stock-guard-logs";
  const key = "idem-guard-logs";
  await sql.query("delete from shop_products where id = $1", [id]);
  await sql.query("delete from shop_idempotency where key = $1", [key]);
  try {
    await sql.query(
      `insert into shop_products (id, provider_id, external_id, category, name, service, country, price, cost, stock, enabled, server_id)
       values ($1, 'guard', '1', 'logs', 'Guard log', 'gmail', '', 1500, 800, 1, true, '')`,
      [id],
    );
    const [first, second] = await Promise.all([reserveLogStock(id), reserveLogStock(id)]);
    assert.equal([first, second].filter((item) => item === "reserved").length, 1);
    assert.equal([first, second].filter((item) => item === "empty").length, 1);
    const left = await sql.query<{ stock: number }>("select stock from shop_products where id = $1", [id]);
    assert.equal(Number(left[0]?.stock), 0);
    assert.equal(await reserveLogStock(id), "empty");
    await releaseLogStock(id);
    const restored = await sql.query<{ stock: number }>("select stock from shop_products where id = $1", [id]);
    assert.equal(Number(restored[0]?.stock), 1);

    assert.equal(await beginPurchaseKey({ key, userId: "cust", productId: id }), "new");
    assert.equal(await beginPurchaseKey({ key, userId: "cust", productId: id }), "busy");
    await markPurchaseKey(key, "needs_review", { detail: "timeout" });
    assert.equal(await beginPurchaseKey({ key, userId: "cust", productId: id }), "review");
    await markPurchaseKey(key, "completed", { orderId: "ord-guard", providerOrderId: "prov-guard" });
    assert.equal(await beginPurchaseKey({ key, userId: "cust", productId: id }), "completed");
  } finally {
    await sql.query("delete from shop_products where id = $1", [id]);
    await sql.query("delete from shop_idempotency where key = $1", [key]);
  }
});
