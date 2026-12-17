import assert from "node:assert/strict";
import test from "node:test";
import { getSql } from "@/lib/db";
import { listDeposits, recoverUncreditedDeposits } from "@/lib/paystack-deposit.server";
import {
  acceptFlutterwaveWebhook,
  createFlutterwaveCheckout,
  clearFlutterwaveAuthCache,
  probeFlutterwaveAuth,
  setFlutterwaveFetcher,
  settleFlutterwaveDeposit,
  verifyAndSettleFlutterwave,
  type FlutterwaveSettle,
} from "@/lib/flutterwave.server";
import type { SafeFlutterwaveTx } from "@/lib/flutterwave";
import { FLUTTERWAVE_AUTH_URL } from "@/lib/flutterwave";

const SECRET = "FLWSECK_TEST-sandbox-demo";
const HASH = "verilogs-test-hash";

function useSandbox() {
  process.env.FLW_ENV = "sandbox";
  process.env.FLW_PUBLIC_KEY = "FLWPUBK_TEST-sandbox-demo";
  process.env.FLW_SECRET_KEY = SECRET;
  process.env.FLW_SECRET_HASH = HASH;
  process.env.APP_URL = "https://veri-logs.com";
}

async function seed(userId: string, email: string) {
  const sql = await getSql();
  const rows = await sql.query<{ doc: string }>("select doc from shop_state where id = 'main'");
  const doc = rows[0]?.doc ? JSON.parse(rows[0].doc) as { users?: { id: string; email: string; role: string; name?: string }[] } : { users: [] };
  const users = Array.isArray(doc.users) ? doc.users.filter((item) => item.id !== userId) : [];
  users.push({ id: userId, email, role: "customer", name: "Ada" });
  await sql.query("insert into shop_state (id, doc) values ('main', $1) on conflict (id) do update set doc = excluded.doc", [JSON.stringify({ ...doc, users })]);
}

function tx(patch: Partial<SafeFlutterwaveTx> & Pick<SafeFlutterwaveTx, "id" | "txRef">): SafeFlutterwaveTx {
  return {
    flwRef: "FLW-REF",
    status: "successful",
    amount: 5000,
    chargedAmount: 5000,
    currency: "NGN",
    paymentType: "card",
    email: "ada@example.com",
    metaUserId: "usr_fw",
    createdAt: "2026-12-17T00:00:00.000Z",
    ...patch,
  };
}

async function ledger(userId: string) {
  const sql = await getSql();
  return sql.query<{ ref: string; amount: number }>("select ref, amount from shop_ledger where user_id = $1 order by ref", [userId]);
}

async function balance(userId: string) {
  const sql = await getSql();
  const rows = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = $1", [userId]);
  return Number(rows[0]?.balance) || 0;
}

