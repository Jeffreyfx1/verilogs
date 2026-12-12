/**
 * Local mock database (PGLite). This is not a production check and it does not call the supplier.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { freshData, type Data, type User } from "@/lib/catalog";
import { getSql } from "@/lib/db";
import { customerAccounts, parseAccountDelivery } from "./account-delivery.ts";
import { recoverRakibHolds } from "./rakib-recover.server.ts";
import { reconcilePurchases } from "./shop-wallet.server.ts";

const delivery = "Activation details : proton-license\nEmail : ada@mail.com";

function customer(id: string, balance: number): User {
  return {
    id,
    name: "Ada",
    email: `${id}@example.com`,
    phone: "",
    passwordHash: "",
    google: false,
    role: "customer",
    balance,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function shop(users: User[]): Data {
  const doc = freshData();
  return { ...doc, users: [...doc.users, ...users] };
}

async function balanceOf(userId: string) {
  const sql = await getSql();
  const rows = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = $1", [userId]);
  return Number(rows[0]?.balance) || 0;
}

async function ledgerCount(userId: string) {
  const sql = await getSql();
  const rows = await sql.query<{ n: number }>("select count(*)::int as n from shop_ledger where user_id = $1", [userId]);
  return Number(rows[0]?.n) || 0;
}

test("a local mock database restores saved Rakib deliveries without buying or charging twice", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("supplier must not be called");
  }) as typeof fetch;
  const sql = await getSql();
  const userId = "usr_rakib_recover";
  const poorId = "usr_rakib_recover_poor";
  const airId = "usr_rakib_recover_air";
  const held = `Supplier accepted the order.\nheld-fulfilment\n${delivery}`;
  const credential = "Activation details : proton-license";
  try {
    await sql.query("delete from shop_idempotency where key like 'rakib-recover-%'");
    await sql.query("delete from shop_fulfilments where user_id in ('usr_rakib_recover', 'usr_rakib_recover_poor', 'usr_rakib_recover_air')");
    await sql.query("delete from shop_ledger where user_id in ('usr_rakib_recover', 'usr_rakib_recover_poor', 'usr_rakib_recover_air') or ref like 'purchase:rakib-recover-%'");
    await sql.query("delete from shop_balances where user_id in ('usr_rakib_recover', 'usr_rakib_recover_poor', 'usr_rakib_recover_air')");
    await sql.query("delete from shop_products where id = 'prd_rakib_recover'");
    await sql.query(
      `insert into shop_products (id, provider_id, external_id, category, name, service, country, price, cost, stock, enabled, server_id)
       values ('prd_rakib_recover', 'prov_rakib_recover', '128', 'vpn', 'PIA VPN 7 DAYS', 'vpn', '', 5000, 1500, 3, true, '')`,
    );
    await sql.query("insert into shop_balances (user_id, balance) values ($1, 10000), ($2, 100), ($3, 4000)", [userId, poorId, airId]);
    await sql.query(
      `insert into shop_idempotency (key, user_id, product_id, status, detail, provider_order_id, amount, created_at) values
       ($1, $2, 'prd_rakib_recover', 'needs_review', $3, '77213', 5000, now() - interval '1 day'),
       ($4, $2, 'prd_rakib_recover', 'needs_review', $3, '77214', 5000, now() - interval '1 day'),
       ($5, $2, 'prd_rakib_recover', 'needs_reconcile', $6, $7, 5000, now() - interval '1 day'),
       ($8, $2, 'prd_rakib_recover', 'needs_review', 'POST /buy product 128 qty 1 status 200', '90', 5000, now() - interval '1 day'),
       ($9, $2, 'prd_rakib_recover', 'needs_review', 'timeout HTTP 0', '91', 5000, now() - interval '1 day'),
       ($10, $2, 'prd_rent_reset', 'needs_review', 'rent timeout', '', 4500, now() - interval '1 day'),
       ($11, $12, 'prd_rakib_recover', 'needs_review', $3, '77215', 5000, now() - interval '1 day'),
       ($13, $14, 'net_mtn', 'needs_reconcile', $15, 'VLairtime123456', 1000, now() - interval '2 days')`,
      [
        "rakib-recover-held",
        userId,
        held,
        "rakib-recover-paid",
        "rakib-recover-hidden",
        JSON.stringify({ title: "PIA VPN 7 DAYS", category: "vpn", code: credential }),
        credential,
        "rakib-recover-missing",
        "rakib-recover-timeout",
        "rakib-recover-rent",
        "rakib-recover-poor",
        poorId,
        "rakib-recover-air",
        airId,
        JSON.stringify({ title: "MTN Airtime", category: "airtime", code: "VLairtime123456" }),
      ],
    );
    await sql.query(
      "insert into shop_ledger (id, user_id, kind, amount, balance_after, note, ref) values ('led_rakib_recover_paid', $1, 'purchase', -5000, 5000, 'PIA VPN 7 DAYS', 'purchase:rakib-recover-paid')",
      [userId],
    );

    await reconcilePurchases(shop([customer(userId, 10000), customer(airId, 4000)]));
    const stillHidden = await sql.query<{ status: string }>("select status from shop_idempotency where key = 'rakib-recover-hidden'");
    assert.equal(stillHidden[0]?.status, "needs_reconcile");
    assert.equal(await balanceOf(userId), 10000);
    assert.equal(await balanceOf(airId), 3000);
    assert.equal(await ledgerCount(airId), 1);

    const doc = shop([customer(userId, 10000), customer(poorId, 100)]);
    const first = await recoverRakibHolds(doc);
    assert.equal(first.debited, 2);
    assert.equal(first.restored, 3);
    assert.equal(first.missing, 1);
    assert.equal(first.held, true);
    assert.equal(await balanceOf(userId), 0);
    assert.equal(await ledgerCount(userId), 3);
    assert.equal(await balanceOf(poorId), 100);
    assert.equal(await ledgerCount(poorId), 0);
    const shown = first.doc.orders.find((order) => order.providerOrderId === "77213");
    assert.equal(shown?.delivery, delivery);
    assert.equal(shown?.amount, 5000);
    assert.equal(shown?.cost, 0);
    assert.equal(shown?.server, "");
    assert.equal(customerAccounts(parseAccountDelivery(shown?.delivery || "", "")).some((account) => account.fields.some((field) => field.value.includes("ada@mail.com"))), true);
    const paid = first.doc.orders.find((order) => order.providerOrderId === "77214");
    assert.equal(paid?.delivery, delivery);
    const hiddenOrder = first.doc.orders.find((order) => order.delivery === credential);
    assert.ok(hiddenOrder);
    assert.equal(hiddenOrder?.providerOrderId || "", "");
    const note = first.doc.notifications.find((item) => item.title === "Account details were not saved");
    assert.match(note?.body || "", /order 90/);
    assert.equal((note?.body || "").includes("proton-license"), false);
    assert.equal((note?.body || "").toLowerCase().includes("rakib"), false);
    const unpaid = first.doc.notifications.find((item) => item.title === "Saved account details were not charged");
    assert.equal((unpaid?.body || "").includes("proton-license"), false);
    assert.equal((unpaid?.body || "").includes("twice"), true);
    const again = await recoverRakibHolds(first.doc);
    assert.equal(again.debited, 0);
    assert.equal(again.restored, 0);
    assert.equal(await ledgerCount(userId), 3);
    assert.equal(await balanceOf(userId), 0);
    const timeout = await sql.query<{ status: string; detail: string }>("select status, detail from shop_idempotency where key = 'rakib-recover-timeout'");
    assert.equal(timeout[0]?.status, "needs_review");
    assert.equal((timeout[0]?.detail || "").includes("credential-missing-alerted"), false);
    const rent = await sql.query<{ status: string; detail: string }>("select status, detail from shop_idempotency where key = 'rakib-recover-rent'");
    assert.equal(rent[0]?.status, "needs_review");
    assert.equal(rent[0]?.detail, "rent timeout");
    const rows = await sql.query<{ n: number }>("select count(*)::int as n from shop_fulfilments where order_id = $1 and delivery <> ''", [shown?.id || ""]);
    assert.equal(Number(rows[0]?.n), 1);
  } finally {
    globalThis.fetch = original;
  }
});
