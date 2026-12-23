import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { getSql } from "@/lib/db";
import type { SafePayscribeTx } from "@/lib/payscribe";
import { payscribeRequestSignature, payscribeSignPath } from "@/lib/payscribe";
import {
  acceptPayscribeWebhook,
  cancelPayscribeTransfer,
  createPayscribeBankTransfer,
  createPayscribeCheckout,
  listPayscribePayments,
  readPayscribeTransfer,
  recoverPayscribeDeposits,
  setPayscribeFetcher,
  settlePayscribeDeposit,
  verifyAndSettlePayscribe,
} from "@/lib/payscribe.server";

const SECRET = "ps_sk_test_sandbox-demo";

function useSandbox() {
  process.env.PAYSCRIBE_ENV = "sandbox";
  process.env.PAYSCRIBE_SECRET_KEY = SECRET;
  process.env.PAYSCRIBE_WEBHOOK_SECRET = "";
  process.env.PAYSCRIBE_SIGNING_SECRET = "";
  process.env.APP_URL = "https://veri-logs.com";
  delete process.env.ACTIVE_DEPOSIT_PROVIDER;
}

async function seed(userId: string, email = "ada@example.com") {
  const sql = await getSql();
  const rows = await sql.query<{ doc: string }>("select doc from shop_state where id = 'main'");
  const doc = rows[0]?.doc ? JSON.parse(rows[0].doc) as { users?: { id: string; email: string; role: string; name?: string }[] } : { users: [] };
  const users = Array.isArray(doc.users) ? doc.users.filter((item) => item.id !== userId) : [];
  users.push({ id: userId, email, role: "customer", name: "Ada Lovelace" });
  await sql.query("insert into shop_state (id, doc) values ('main', $1) on conflict (id) do update set doc = excluded.doc", [JSON.stringify({ ...doc, users })]);
}

async function balance(userId: string) {
  const sql = await getSql();
  const rows = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = $1", [userId]);
  return Number(rows[0]?.balance) || 0;
}

async function ledger(userId: string) {
  const sql = await getSql();
  return sql.query<{ ref: string; amount: number }>("select ref, amount from shop_ledger where user_id = $1 order by ref", [userId]);
}

function tx(reference: string, amount: number, patch: Partial<SafePayscribeTx> = {}): SafePayscribeTx {
  return {
    id: "txn_" + reference.slice(3, 14),
    reference,
    status: "success",
    amount,
    currency: "NGN",
    email: "ada@example.com",
    metaUserId: "",
    account: "",
    ...patch,
  };
}

function paidBody(reference: string, amount: number, extra: Record<string, unknown> = {}) {
  return {
    status: true,
    status_code: 200,
    data: {
      status: "success",
      trans_id: "txn_" + reference.slice(3, 14),
      ref: reference,
      amount,
      currency: "NGN",
      customer: { email: "ada@example.com" },
      ...extra,
    },
  };
}