test("mocked checkout initialization saves a pending deposit and does not credit the wallet", async () => {
  useSandbox();
  let called = "";
  setFlutterwaveFetcher(async (url, init) => {
    called = url;
    assert.equal(init.method, "POST");
    const headers = init.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bearer ${SECRET}`);
    const body = JSON.parse(String(init.body));
    assert.equal(body.currency, "NGN");
    assert.equal(body.amount, 5150);
    assert.equal(body.meta.user_id, "usr_init");
    assert.match(body.tx_ref, /^fw_[a-f0-9]{16,32}$/);
    return new Response(JSON.stringify({ status: "success", message: "Hosted Link", data: { link: "https://checkout.flutterwave.com/v3/hosted/pay/flwlnk-test" } }), { status: 200 });
  });
  try {
    const opened = await createFlutterwaveCheckout({
      userId: "usr_init",
      email: "ada@example.com",
      name: "Ada",
      phone: "08030000000",
      credit: 5000,
      charge: 5150,
      productId: "",
      redirectUrl: "https://veri-logs.com/dashboard/wallet?gateway=flutterwave",
    });
    assert.equal(opened.error, "");
    assert.match(opened.url, /^https:\/\/checkout\.flutterwave\.com\//);
    assert.equal(called, "https://api.flutterwave.com/v3/payments");
    const sql = await getSql();
    const rows = await sql.query<{ status: string; provider: string; credit: number; charge: number }>("select status, provider, credit, charge from shop_deposits where reference = $1", [opened.reference]);
    assert.equal(rows[0]?.status, "awaiting");
    assert.equal(rows[0]?.provider, "flutterwave");
    assert.equal(Number(rows[0]?.credit), 5000);
    assert.equal(Number(rows[0]?.charge), 5150);
    assert.deepEqual(await ledger("usr_init"), []);
  } finally {
    setFlutterwaveFetcher(null);
  }
});

test("mocked rejected initialization does not credit and does not return a link", async () => {
  useSandbox();
  setFlutterwaveFetcher(async () => new Response(JSON.stringify({ status: "error", message: "Invalid secret" }), { status: 401 }));
  try {
    const opened = await createFlutterwaveCheckout({
      userId: "usr_reject", email: "ada@example.com", name: "", phone: "", credit: 2000, charge: 2000, productId: "",
      redirectUrl: "https://veri-logs.com/dashboard/wallet?gateway=flutterwave",
    });
    assert.equal(opened.url, "");
    assert.match(opened.error, /not charged/i);
    const sql = await getSql();
    const rows = await sql.query<{ status: string }>("select status from shop_deposits where reference = $1", [opened.reference]);
    assert.equal(rows[0]?.status, "failed");
    assert.deepEqual(await ledger("usr_reject"), []);
  } finally {
    setFlutterwaveFetcher(null);
  }
});

test("sandbox does not send a live secret to Flutterwave", async () => {
  process.env.FLW_ENV = "sandbox";
  process.env.FLW_SECRET_KEY = "FLWSECK-live-key";
  process.env.FLW_PUBLIC_KEY = "not-a-public-key";
  process.env.FLW_SECRET_HASH = HASH;
  clearFlutterwaveAuthCache();
  let called = 0;
  setFlutterwaveFetcher(async () => {
    called += 1;
    return new Response(JSON.stringify({ status: "success" }), { status: 200 });
  });
  try {
    const probe = await probeFlutterwaveAuth();
    assert.equal(probe.state, "skipped");
    const opened = await createFlutterwaveCheckout({
      userId: "usr_live", email: "ada@example.com", name: "", phone: "", credit: 2000, charge: 2000, productId: "",
      redirectUrl: "https://veri-logs.com/dashboard/wallet?gateway=flutterwave",
    });
    assert.equal(opened.url, "");
    assert.match(opened.error, /temporarily unavailable/i);
    assert.equal(called, 0);
    const checked = await verifyAndSettleFlutterwave({ txRef: "fw_" + "a".repeat(24) });
    assert.equal(checked.applied, false);
    assert.equal(called, 0);
  } finally {
    setFlutterwaveFetcher(null);
    clearFlutterwaveAuthCache();
  }
});

test("a missing Flutterwave secret fails before a deposit row is created", async () => {
  process.env.FLW_ENV = "sandbox";
  delete process.env.FLW_SECRET_KEY;
  const before = await (await getSql()).query<{ n: number }>("select count(*)::int as n from shop_deposits");
  const opened = await createFlutterwaveCheckout({
    userId: "usr_nokey", email: "ada@example.com", name: "", phone: "", credit: 2000, charge: 2000, productId: "",
    redirectUrl: "https://veri-logs.com/dashboard/wallet?gateway=flutterwave",
  });
  assert.match(opened.error, /temporarily unavailable/i);
  assert.equal(opened.reference, "");
  const after = await (await getSql()).query<{ n: number }>("select count(*)::int as n from shop_deposits");
  assert.equal(Number(after[0]?.n), Number(before[0]?.n));
});

test("auth probe uses the documented read endpoint and does not return the secret", async () => {
  useSandbox();
  clearFlutterwaveAuthCache();
  setFlutterwaveFetcher(async (url, init) => {
    assert.equal(url, FLUTTERWAVE_AUTH_URL);
    assert.equal(init.method, "GET");
    assert.equal((init.headers as Record<string, string>).Authorization, `Bearer ${SECRET}`);
    return new Response(JSON.stringify({ status: "success", message: "Transactions fetched", data: [{ id: 1, card: { token: "nope" } }] }), { status: 200 });
  });
  try {
    const ok = await probeFlutterwaveAuth();
    assert.equal(ok.state, "ok");
    assert.equal(JSON.stringify(ok).includes(SECRET), false);
    assert.equal(JSON.stringify(ok).includes("nope"), false);
  } finally {
    setFlutterwaveFetcher(null);
    clearFlutterwaveAuthCache();
  }
  process.env.FLW_SECRET_KEY = `"${SECRET}"`;
  setFlutterwaveFetcher(async (url, init) => {
    assert.equal((init.headers as Record<string, string>).Authorization, `Bearer ${SECRET}`);
    assert.equal(url, FLUTTERWAVE_AUTH_URL);
    return new Response(JSON.stringify({ status: "error", message: "Invalid authorization key" }), { status: 401 });
  });
  try {
    const bad = await probeFlutterwaveAuth();
    assert.equal(bad.state, "rejected");
    assert.equal(bad.http, 401);
  } finally {
    setFlutterwaveFetcher(null);
    clearFlutterwaveAuthCache();
  }
});

test("mocked successful verification credits the wallet amount once, not the site charge", async () => {
  useSandbox();
  await seed("usr_fee", "ada@example.com");
  const reference = "fw_fee000000000000000000001";
  const sql = await getSql();
  await sql.query("insert into shop_balances (user_id, balance) values ('usr_fee', 1000) on conflict (user_id) do update set balance = 1000");
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, currency)
     values ($1, 'usr_fee', 5000, 5150, 'awaiting', 'flutterwave', 'NGN')`,
    [reference],
  );
  const first = await settleFlutterwaveDeposit(reference, tx({ id: "77", txRef: reference, amount: 5150, chargedAmount: 5150, metaUserId: "usr_fee" }));
  assert.equal(first.phase, "credited");
  assert.equal(first.applied, true);
  assert.equal(first.amount, 5000);
  assert.equal(await balance("usr_fee"), 6000);
  const second = await settleFlutterwaveDeposit(reference, tx({ id: "77", txRef: reference, amount: 5150, chargedAmount: 5150, metaUserId: "usr_fee" }));
  assert.equal(second.applied, false);
  assert.equal(await balance("usr_fee"), 6000);
  assert.deepEqual(await ledger("usr_fee"), [{ ref: `flutterwave:${reference}`, amount: 5000 }]);
});

test("mocked mismatches, failures, cancellation and pending payments do not credit", async () => {
  useSandbox();
  await seed("usr_bad", "ada@example.com");
  const sql = await getSql();
  const cases: { ref: string; payment: SafeFlutterwaveTx; phase: FlutterwaveSettle["phase"] }[] = [
    { ref: "fw_111111111111111111111101", payment: tx({ id: "1", txRef: "fw_111111111111111111111101", amount: 1000, metaUserId: "usr_bad" }), phase: "review" },
    { ref: "fw_111111111111111111111102", payment: tx({ id: "2", txRef: "fw_111111111111111111111102", currency: "USD", metaUserId: "usr_bad" }), phase: "review" },
    { ref: "fw_111111111111111111111103", payment: tx({ id: "3", txRef: "fw_111111111111111111111103", status: "failed", metaUserId: "usr_bad" }), phase: "failed" },
    { ref: "fw_111111111111111111111104", payment: tx({ id: "4", txRef: "fw_111111111111111111111104", status: "cancelled", metaUserId: "usr_bad" }), phase: "cancelled" },
    { ref: "fw_111111111111111111111105", payment: tx({ id: "5", txRef: "fw_111111111111111111111105", status: "pending", metaUserId: "usr_bad" }), phase: "pending" },
  ];
  for (const item of cases) {
    await sql.query(
      `insert into shop_deposits (reference, user_id, credit, charge, status, provider, currency)
       values ($1, 'usr_bad', 5000, 5000, 'awaiting', 'flutterwave', 'NGN')`,
      [item.ref],
    );
    const settled = await settleFlutterwaveDeposit(item.ref, item.payment);
    assert.equal(settled.phase, item.phase, item.ref);
    assert.equal(settled.applied, false, item.ref);
  }
  assert.deepEqual(await ledger("usr_bad"), []);
  assert.equal(await balance("usr_bad"), 0);
});

test("mocked webhook, duplicate, return order and restart credit exactly once", async () => {
  useSandbox();
  await seed("usr_hook", "ada@example.com");
  const reference = "fw_222222222222222222222201";
  const sql = await getSql();
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, currency)
     values ($1, 'usr_hook', 4000, 4000, 'awaiting', 'flutterwave', 'NGN')`,
    [reference],
  );
  const payload = JSON.stringify({
    event: "charge.completed",
    data: {
      id: 4242,
      tx_ref: reference,
      flw_ref: "FLW-REF-1",
      amount: 4000,
      currency: "NGN",
      charged_amount: 4000,
      status: "successful",
      payment_type: "banktransfer",
      customer: { email: "ada@example.com" },
      meta: { user_id: "usr_hook" },
      card: { first_6digits: "553188", last_4digits: "2950", token: "do-not-store" },
    },
  });
  setFlutterwaveFetcher(async (url, init) => {
    assert.equal(init.method, "GET");
    assert.equal((init.headers as Record<string, string>).Authorization, `Bearer ${SECRET}`);
    assert.equal(url, "https://api.flutterwave.com/v3/transactions/4242/verify");
    return new Response(JSON.stringify({ status: "success", message: "Transaction fetched successfully", data: JSON.parse(payload).data }), { status: 200 });
  });
  try {
    const first = await acceptFlutterwaveWebhook(payload, HASH);
    assert.equal(first.http, 200);
    assert.equal(first.applied, true);
    const duplicate = await acceptFlutterwaveWebhook(payload, HASH);
    assert.equal(duplicate.http, 200);
    assert.equal(duplicate.applied, false);
    const afterReturn = await verifyAndSettleFlutterwave({ txRef: reference, transactionId: "4242" });
    assert.equal(afterReturn.applied, false);
    assert.equal(await balance("usr_hook"), 4000);
    assert.deepEqual(await ledger("usr_hook"), [{ ref: `flutterwave:${reference}`, amount: 4000 }]);
    const stored = await sql.query<{ detail: string; gateway_tx_id: string; gateway_ref: string; payment_type: string }>("select detail, gateway_tx_id, gateway_ref, payment_type from shop_deposits where reference = $1", [reference]);
    const blob = JSON.stringify(stored[0]);
    assert.equal(blob.includes("553188"), false);
    assert.equal(blob.includes("do-not-store"), false);
    assert.equal(stored[0]?.gateway_tx_id, "4242");
    assert.equal(stored[0]?.payment_type, "banktransfer");
  } finally {
    setFlutterwaveFetcher(null);
  }
});

test("mocked invalid signature, unknown reference and unsupported event do not credit", async () => {
  useSandbox();
  setFlutterwaveFetcher(async () => {
    throw new Error("verify must not run");
  });
  try {
    const bad = await acceptFlutterwaveWebhook(JSON.stringify({ event: "charge.completed", data: { id: 9, tx_ref: "fw_nope0000000000000000001", status: "successful" } }), "wrong-hash");
    assert.equal(bad.http, 401);
    const ignored = await acceptFlutterwaveWebhook(JSON.stringify({ event: "transfer.completed", data: { id: 9, tx_ref: "fw_nope0000000000000000001" } }), HASH);
    assert.equal(ignored.http, 200);
    const unknown = await acceptFlutterwaveWebhook(JSON.stringify({ event: "charge.completed", data: { id: 9, tx_ref: "not-ours", status: "successful" } }), HASH);
    assert.equal(unknown.http, 200);
    assert.equal(unknown.applied, false);
  } finally {
    setFlutterwaveFetcher(null);
  }
});

test("mocked return before webhook and a later retry still credit once", async () => {
  useSandbox();
  await seed("usr_ret", "ada@example.com");
  const reference = "fw_333333333333333333333201";
  const sql = await getSql();
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, currency)
     values ($1, 'usr_ret', 2500, 2500, 'awaiting', 'flutterwave', 'NGN')`,
    [reference],
  );
  const payment = tx({ id: "88", txRef: reference, amount: 2500, chargedAmount: 2500, metaUserId: "usr_ret", email: "ada@example.com" });
  const returned = await settleFlutterwaveDeposit(reference, payment);
  assert.equal(returned.applied, true);
  setFlutterwaveFetcher(async () => new Response(JSON.stringify({ status: "success", data: { id: 88, tx_ref: reference, amount: 2500, charged_amount: 2500, currency: "NGN", status: "successful", payment_type: "ussd", customer: { email: "ada@example.com" }, meta: { user_id: "usr_ret" } } }), { status: 200 }));
  try {
    const hooked = await acceptFlutterwaveWebhook(JSON.stringify({ event: "charge.completed", data: { id: 88, tx_ref: reference, status: "successful" } }), HASH);
    assert.equal(hooked.applied, false);
    assert.equal(hooked.http, 200);
    const retried = await verifyAndSettleFlutterwave({ txRef: reference, transactionId: "88" });
    assert.equal(retried.applied, false);
    assert.equal(await balance("usr_ret"), 2500);
  } finally {
    setFlutterwaveFetcher(null);
  }
});

