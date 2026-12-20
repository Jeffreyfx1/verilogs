import assert from "node:assert/strict";
import test from "node:test";
import { getSql } from "@/lib/db";
import { customerCounts, depositExceptionSummary, initializePaystackCheckout, listDeposits, logDepositAction, recordDepositIntent, recoverUncreditedDeposits, searchCustomerDirectory, settlePaystackDeposit, type VerifiedPaystack } from "@/lib/paystack-deposit.server";
import { creditBalance } from "@/lib/shop-wallet.server";

function verified(patch: Partial<VerifiedPaystack> & Pick<VerifiedPaystack, "reference" | "metadataUserId" | "email">): VerifiedPaystack {
  return {
    status: "success",
    charged: 4000,
    currency: "NGN",
    paidAt: "2026-11-27T09:00:00.000Z",
    metadataCredit: 4000,
    productId: "",
    ...patch,
  };
}

async function seedUsers(users: { id: string; email: string; role: string; createdAt: string; deleted?: boolean }[]) {
  const sql = await getSql();
  await sql.query("insert into shop_state (id, doc) values ('main', $1) on conflict (id) do update set doc = excluded.doc", [
    JSON.stringify({ users }),
  ]);
}

test("a verified ₦4,000 deposit is credited once and a replay does not add it again", async () => {
  await seedUsers([{ id: "usr_new", email: "new@example.com", role: "customer", createdAt: "2026-11-27T08:00:00.000Z" }]);
  await recordDepositIntent({ reference: "vl_new4000", userId: "usr_new", credit: 4000, charge: 4000, productId: "" });
  const first = await settlePaystackDeposit({ verified: verified({ reference: "vl_new4000", metadataUserId: "usr_new", email: "new@example.com" }) });
  assert.equal(first.status, "credited");
  assert.equal(first.applied, true);
  assert.equal(first.balance, 4000);
  const second = await settlePaystackDeposit({ verified: verified({ reference: "vl_new4000", metadataUserId: "usr_new", email: "new@example.com" }), force: true });
  assert.equal(second.status, "credited");
  assert.equal(second.applied, false);
  assert.equal(second.balance, 4000);
  const sql = await getSql();
  const ledger = await sql.query<{ ref: string; amount: number }>("select ref, amount from shop_ledger where user_id = 'usr_new' order by ref");
  assert.deepEqual(ledger, [{ ref: "paystack:vl_new4000", amount: 4000 }]);
  const balance = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = 'usr_new'");
  assert.equal(Number(balance[0]?.balance), 4000);
});

test("an unrelated manual credit does not block a new Paystack reference", async () => {
  await seedUsers([{ id: "usr_ada", email: "ada@example.com", role: "customer", createdAt: "2026-10-02T00:00:00.000Z", name: "Ada Lovelace" } as { id: string; email: string; role: string; createdAt: string }]);
  const sql = await getSql();
  await sql.query("insert into shop_balances (user_id, balance) values ('usr_ada', 4000) on conflict (user_id) do update set balance = 4000", []);
  await sql.query(
    "insert into shop_ledger (id, user_id, kind, amount, balance_after, note, ref, created_at) values ('led_ada', 'usr_ada', 'topup', 4000, 4000, 'Admin adjustment', 'adjust:txn_manual', '2026-11-27T10:00:00.000Z') on conflict (id) do nothing",
    [],
  );
  const credited = await settlePaystackDeposit({
    verified: verified({ reference: "vl_hist4000", metadataUserId: "", email: "ada@example.com", metadataCredit: 0 }),
  });
  assert.equal(credited.status, "credited");
  assert.equal(credited.applied, true);
  assert.equal(credited.balance, 8000);
  const again = await settlePaystackDeposit({
    verified: verified({ reference: "vl_hist4000", metadataUserId: "", email: "ada@example.com" }),
    force: true,
  });
  assert.equal(again.applied, false);
  assert.equal(again.balance, 8000);
  const rows = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = 'usr_ada'");
  const credits = await sql.query<{ ref: string }>("select ref from shop_ledger where user_id = 'usr_ada' and ref like 'paystack:%'");
  assert.equal(Number(rows[0]?.balance), 8000);
  assert.deepEqual(credits.map((row) => row.ref), ["paystack:vl_hist4000"]);
});