test("mocked checkout uses the sandbox host and Bearer only, then locks the amount", async () => {
  useSandbox();
  await seed("usr_ps_checkout");
  const calls: string[] = [];
  setPayscribeFetcher(async (url, init) => {
    calls.push(url);
    const parsed = new URL(url);
    assert.equal(parsed.origin, "https://sandbox.payscribe.ng");
    const headers = init.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bearer ${SECRET}`);
    assert.equal(headers["X-Payscribe-Signature"], undefined);
    assert.equal(headers["X-Payscribe-Timestamp"], undefined);
    assert.equal(headers["X-Payscribe-Nonce"], undefined);
    const body = JSON.parse(String(init.body || "{}"));
    if (parsed.pathname.endsWith("/button/init")) {
      assert.equal(body.amount, undefined);
      assert.equal(body.currency, "NGN");
      assert.match(body.reference, /^ps_[a-f0-9]{16,32}$/);
      return new Response(JSON.stringify({ status: true, data: { token: "tok_1", canvas_url: "https://checkout.payscribe.co/pay/tok_1" } }), { status: 200 });
    }
    assert.equal(parsed.pathname.endsWith("/button/transfer/init"), true);
    assert.equal(body.amount, 5150);
    assert.equal(body.token, "tok_1");
    return new Response(JSON.stringify({ status: true, data: {} }), { status: 200 });
  });
  try {
    const opened = await createPayscribeCheckout({
      userId: "usr_ps_checkout", email: "ada@example.com", name: "Ada Lovelace", phone: "08031234567",
      credit: 5000, charge: 5150, productId: "", redirectUrl: "https://veri-logs.com/dashboard/wallet?gateway=payscribe",
    });
    assert.equal(opened.error, "");
    assert.equal(opened.url, "https://checkout.payscribe.co/pay/tok_1");
    assert.equal(calls.length, 2);
    assert.equal(await balance("usr_ps_checkout"), 0);
  } finally {
    setPayscribeFetcher(null);
  }
});

test("a failed amount lock does not return a checkout URL and a live secret is not sent", async () => {
  useSandbox();
  await seed("usr_ps_lock");
  setPayscribeFetcher(async (url) => {
    if (url.includes("button/transfer/init")) return new Response(JSON.stringify({ status: false }), { status: 400 });
    return new Response(JSON.stringify({ status: true, data: { token: "tok_2", canvas_url: "https://checkout.payscribe.co/pay/tok_2" } }), { status: 200 });
  });
  try {
    const locked = await createPayscribeCheckout({
      userId: "usr_ps_lock", email: "ada@example.com", name: "Ada Lovelace", phone: "08031234567",
      credit: 2000, charge: 2000, productId: "", redirectUrl: "https://veri-logs.com/dashboard/wallet?gateway=payscribe",
    });
    assert.equal(locked.url, "");
    assert.match(locked.error, /not charged/i);
    const sql = await getSql();
    const row = await sql.query<{ status: string }>("select status from shop_deposits where reference = $1", [locked.reference]);
    assert.equal(row[0]?.status, "failed");
    assert.equal(await balance("usr_ps_lock"), 0);
  } finally {
    setPayscribeFetcher(null);
  }
  let calls = 0;
  setPayscribeFetcher(async () => {
    calls += 1;
    throw new Error("must not call");
  });
  try {
    const noPhone = await createPayscribeBankTransfer({
      userId: "usr_ps_lock", email: "ada@example.com", name: "Ada Lovelace", phone: "12", credit: 2000, charge: 2000, productId: "",
    });
    assert.match(noPhone.error, /phone/i);
    assert.equal(noPhone.reference, "");
    process.env.PAYSCRIBE_SECRET_KEY = "ps_sk_live_blocked";
    const blocked = await createPayscribeCheckout({
      userId: "usr_ps_lock", email: "ada@example.com", name: "Ada Lovelace", phone: "08031234567",
      credit: 2000, charge: 2000, productId: "", redirectUrl: "https://veri-logs.com/dashboard/wallet?gateway=payscribe",
    });
    assert.match(blocked.error, /temporarily unavailable/);
    assert.equal(calls, 0);
    const skipped = await recoverPayscribeDeposits();
    assert.equal(skipped.checked, 0);
  } finally {
    setPayscribeFetcher(null);
    useSandbox();
  }
});

test("bank transfer stores only a returned account, hides it from another customer, and cancel does not credit", async () => {
  useSandbox();
  await seed("usr_ps_bank");
  setPayscribeFetcher(async (url, init) => {
    const parsed = new URL(url);
    assert.equal(parsed.origin, "https://sandbox.payscribe.ng");
    assert.equal(init.method, "POST");
    const body = JSON.parse(String(init.body));
    assert.equal(body.account_type, "dynamic");
    assert.equal(body.order.amount, 5000);
    assert.equal(body.order.amount_type, "EXACT");
    assert.equal(body.order.expiry.duration, 1);
    assert.equal(body.order.expiry.duration_type, "hours");
    return new Response(JSON.stringify({
      status: true,
      data: { details: { account: { account_number: "0123456789", bank_name: "Mock Bank", account_name: "VERILOGS" }, expiry_date: "2026-12-20 01:00:00", trans_id: "va_1" } },
    }), { status: 200 });
  });
  try {
    const opened = await createPayscribeBankTransfer({
      userId: "usr_ps_bank", email: "ada@example.com", name: "Ada Lovelace", phone: "08031234567", credit: 5000, charge: 5000, productId: "",
    });
    assert.equal(opened.error, "");
    assert.equal(opened.account, "0123456789");
    assert.equal(opened.bank, "Mock Bank");
    assert.equal(opened.accountName, "VERILOGS");
    assert.equal(await balance("usr_ps_bank"), 0);
    const hidden = await readPayscribeTransfer(opened.reference, "usr_other");
    assert.equal(hidden.account, "");
    const desk = await listPayscribePayments(opened.reference, "pending");
    const found = desk.rows.find((item) => item.reference === opened.reference);
    assert.equal(found?.account, "0123456789");
    assert.equal(found?.bank, "Mock Bank");
    assert.equal(found?.accountName, "VERILOGS");
    assert.match(found?.expiresAt || "", /2026-12-20/);
    const cancelled = await cancelPayscribeTransfer(opened.reference, "usr_ps_bank");
    assert.equal(cancelled.phase, "cancelled");
    assert.equal(await balance("usr_ps_bank"), 0);
  } finally {
    setPayscribeFetcher(null);
  }
});

test("a virtual account response without an account number is not invented", async () => {
  useSandbox();
  await seed("usr_ps_noacct");
  setPayscribeFetcher(async () => new Response(JSON.stringify({
    status: true,
    data: { details: { account: { bank_name: "Mock Bank", account_name: "Should Not Be Stored" } } },
  }), { status: 200 }));
  try {
    const missing = await createPayscribeBankTransfer({
      userId: "usr_ps_noacct", email: "ada@example.com", name: "Ada Lovelace", phone: "+2348031234567", credit: 2000, charge: 2000, productId: "",
    });
    assert.match(missing.error, /bank account could not be created/i);
    assert.match(missing.error, /not charged/i);
    assert.equal(missing.account, "");
    const sql = await getSql();
    const row = await sql.query<{ status: string; transfer_account: string; transfer_account_name: string }>(
      "select status, transfer_account, transfer_account_name from shop_deposits where reference = $1",
      [missing.reference],
    );
    assert.equal(row[0]?.status, "failed");
    assert.equal(row[0]?.transfer_account, "");
    assert.equal(row[0]?.transfer_account_name, "");
  } finally {
    setPayscribeFetcher(null);
  }
});

test("a signing secret signs the create request, and a dashboard that has signing off is retried unsigned", async () => {
  useSandbox();
  process.env.PAYSCRIBE_SIGNING_SECRET = "pss_test_demo";
  await seed("usr_ps_sign");
  let calls = 0;
  setPayscribeFetcher(async (url, init) => {
    calls += 1;
    const headers = init.headers as Record<string, string>;
    const payload = String(init.body || "");
    if (calls === 1) {
      const timestamp = headers["X-Payscribe-Timestamp"];
      const nonce = headers["X-Payscribe-Nonce"];
      assert.match(timestamp, /^\d{10}$/);
      assert.match(nonce, /^[a-f0-9]{32}$/);
      assert.equal(headers["X-Payscribe-Signature"], payscribeRequestSignature({
        secret: "pss_test_demo",
        method: "POST",
        path: payscribeSignPath(url),
        body: payload,
        timestamp,
        nonce,
      }));
      assert.equal(payscribeSignPath(url), "/api/v1/collections/virtual-accounts/create");
      return new Response(JSON.stringify({
        status: false,
        description: "This request is signed, but request signing is not turned on",
        status_code: 401,
      }), { status: 200 });
    }
    assert.equal(headers["X-Payscribe-Signature"], undefined);
    return new Response(JSON.stringify({
      status: true,
      description: "Dynamic virtual account created successfully.",
      message: {
        details: {
          account: [{ account_number: "5031230079", account_name: "VERILOGS", bank_name: "9PSP", bank_code: "120001" }],
          expiry_date: "2026-12-20T19:40:03.8953011+01:00",
        },
      },
      status_code: 200,
    }), { status: 200 });
  });
  try {
    const opened = await createPayscribeBankTransfer({
      userId: "usr_ps_sign", email: "ada@example.com", name: "Ada Lovelace", phone: "08031234567", credit: 2500, charge: 2500, productId: "",
    });
    assert.equal(opened.error, "");
    assert.equal(opened.account, "5031230079");
    assert.equal(opened.bank, "9PSP");
    assert.equal(opened.accountName, "VERILOGS");
    assert.equal(calls, 2);
    assert.equal(await balance("usr_ps_sign"), 0);
  } finally {
    setPayscribeFetcher(null);
    process.env.PAYSCRIBE_SIGNING_SECRET = "";
  }
});

test("a validation error without a description is stored for admin and not shown in full to the customer", async () => {
  useSandbox();
  await seed("usr_ps_errors");
  setPayscribeFetcher(async () => new Response(JSON.stringify({
    status: false,
    errors: { "customer.phone": ["The phone format is invalid."] },
  }), { status: 400, headers: { "Content-Type": "application/json" } }));
  try {
    const missing = await createPayscribeBankTransfer({
      userId: "usr_ps_errors", email: "ada@example.com", name: "Ada Lovelace", phone: "08031234567", credit: 2000, charge: 2000, productId: "",
    });
    assert.match(missing.error, /Nigerian phone number/i);
    assert.equal(missing.error.includes("format is invalid"), false);
    assert.equal(missing.account, "");
    const sql = await getSql();
    const row = await sql.query<{ status: string; detail: string }>("select status, detail from shop_deposits where reference = $1", [missing.reference]);
    assert.equal(row[0]?.status, "failed");
    assert.match(row[0]?.detail || "", /HTTP 400/);
    assert.match(row[0]?.detail || "", /phone format is invalid/i);
    assert.equal(await balance("usr_ps_errors"), 0);
  } finally {
    setPayscribeFetcher(null);
  }
});

test("a non-JSON rejection is stored as sanitized text and does not invent an account", async () => {
  useSandbox();
  await seed("usr_ps_html");
  setPayscribeFetcher(async () => new Response("<html><body>Bad Request</body></html>", { status: 400, headers: { "Content-Type": "text/html" } }));
  try {
    const missing = await createPayscribeBankTransfer({
      userId: "usr_ps_html", email: "ada@example.com", name: "Ada Lovelace", phone: "08031234567", credit: 2000, charge: 2000, productId: "",
    });
    assert.match(missing.error, /bank account could not be created/i);
    assert.equal(missing.account, "");
    const sql = await getSql();
    const row = await sql.query<{ detail: string }>("select detail from shop_deposits where reference = $1", [missing.reference]);
    assert.match(row[0]?.detail || "", /HTTP 400/);
    assert.match(row[0]?.detail || "", /Bad Request/);
    assert.equal(await balance("usr_ps_html"), 0);
  } finally {
    setPayscribeFetcher(null);
  }
});

test("an IP allowlist refusal is stored for an admin and is not shown as a bank account", async () => {
  useSandbox();
  await seed("usr_ps_ip");
  setPayscribeFetcher(async () => new Response(JSON.stringify({
    status: false,
    description: "Your server IP address (1.2.3.4) is not whitelisted",
    status_code: 403,
  }), { status: 403 }));
  try {
    const missing = await createPayscribeBankTransfer({
      userId: "usr_ps_ip", email: "ada@example.com", name: "Ada Lovelace", phone: "08031234567", credit: 2000, charge: 2000, productId: "",
    });
    assert.match(missing.error, /bank account could not be created/i);
    assert.equal(missing.error.includes("1.2.3.4"), false);
    assert.equal(missing.error.includes("whitelisted"), false);
    assert.equal(missing.account, "");
    const sql = await getSql();
    const row = await sql.query<{ status: string; detail: string; transfer_account: string }>(
      "select status, detail, transfer_account from shop_deposits where reference = $1",
      [missing.reference],
    );
    assert.equal(row[0]?.status, "failed");
    assert.equal(row[0]?.transfer_account, "");
    assert.match(row[0]?.detail || "", /HTTP 403/);
    assert.match(row[0]?.detail || "", /not whitelisted/);
    assert.match(row[0]?.detail || "", /Checked /);
    assert.equal(await balance("usr_ps_ip"), 0);
  } finally {
    setPayscribeFetcher(null);
  }
});

test("official flat account_number is stored and does not credit the wallet", async () => {
  useSandbox();
  await seed("usr_ps_flat");
  setPayscribeFetcher(async () => new Response(JSON.stringify({
    status: true,
    status_code: 200,
    message: { details: { account_number: "0987654321", customer: { id: "cus_456", name: "John Doe" } } },
  }), { status: 200 }));
  try {
    const opened = await createPayscribeBankTransfer({
      userId: "usr_ps_flat", email: "ada@example.com", name: "Ada Lovelace", phone: "08031234567", credit: 2000, charge: 2000, productId: "",
    });
    assert.equal(opened.error, "");
    assert.equal(opened.account, "0987654321");
    assert.equal(opened.bank, "");
    assert.equal(await balance("usr_ps_flat"), 0);
    const sql = await getSql();
    const row = await sql.query<{ status: string; transfer_account: string; transfer_bank: string }>(
      "select status, transfer_account, transfer_bank from shop_deposits where reference = $1",
      [opened.reference],
    );
    assert.equal(row[0]?.status, "awaiting");
    assert.equal(row[0]?.transfer_account, "0987654321");
    assert.equal(row[0]?.transfer_bank, "");
  } finally {
    setPayscribeFetcher(null);
  }
});

test("requery credits once and refuses pending, missing amount, wrong amount, currency, customer, and reference", async () => {
  useSandbox();
  await seed("usr_ps_verify");
  const sql = await getSql();
  const reference = "ps_aaaaaaaaaaaaaaaaaaaaaaaa";
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, currency, payment_type)
     values ($1, 'usr_ps_verify', 2000, 2000, 'awaiting', 'payscribe', 'NGN', 'checkout')`,
    [reference],
  );
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, paystack_status, paystack_amount, currency)
     values ('vl_ps_hist', 'usr_ps_verify', 900, 900, 'credited', 'paystack', 'success', 900, 'NGN')
     on conflict (reference) do nothing`,
  );
  setPayscribeFetcher(async () => new Response(JSON.stringify(paidBody(reference, 2000)), { status: 201 }));
  try {
    const held = await verifyAndSettlePayscribe(reference);
    assert.equal(held.applied, false);
    assert.equal(held.phase, "pending");
    setPayscribeFetcher(async () => new Response(JSON.stringify({ status: true, data: { status: "success", currency: "NGN", ref: reference, trans_id: "txn_bare" } }), { status: 200 }));
    const bare = await verifyAndSettlePayscribe(reference);
    assert.equal(bare.phase, "review");
    assert.equal(await balance("usr_ps_verify"), 0);
    const wrongs: SafePayscribeTx[] = [
      tx(reference, 100),
      tx(reference, 2000, { currency: "USD" }),
      tx(reference, 2000, { email: "other@example.com" }),
      tx(reference, 2000, { reference: "ps_bbbbbbbbbbbbbbbbbbbbbbbb" }),
    ];
    for (const item of wrongs) {
      const settled = await settlePayscribeDeposit(reference, item);
      assert.equal(settled.applied, false);
      assert.notEqual(settled.phase, "credited");
    }
    const good = await settlePayscribeDeposit(reference, tx(reference, 2000));
    assert.equal(good.applied, true);
    const again = await settlePayscribeDeposit(reference, tx(reference, 2000));
    assert.equal(again.applied, false);
    assert.equal(await balance("usr_ps_verify"), 2000);
    assert.deepEqual(await ledger("usr_ps_verify"), [{ ref: `payscribe:${reference}`, amount: 2000 }]);
    const historical = await sql.query<{ status: string; paystack_amount: number }>("select status, paystack_amount from shop_deposits where reference = 'vl_ps_hist'");
    assert.equal(historical[0]?.status, "credited");
    assert.equal(Number(historical[0]?.paystack_amount), 900);
    let calls = 0;
    setPayscribeFetcher(async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    });
    const foreign = await verifyAndSettlePayscribe("fw_aaaaaaaaaaaaaaaaaaaaaaaa");
    assert.equal(foreign.applied, false);
    assert.equal(calls, 0);
  } finally {
    setPayscribeFetcher(null);
  }
});

test("webhook replay does not double-credit and an unsigned webhook is rejected", async () => {
  useSandbox();
  await seed("usr_ps_hook");
  const reference = "ps_cccccccccccccccccccccccc";
  const sql = await getSql();
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, currency)
     values ($1, 'usr_ps_hook', 4000, 4000, 'awaiting', 'payscribe', 'NGN')`,
    [reference],
  );
  const raw = JSON.stringify({ event_type: "accounts.payment.status", ref: reference, trans_id: "txn_hook" });
  const signature = createHmac("sha256", SECRET).update(raw).digest("hex");
  setPayscribeFetcher(async (url) => {
    assert.match(url, /sandbox\.payscribe\.ng/);
    assert.match(url, /trans_id=/);
    return new Response(JSON.stringify(paidBody(reference, 4000, { trans_id: "txn_hook" })), { status: 200 });
  });
  try {
    const unsigned = await acceptPayscribeWebhook(raw, null);
    assert.equal(unsigned.http, 401);
    assert.equal(await balance("usr_ps_hook"), 0);
    const first = await acceptPayscribeWebhook(raw, signature);
    assert.equal(first.phase, "credited");
    assert.equal(first.applied, true);
    const replay = await acceptPayscribeWebhook(raw, signature);
    assert.equal(replay.applied, false);
    assert.equal(await balance("usr_ps_hook"), 4000);
    assert.equal((await ledger("usr_ps_hook")).length, 1);
    const other = JSON.stringify({ event_type: "accounts.other", ref: reference });
    const ignored = await acceptPayscribeWebhook(other, createHmac("sha256", SECRET).update(other).digest("hex"));
    assert.equal(ignored.http, 200);
    assert.equal(await balance("usr_ps_hook"), 4000);
  } finally {
    setPayscribeFetcher(null);
  }
});

