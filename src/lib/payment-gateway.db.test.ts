import assert from "node:assert/strict";
import test from "node:test";
import { getSql } from "@/lib/db";
import { customerDeposits, readActiveDepositProvider, saveActiveDepositProvider } from "@/lib/payment-gateway.server";

test("switching the active gateway does not rewrite existing deposits or show admin detail to the customer", async () => {
  const sql = await getSql();
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, currency, detail)
     values ('vl_gateway_keep', 'usr_gateway', 1500, 1500, 'credited', 'paystack', 'NGN', 'admin only note')
     on conflict (reference) do update set detail = 'admin only note', provider = 'paystack', status = 'credited'`,
  );
  assert.equal(await readActiveDepositProvider(), "payscribe");
  const saved = await saveActiveDepositProvider("flutterwave", "admin_1");
  assert.equal(saved.provider, "flutterwave");
  assert.equal(await readActiveDepositProvider(), "flutterwave");
  const stored = await sql.query<{ provider: string; detail: string }>("select provider, detail from shop_deposits where reference = 'vl_gateway_keep'");
  assert.equal(stored[0]?.provider, "paystack");
  assert.equal(stored[0]?.detail, "admin only note");
  const mine = await customerDeposits("usr_gateway");
  const row = mine.find((item) => item.reference === "vl_gateway_keep");
  assert.equal("provider" in (row || {}), false);
  assert.equal(row?.label, "Wallet Deposit");
  assert.equal(JSON.stringify(row).includes("admin only note"), false);
  await saveActiveDepositProvider("payscribe", "admin_1");
  assert.equal(await readActiveDepositProvider(), "payscribe");
});