test("a manual entry that names the reference is kept, and a second reference still credits", async () => {
  await seedUsers([{ id: "usr_two", email: "two@example.com", name: "Two Customer", role: "customer", createdAt: "2026-11-01T00:00:00.000Z" } as { id: string; email: string; role: string; createdAt: string }]);
  const sql = await getSql();
  await sql.query("insert into shop_balances (user_id, balance) values ('usr_two', 8000) on conflict (user_id) do update set balance = 8000", []);
  await sql.query(
    `insert into shop_ledger (id, user_id, kind, amount, balance_after, note, ref, created_at) values
      ('led_two_a', 'usr_two', 'topup', 4000, 4000, 'Admin adjustment for vl_named', 'adjust:txn_a', '2026-11-27T10:00:00.000Z'),
      ('led_two_b', 'usr_two', 'topup', 4000, 8000, 'Admin adjustment', 'adjust:txn_b', '2026-11-27T11:00:00.000Z')
     on conflict (id) do nothing`,
    [],
  );
  const named = await settlePaystackDeposit({
    verified: verified({ reference: "vl_named", metadataUserId: "usr_two", email: "two@example.com", paidAt: "" }),
  });
  assert.equal(named.status, "credited");
  assert.equal(named.applied, false);
  assert.equal(named.manualRef, "adjust:txn_a");
  const other = await settlePaystackDeposit({
    verified: verified({ reference: "vl_otherpay", metadataUserId: "usr_two", email: "two@example.com", paidAt: "" }),
  });
  assert.equal(other.applied, true);
  assert.equal(other.balance, 12000);
  const kept = await settlePaystackDeposit({
    verified: verified({ reference: "vl_keepmanual", metadataUserId: "usr_two", email: "two@example.com" }),
    acceptManual: true,
  });
  assert.equal(kept.status, "credited");
  assert.equal(kept.applied, false);
  assert.equal(kept.manualRef.startsWith("adjust:"), true);
  const balance = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = 'usr_two'");
  assert.equal(Number(balance[0]?.balance), 12000);
  const found = await searchCustomerDirectory("TWO@", 1);
  assert.equal(found.rows.some((row) => row.email === "two@example.com"), true);
  assert.equal(found.rows.some((row) => "passwordHash" in row), false);
});

test("a wallet credit still applies when the balance row was missing, and a repeated reference does not", async () => {
  const first = await creditBalance("usr_missing", 4000, "paystack:vl_missing", "Paystack · vl_missing", "topup");
  assert.equal(first.applied, true);
  assert.equal(first.balance, 4000);
  const second = await creditBalance("usr_missing", 4000, "paystack:vl_missing", "Paystack · vl_missing", "topup");
  assert.equal(second.applied, false);
  assert.equal(second.balance, 4000);
});

test("customer statistics come from stored accounts and reconciliation writes an audit row", async () => {
  await seedUsers([
    { id: "usr_ada", email: "Ada@Example.com", role: "customer", createdAt: "2026-10-02T00:00:00.000Z" },
    { id: "usr_ada_dup", email: "ada@example.com", role: "customer", createdAt: "2026-11-27T08:00:00.000Z" },
    { id: "usr_today", email: "today@example.com", role: "customer", createdAt: "2026-11-27T08:30:00.000Z" },
    { id: "usr_admin", email: "admin@example.com", role: "admin", createdAt: "2026-11-27T08:30:00.000Z" },
    { id: "usr_staff", email: "staff@example.com", role: "staff", createdAt: "2026-11-27T08:30:00.000Z" },
    { id: "usr_gone", email: "gone@example.com", role: "customer", createdAt: "2026-11-27T08:30:00.000Z", deleted: true },
  ]);
  const counts = await customerCounts(new Date("2026-11-27T09:31:00.000Z"));
  assert.deepEqual(counts, { total: 2, today: 1, month: 1 });
  await logDepositAction("usr_admin", "vl_hist4000", "manual credited");
  const sql = await getSql();
  const log = await sql.query<{ action: string; target: string }>("select action, target from shop_admin_log where action = 'paystack.reconcile' and target like 'vl_hist4000%'");
  assert.equal(log.length > 0, true);
  assert.equal(log[0]?.action, "paystack.reconcile");
});