test("recovery credits a pending deposit once and a second pass does not", async () => {
  useSandbox();
  await seed("usr_ps_recover");
  const reference = "ps_dddddddddddddddddddddddd";
  const sql = await getSql();
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, currency, payment_type)
     values ($1, 'usr_ps_recover', 1500, 1500, 'awaiting', 'payscribe', 'NGN', 'banktransfer')`,
    [reference],
  );
  await sql.query(
    `update shop_deposits set last_recover_at = now()
     where provider = 'payscribe' and reference <> $1 and status in ('awaiting', 'pending_credit', 'needs_reconciliation')`,
    [reference],
  );
  let hits = 0;
  setPayscribeFetcher(async (url) => {
    hits += 1;
    assert.equal(new URL(url).searchParams.get("trans_id"), reference);
    return new Response(JSON.stringify(paidBody(reference, 1500)), { status: 200 });
  });
  try {
    const first = await recoverPayscribeDeposits();
    assert.equal(first.credited, 1);
    assert.equal(hits, 1);
    const second = await recoverPayscribeDeposits();
    assert.equal(second.checked, 0);
    assert.equal(hits, 1);
    assert.equal(await balance("usr_ps_recover"), 1500);
  } finally {
    setPayscribeFetcher(null);
  }
});

test("concurrent confirmation credits the wallet once", async () => {
  useSandbox();
  await seed("usr_ps_race");
  const reference = "ps_222222222222222222222222";
  const sql = await getSql();
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, currency)
     values ($1, 'usr_ps_race', 800, 800, 'awaiting', 'payscribe', 'NGN')`,
    [reference],
  );
  const [left, right] = await Promise.all([
    settlePayscribeDeposit(reference, tx(reference, 800)),
    settlePayscribeDeposit(reference, tx(reference, 800)),
  ]);
  assert.equal(Number(left.applied) + Number(right.applied), 1);
  assert.equal(await balance("usr_ps_race"), 800);
  assert.equal((await ledger("usr_ps_race")).length, 1);
});