test("mocked concurrent verification credits one ledger row", async () => {
  useSandbox();
  await seed("usr_race", "ada@example.com");
  const reference = "fw_444444444444444444444201";
  const sql = await getSql();
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, currency)
     values ($1, 'usr_race', 3000, 3000, 'awaiting', 'flutterwave', 'NGN')`,
    [reference],
  );
  const payment = tx({ id: "99", txRef: reference, amount: 3000, chargedAmount: 3000, metaUserId: "usr_race" });
  const [a, b] = await Promise.all([settleFlutterwaveDeposit(reference, payment), settleFlutterwaveDeposit(reference, payment)]);
  assert.equal(Number(a.applied) + Number(b.applied) >= 1, true);
  const rows = await ledger("usr_race");
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0]?.amount), 3000);
  assert.equal(await balance("usr_race"), 3000);
});

test("mocked delayed verification stays pending and Paystack history is not changed", async () => {
  useSandbox();
  const sql = await getSql();
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, paystack_status, paystack_amount, currency)
     values ('vl_hist_keep', 'usr_hist', 4000, 4000, 'credited', 'paystack', 'success', 4000, 'NGN')
     on conflict (reference) do nothing`,
  );
  const reference = "fw_555555555555555555555201";
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, currency)
     values ($1, 'usr_delay', 1500, 1500, 'awaiting', 'flutterwave', 'NGN')`,
    [reference],
  );
  setFlutterwaveFetcher(async () => {
    throw new Error("network down");
  });
  try {
    const delayed = await verifyAndSettleFlutterwave({ txRef: reference, transactionId: "55" });
    assert.equal(delayed.phase, "delayed");
    assert.equal(delayed.applied, false);
    assert.equal(delayed.http, 503);
    const seen: string[] = [];
    await recoverUncreditedDeposits(async (ref) => {
      seen.push(ref);
      return { ok: false as const, state: "unavailable", message: "Paystack could not be reached." };
    });
    assert.equal(seen.includes(reference), false);
    const historical = await sql.query<{ status: string; paystack_status: string; paystack_amount: number }>("select status, paystack_status, paystack_amount from shop_deposits where reference = 'vl_hist_keep'");
    assert.equal(historical[0]?.status, "credited");
    assert.equal(historical[0]?.paystack_status, "success");
    assert.equal(Number(historical[0]?.paystack_amount), 4000);
  } finally {
    setFlutterwaveFetcher(null);
  }
});

test("admin deposit list shows the mocked Flutterwave payment without card data", async () => {
  useSandbox();
  await seed("usr_admin_view", "ada@example.com");
  const reference = "fw_666666666666666666666201";
  const sql = await getSql();
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, currency, gateway_tx_id, gateway_ref, gateway_status, payment_type, verified_amount)
     values ($1, 'usr_admin_view', 5000, 5000, 'credited', 'flutterwave', 'NGN', '4242', 'FLW-REF', 'successful', 'card', 5000)`,
    [reference],
  );
  const rows = await listDeposits();
  const row = rows.find((item) => item.reference === reference);
  assert.equal(row?.provider, "flutterwave");
  assert.equal(row?.gatewayTxId, "4242");
  assert.equal(row?.customerName, "Ada");
  assert.equal(row?.currency, "NGN");
  assert.equal(row?.status, "credited");
  assert.equal(JSON.stringify(row).includes("553188"), false);
});