test("two separate ₦2,000 deposits credit once each when the first webhook is late", async () => {
  await seedUsers([{ id: "usr_destiny", email: "cliprush@example.com", role: "customer", createdAt: "2026-11-01T00:00:00.000Z" }]);
  await recordDepositIntent({ reference: "vl_dest_first", userId: "usr_destiny", credit: 2000, charge: 2000, productId: "" });
  await recordDepositIntent({ reference: "vl_dest_second", userId: "usr_destiny", credit: 2000, charge: 2000, productId: "" });
  const second = await settlePaystackDeposit({
    verified: verified({ reference: "vl_dest_second", metadataUserId: "usr_destiny", email: "cliprush@example.com", charged: 2000, metadataCredit: 2000, paidAt: "2026-12-02T07:38:00.000Z" }),
  });
  assert.equal(second.applied, true);
  assert.equal(second.balance, 2000);
  const first = await settlePaystackDeposit({
    verified: verified({ reference: "vl_dest_first", metadataUserId: "usr_destiny", email: "cliprush@example.com", charged: 2000, metadataCredit: 2000, paidAt: "2026-12-02T01:20:00.000Z" }),
  });
  assert.equal(first.applied, true);
  assert.equal(first.balance, 4000);
  const replay = await settlePaystackDeposit({
    verified: verified({ reference: "vl_dest_second", metadataUserId: "usr_destiny", email: "cliprush@example.com", charged: 2000, metadataCredit: 2000, paidAt: "2026-12-02T07:38:00.000Z" }),
  });
  assert.equal(replay.applied, false);
  assert.equal(replay.balance, 4000);
  const failed = await settlePaystackDeposit({
    verified: verified({ reference: "vl_dest_failed", metadataUserId: "usr_destiny", email: "cliprush@example.com", status: "failed", charged: 2000, metadataCredit: 2000 }),
  });
  assert.equal(failed.status, "failed");
  assert.equal(failed.applied, false);
  const pending = await settlePaystackDeposit({
    verified: verified({ reference: "vl_dest_pending", metadataUserId: "usr_destiny", email: "cliprush@example.com", status: "pending", charged: 2000, metadataCredit: 2000 }),
  });
  assert.equal(pending.status, "awaiting");
  assert.equal(pending.applied, false);
  const sql = await getSql();
  const ledger = await sql.query<{ ref: string; amount: number }>("select ref, amount from shop_ledger where user_id = 'usr_destiny' order by ref");
  assert.deepEqual(ledger.map((row) => row.ref), ["paystack:vl_dest_first", "paystack:vl_dest_second"]);
  const balance = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = 'usr_destiny'");
  const sum = ledger.reduce((total, row) => total + Number(row.amount), 0);
  assert.equal(Number(balance[0]?.balance), 4000);
  assert.equal(Number(balance[0]?.balance), sum);
  const desk = await listDeposits();
  const shown = desk.find((item) => item.reference === "vl_dest_second");
  assert.equal(shown?.email, "cliprush@example.com");
  assert.equal(shown?.paystackStatus, "success");
  assert.equal(shown?.status, "credited");
  assert.equal(shown?.ledgerAgrees, true);
  assert.equal(shown?.purchaseStatus, "");
});

test("a missed webhook is recovered once, and a blank payment time still credits", async () => {
  await seedUsers([{ id: "usr_hold", email: "hold@example.com", role: "customer", createdAt: "2026-11-01T00:00:00.000Z" }]);
  await recordDepositIntent({ reference: "vl_hold_2000", userId: "usr_hold", credit: 2000, charge: 2000, productId: "" });
  const sql = await getSql();
  await sql.query("update shop_deposits set status = 'needs_reconciliation', paystack_status = 'success', detail = 'parked by an older rule' where reference = 'vl_hold_2000'");
  const before = await depositExceptionSummary();
  assert.equal(before.uncredited >= 1, true);
  const open = async (reference: string) => {
    if (reference !== "vl_hold_2000") return { ok: false as const, state: "pending", message: "still open" };
    return {
      ok: true as const,
      verified: verified({ reference, metadataUserId: "usr_hold", email: "hold@example.com", charged: 2000, metadataCredit: 2000, paidAt: "" }),
    };
  };
  const recovered = await recoverUncreditedDeposits(open);
  assert.equal(recovered.credited, 1);
  const traced = (await listDeposits()).find((item) => item.reference === "vl_hold_2000");
  assert.equal(Boolean(traced?.lastVerifyAt), true);
  assert.equal(Boolean(traced?.lastRecoverAt), true);
  const replay = await recoverUncreditedDeposits(open);
  assert.equal(replay.credited, 0);
  const again = await settlePaystackDeposit({
    verified: verified({ reference: "vl_hold_2000", metadataUserId: "usr_hold", email: "hold@example.com", charged: 2000, metadataCredit: 2000, paidAt: "2026-12-02T07:38:00.000Z" }),
    force: true,
  });
  assert.equal(again.applied, false);
  assert.equal(again.balance, 2000);
  await recordDepositIntent({ reference: "vl_hold_email", userId: "usr_hold", credit: 2000, charge: 2000, productId: "" });
  const mismatched = await settlePaystackDeposit({
    verified: verified({ reference: "vl_hold_email", metadataUserId: "usr_hold", email: "other@bank.test", charged: 2000, metadataCredit: 2000 }),
  });
  assert.equal(mismatched.applied, true);
  assert.equal(mismatched.userId, "usr_hold");
  assert.equal(mismatched.balance, 4000);
  const ledger = await sql.query<{ amount: number }>("select amount from shop_ledger where user_id = 'usr_hold'");
  const balance = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = 'usr_hold'");
  assert.equal(Number(balance[0]?.balance), ledger.reduce((total, row) => total + Number(row.amount), 0));
  const pending = await settlePaystackDeposit({
    verified: verified({ reference: "vl_hold_wait", metadataUserId: "usr_hold", email: "hold@example.com", status: "pending", charged: 2000, metadataCredit: 2000 }),
  });
  assert.equal(pending.status, "awaiting");
  assert.equal(pending.applied, false);
  assert.equal(Number((await sql.query<{ balance: number }>("select balance from shop_balances where user_id = 'usr_hold'"))[0]?.balance), 4000);
});