test("the same Payscribe transaction cannot credit a second deposit", async () => {
  useSandbox();
  await seed("usr_ps_dup");
  const firstRef = "ps_eeeeeeeeeeeeeeeeeeeeeeee";
  const secondRef = "ps_ffffffffffffffffffffffff";
  const sql = await getSql();
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, currency)
     values ($1, 'usr_ps_dup', 1000, 1000, 'awaiting', 'payscribe', 'NGN'), ($2, 'usr_ps_dup', 1000, 1000, 'awaiting', 'payscribe', 'NGN')`,
    [firstRef, secondRef],
  );
  const first = await settlePayscribeDeposit(firstRef, tx(firstRef, 1000, { id: "txn_shared" }));
  assert.equal(first.applied, true);
  const second = await settlePayscribeDeposit(secondRef, tx(secondRef, 1000, { id: "txn_shared" }));
  assert.equal(second.applied, false);
  assert.equal(second.phase, "review");
  assert.equal(await balance("usr_ps_dup"), 1000);
});

test("a cancelled deposit is credited once if a later exact verify succeeds", async () => {
  useSandbox();
  await seed("usr_ps_late");
  const reference = "ps_111111111111111111111111";
  const sql = await getSql();
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, status, provider, currency, payment_type)
     values ($1, 'usr_ps_late', 1200, 1200, 'cancelled', 'payscribe', 'NGN', 'banktransfer')`,
    [reference],
  );
  setPayscribeFetcher(async () => new Response(JSON.stringify({ status: false }), { status: 404 }));
  try {
    const missing = await verifyAndSettlePayscribe(reference);
    assert.equal(missing.phase, "cancelled");
    assert.equal(missing.applied, false);
    const paid = await settlePayscribeDeposit(reference, tx(reference, 1200));
    assert.equal(paid.applied, true);
    assert.equal(await balance("usr_ps_late"), 1200);
  } finally {
    setPayscribeFetcher(null);
  }
});

