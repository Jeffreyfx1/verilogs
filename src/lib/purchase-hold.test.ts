import assert from "node:assert/strict";
import test from "node:test";
import { getSql } from "@/lib/db";
import { providerCallOutcome } from "./fulfill.server.ts";
import { beginPurchaseKey, markPurchaseKey, reconcilePurchases } from "./shop-wallet.server.ts";
import type { Data } from "./catalog.ts";

test("a provider timeout is held for reconciliation and is not a refund", () => {
  const timeout = providerCallOutcome(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  assert.equal(timeout.uncertain, true);
  assert.match(timeout.error, /not charged/);
  assert.match(timeout.error, /not refunded/);
  const dropped = providerCallOutcome(new Error("socket hang up"));
  assert.equal(dropped.uncertain, true);
  const refused = providerCallOutcome(new Error("no free phones"));
  assert.equal(refused.uncertain, false);
  assert.match(refused.error, /not charged/);
});

test("an unconfirmed purchase is not debited or sent again on the same attempt", async () => {
  const key = `hold-${Date.now().toString(36)}`;
  const userId = `usr_${key}`;
  assert.equal(await beginPurchaseKey({ key, userId, productId: "wa-nic" }), "new");
  await markPurchaseKey(key, "needs_review", { amount: 1816, detail: "The number service did not confirm the order." });
  assert.equal(await beginPurchaseKey({ key, userId, productId: "wa-nic" }), "review");
  const sql = await getSql();
  await sql.query("insert into shop_balances (user_id, balance) values ($1, 2000) on conflict (user_id) do update set balance = 2000", [userId]);
  const result = await reconcilePurchases({ users: [], orders: [], txns: [], products: [], providers: [] } as unknown as Data);
  assert.equal(result.changed, false);
  const rows = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = $1", [userId]);
  assert.equal(Number(rows[0]?.balance), 2000);
  const ledger = await sql.query<{ ref: string }>("select ref from shop_ledger where user_id = $1", [userId]);
  assert.equal(ledger.length, 0);
});
