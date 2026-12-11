import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getSql } from "@/lib/db";

test("old Rakib attempts stay on record, do not change a wallet, and do not stay in flight", async () => {
  const sql = await getSql();
  await sql.query("delete from shop_idempotency where key like 'rakib-reset-%'");
  await sql.query("delete from shop_products where id in ('prd_rakib_reset', 'prd_rent_reset')");
  await sql.query("delete from shop_log_providers where id = 'log_rakib_reset'");
  await sql.query("delete from shop_balances where user_id = 'usr_rakib_reset'");
  await sql.query("delete from shop_ledger where user_id = 'usr_rakib_reset'");
  await sql.query(
    "insert into shop_log_providers (id, name, base_url, provider_id) values ('log_rakib_reset', 'RakibSocials', 'https://rakibsocials.com/api/v1', 'prov_rakib_reset')",
  );
  await sql.query(
    `insert into shop_products (id, provider_id, external_id, category, name, service, country, price, cost, stock, enabled, server_id)
     values ('prd_rakib_reset', 'prov_rakib_reset', '128', 'vpn', 'PIA VPN 7 DAYS', 'vpn', '', 5000, 1500, 3, true, ''),
            ('prd_rent_reset', 'prov_rent_reset', '1', 'rent', 'Rent', 'whatsapp', 'England', 4500, 2000, 1, true, '')`,
  );
  await sql.query("insert into shop_balances (user_id, balance) values ('usr_rakib_reset', 8000)");
  await sql.query(
    `insert into shop_idempotency (key, user_id, product_id, status, detail, provider_order_id, amount, created_at) values
     ('rakib-reset-review', 'usr_rakib_reset', 'prd_rakib_reset', 'needs_review', 'timeout HTTP 0', '90', 5000, now() - interval '1 day'),
     ('rakib-reset-started', 'usr_rakib_reset', 'prd_rakib_reset', 'started', 'rakib product 128 quantity 1', '', 5000, now() - interval '1 hour'),
     ('rakib-reset-failed', 'usr_rakib_reset', 'prd_rakib_reset', 'failed', 'The supplier did not complete the order.', '', 5000, now() - interval '1 day'),
     ('rakib-reset-rent', 'usr_rakib_reset', 'prd_rent_reset', 'needs_review', 'rent timeout', '', 4500, now() - interval '1 day')`,
  );
  const migration = readFileSync(new URL("../../migrations/0032_rakib_attempt_reset.sql", import.meta.url), "utf8");
  const update = migration.slice(migration.indexOf("with rakib_products")).trim();
  await sql.query(update);
  const rows = await sql.query<{ key: string; status: string; detail: string; provider_order_id: string }>(
    "select key, status, detail, provider_order_id from shop_idempotency where key like 'rakib-reset-%' order by key",
  );
  const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
  assert.equal(byKey["rakib-reset-review"]?.status, "needs_review");
  assert.equal(byKey["rakib-reset-review"]?.provider_order_id, "90");
  assert.match(byKey["rakib-reset-review"]?.detail || "", /timeout HTTP 0/);
  assert.match(byKey["rakib-reset-review"]?.detail || "", /does not block a new purchase/);
  assert.equal(byKey["rakib-reset-started"]?.status, "needs_review");
  assert.match(byKey["rakib-reset-started"]?.detail || "", /rakib product 128 quantity 1/);
  assert.equal(byKey["rakib-reset-failed"]?.status, "failed");
  assert.equal((byKey["rakib-reset-failed"]?.detail || "").includes("does not block"), false);
  assert.equal(byKey["rakib-reset-rent"]?.status, "needs_review");
  assert.equal(byKey["rakib-reset-rent"]?.detail, "rent timeout");
  const balance = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = 'usr_rakib_reset'");
  assert.equal(Number(balance[0]?.balance), 8000);
  const ledger = await sql.query<{ n: number }>("select count(*)::int as n from shop_ledger where user_id = 'usr_rakib_reset'");
  assert.equal(Number(ledger[0]?.n), 0);
});