test("a Paystack verify that cannot be reached is recorded and is not credited", async () => {
  await seedUsers([{ id: "usr_retry", email: "retry@example.com", role: "customer", createdAt: "2026-11-01T00:00:00.000Z" }]);
  await recordDepositIntent({ reference: "vl_retry_net", userId: "usr_retry", credit: 2000, charge: 2000, productId: "" });
  const missed = await recoverUncreditedDeposits(async () => ({ ok: false as const, state: "unavailable", message: "Paystack could not be reached." }));
  assert.equal(missed.credited, 0);
  const sql = await getSql();
  const row = await sql.query<{ status: string; detail: string; last_verify_at: string | null; last_recover_at: string | null }>(
    "select status, detail, last_verify_at::text, last_recover_at::text from shop_deposits where reference = 'vl_retry_net'",
  );
  assert.equal(row[0]?.status, "awaiting");
  assert.match(row[0]?.detail || "", /could not be reached/i);
  assert.equal(Boolean(row[0]?.last_verify_at), true);
  assert.equal(Boolean(row[0]?.last_recover_at), true);
  const balance = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = 'usr_retry'");
  assert.equal(balance.length, 0);
});

test("mocked Paystack initialization stores a pending deposit and rejects a non-Paystack URL", async () => {
  const previous = process.env.PAYSTACK_SECRET_KEY;
  process.env.PAYSTACK_SECRET_KEY = "sk_test_mock";
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (input, init) => {
      assert.equal(String(input), "https://api.paystack.co/transaction/initialize");
      const body = JSON.parse(String(init?.body));
      assert.equal(body.currency, "NGN");
      assert.equal(body.amount, 200000);
      assert.match(body.reference, /^vl_[a-f0-9]{24}$/);
      assert.equal(body.callback_url, "https://veri-logs.com/dashboard/wallet");
      return new Response(JSON.stringify({ status: true, data: { authorization_url: "https://checkout.paystack.com/mock" } }), { status: 200 });
    };
    const opened = await initializePaystackCheckout({ userId: "usr_ps_init", email: "init@example.com", credit: 2000, charge: 2000, productId: "" });
    assert.equal(opened.error, "");
    assert.equal(opened.url, "https://checkout.paystack.com/mock");
    const sql = await getSql();
    const row = await sql.query<{ status: string; provider: string }>("select status, coalesce(provider,'paystack') as provider from shop_deposits where reference = $1", [opened.reference]);
    assert.equal(row[0]?.status, "awaiting");
    assert.equal(row[0]?.provider, "paystack");
    const ledger = await sql.query<{ ref: string }>("select ref from shop_ledger where ref = $1", [`paystack:${opened.reference}`]);
    assert.equal(ledger.length, 0);
    globalThis.fetch = async () => new Response(JSON.stringify({ status: true, data: { authorization_url: "https://evil.example/pay" } }), { status: 200 });
    const rejected = await initializePaystackCheckout({ userId: "usr_ps_init", email: "init@example.com", credit: 2000, charge: 2000, productId: "" });
    assert.equal(rejected.url, "");
    assert.match(rejected.error, /temporarily unavailable/);
    const failed = await sql.query<{ status: string }>("select status from shop_deposits where reference = $1", [rejected.reference]);
    assert.equal(failed[0]?.status, "failed");
    assert.equal((await sql.query<{ ref: string }>("select ref from shop_ledger where ref = $1", [`paystack:${rejected.reference}`])).length, 0);
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = previous;
  }
});
