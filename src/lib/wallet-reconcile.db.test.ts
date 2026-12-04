import assert from "node:assert/strict";
import test from "node:test";
import { getSql } from "@/lib/db";
import { balancesToStore, inspectWalletStores } from "@/lib/shop-wallet.server";
import type { Data } from "@/lib/catalog";

test("a higher JSON wallet is recorded and is not added to SQL", async () => {
  const sql = await getSql();
  const doc = {
    users: [{ id: "usr_jrose", email: "jrose123555@gmail.com", balance: 8000, role: "customer" }],
    txns: [
      { id: "txn_paid", userId: "usr_jrose", kind: "topup", amount: 5000, note: "Paystack · vl_rose", createdAt: "2026-12-01T00:00:00.000Z" },
      { id: "txn_open", userId: "usr_jrose", kind: "topup", amount: 3000, note: "Opening balance", createdAt: "2026-11-01T00:00:00.000Z" },
    ],
  };
  await sql.query("insert into shop_state (id, doc) values ('main', $1) on conflict (id) do update set doc = excluded.doc", [JSON.stringify(doc)]);
  await sql.query("insert into shop_balances (user_id, balance) values ('usr_jrose', 5000) on conflict (user_id) do update set balance = 5000");
  await sql.query(
    "insert into shop_ledger (id, user_id, kind, amount, balance_after, note, ref) values ('led_rose', 'usr_jrose', 'topup', 5000, 5000, 'Paystack · vl_rose', 'paystack:vl_rose') on conflict (id) do nothing",
  );
  const before = await sql.query<{ doc: string }>("select doc from shop_state where id = 'main'");
  const report = await inspectWalletStores();
  const row = report.rows.find((item) => item.userId === "usr_jrose");
  assert.equal(report.changedBalances, false);
  assert.equal(row?.classification, "json_credit_not_in_ledger");
  assert.equal(row?.possibleMissing, 3000);
  assert.equal(row?.sql, 5000);
  assert.equal(row?.json, 8000);
  assert.equal(row?.ledger, 5000);
  const afterBalance = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = 'usr_jrose'");
  const afterDoc = await sql.query<{ doc: string }>("select doc from shop_state where id = 'main'");
  assert.equal(Number(afterBalance[0]?.balance), 5000);
  assert.equal(afterDoc[0]?.doc, before[0]?.doc);
  const again = await inspectWalletStores();
  assert.equal(again.rows.find((item) => item.userId === "usr_jrose")?.possibleMissing, 3000);
  assert.equal(Number((await sql.query<{ balance: number }>("select balance from shop_balances where user_id = 'usr_jrose'"))[0]?.balance), 5000);
  const viewed = {
    users: [{ id: "usr_jrose", email: "jrose123555@gmail.com", balance: 5000 }],
    txns: doc.txns,
  } as unknown as Data;
  const stored = await balancesToStore(viewed, new Map([["usr_jrose", 8000]]));
  assert.equal(stored[0]?.balance, 8000);
  assert.equal(Number((await sql.query<{ balance: number }>("select balance from shop_balances where user_id = 'usr_jrose'"))[0]?.balance), 5000);
});

test("a stale lower JSON copy may follow SQL only in the document plan", async () => {
  const sql = await getSql();
  await sql.query(
    "insert into shop_balances (user_id, balance) values ('usr_stale', 5000) on conflict (user_id) do update set balance = 5000",
  );
  await sql.query(
    "insert into shop_ledger (id, user_id, kind, amount, balance_after, note, ref) values ('led_stale', 'usr_stale', 'topup', 5000, 5000, 'Paystack · vl_stale', 'paystack:vl_stale') on conflict (id) do nothing",
  );
  const viewed = {
    users: [{ id: "usr_stale", email: "stale@example.com", balance: 5000 }],
    txns: [{ userId: "usr_stale", amount: 5000, note: "Paystack · vl_stale" }],
  } as unknown as Data;
  const stored = await balancesToStore(viewed, new Map([["usr_stale", 2000]]));
  assert.equal(stored[0]?.balance, 5000);
  assert.equal(Number((await sql.query<{ balance: number }>("select balance from shop_balances where user_id = 'usr_stale'"))[0]?.balance), 5000);
});