test("an errors-only body is kept for the admin even when Payscribe omits status", async () => {
  useSandbox();
  await seed("usr_ps_bare");
  setPayscribeFetcher(async () => new Response(JSON.stringify({
    errors: { "customer.phone": ["The phone format is invalid."] },
  }), { status: 400, headers: { "Content-Type": "application/json" } }));
  try {
    const missing = await createPayscribeBankTransfer({
      userId: "usr_ps_bare", email: "ada@example.com", name: "Ada Lovelace", phone: "08031234567", credit: 2000, charge: 2000, productId: "",
    });
    assert.match(missing.error, /Nigerian phone number/i);
    assert.equal(missing.error.includes("format is invalid"), false);
    assert.equal(missing.account, "");
    const sql = await getSql();
    const row = await sql.query<{ status: string; detail: string }>("select status, detail from shop_deposits where reference = $1", [missing.reference]);
    assert.equal(row[0]?.status, "failed");
    assert.match(row[0]?.detail || "", /^customer\.phone: The phone format is invalid\./);
    assert.match(row[0]?.detail || "", /HTTP 400/);
    const desk = await listPayscribePayments(missing.reference, "failed");
    const shown = desk.rows.find((item) => item.reference === missing.reference)?.detail || "";
    assert.match(shown, /phone format is invalid/i);
    assert.equal(await balance("usr_ps_bare"), 0);
  } finally {
    setPayscribeFetcher(null);
  }
});

test("a transfer above the documented ₦1,000,000 maximum never calls Payscribe", async () => {
  useSandbox();
  await seed("usr_ps_max");
  let calls = 0;
  setPayscribeFetcher(async () => {
    calls += 1;
    return new Response("{}", { status: 500 });
  });
  try {
    const rejected = await createPayscribeBankTransfer({
      userId: "usr_ps_max", email: "ada@example.com", name: "Ada Lovelace", phone: "08031234567", credit: 500000, charge: 1000001, productId: "",
    });
    assert.match(rejected.error, /1,000,000/);
    assert.match(rejected.error, /not charged/i);
    assert.equal(rejected.reference, "");
    assert.equal(calls, 0);
    const sql = await getSql();
    const rows = await sql.query("select reference from shop_deposits where user_id = 'usr_ps_max'");
    assert.equal(rows.length, 0);
    assert.equal(await balance("usr_ps_max"), 0);
  } finally {
    setPayscribeFetcher(null);
  }
});

test("a second click reuses the open deposit and does not create another Payscribe account", async () => {
  useSandbox();
  await seed("usr_ps_double");
  let calls = 0;
  setPayscribeFetcher(async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 40));
    return new Response(JSON.stringify({
      status: true,
      data: { details: { account: { account_number: "0123456789", bank_name: "Mock Bank", account_name: "VERILOGS" }, expiry_date: "2027-06-20 01:00:00" } },
    }), { status: 200 });
  });
  const input = {
    userId: "usr_ps_double", email: "ada@example.com", name: "Ada Lovelace", phone: "08031234567", credit: 2000, charge: 2000, productId: "",
  };
  try {
    const [first, second] = await Promise.all([
      createPayscribeBankTransfer(input),
      createPayscribeBankTransfer(input),
    ]);
    assert.equal(calls, 1);
    assert.equal(first.reference, second.reference);
    const opened = first.account ? first : second;
    assert.equal(opened.account, "0123456789");
    const again = await createPayscribeBankTransfer(input);
    assert.equal(again.reference, opened.reference);
    assert.equal(again.account, "0123456789");
    assert.equal(again.error, "");
    assert.equal(calls, 1);
    const sql = await getSql();
    const rows = await sql.query("select reference from shop_deposits where user_id = 'usr_ps_double' and provider = 'payscribe'");
    assert.equal(rows.length, 1);
    assert.equal(await balance("usr_ps_double"), 0);
  } finally {
    setPayscribeFetcher(null);
  }
});
