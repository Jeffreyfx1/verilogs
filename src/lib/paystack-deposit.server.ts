import { getSql } from "@/lib/db";
import { uid } from "@/lib/money";
import { creditBalance } from "@/lib/shop-wallet.server";
import {
  decideDeposit,
  lagosWindow,
  readPaystackMeta,
  resolveDepositAccount,
  walletCreditFromCharge,
  type DepositStatus,
  type LedgerHit,
} from "@/lib/paystack-deposit";

export type VerifiedPaystack = {
  reference: string;
  status: "success" | "failed" | "pending";
  charged: number;
  currency: string;
  email: string;
  paidAt: string;
  metadataUserId: string;
  metadataCredit: number;
  productId: string;
};

export type DepositView = {
  reference: string;
  userId: string;
  email: string;
  credit: number;
  charge: number;
  status: DepositStatus;
  paystackStatus: string;
  paystackAmount: number;
  ledgerRef: string;
  manualRef: string;
  detail: string;
  productId: string;
  paidAt: string;
  updatedAt: string;
  lastVerifyAt: string;
  lastRecoverAt: string;
  provider: string;
  customerName: string;
  gatewayTxId: string;
  gatewayRef: string;
  gatewayStatus: string;
  paymentType: string;
  currency: string;
  verifiedAmount: number;
  webhookStatus: string;
  webhookAt: string;
  purchaseStatus: string;
  orderId: string;
  balance: number;
  ledgerTotal: number;
  ledgerAgrees: boolean;
  lastAudit: string;
};

type DepositRow = {
  reference: string;
  user_id: string;
  credit: number;
  charge: number;
  product_id: string;
  status: string;
  paystack_status: string;
  paystack_amount: number;
  ledger_ref: string;
  manual_ref: string;
  detail: string;
  paid_at: string | Date | null;
  updated_at: string | Date | null;
  last_verify_at?: string | Date | null;
  last_recover_at?: string | Date | null;
  provider?: string;
  gateway_tx_id?: string;
  gateway_ref?: string;
  gateway_status?: string;
  payment_type?: string;
  currency?: string;
  verified_amount?: number;
};

function stamp(value: string | Date | null | undefined) {
  if (!value) return "";
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : String(value);
}

async function readAccounts() {
  const sql = await getSql();
  return sql.query<{ id: string; email: string; role: string; name: string }>(
    `select person->>'id' as id, coalesce(person->>'email', '') as email, coalesce(person->>'role', '') as role, coalesce(person->>'name', '') as name
     from shop_state, jsonb_array_elements(coalesce(doc::jsonb->'users', '[]'::jsonb)) person
     where id = 'main'`,
  );
}

export async function recordDepositIntent(input: { reference: string; userId: string; credit: number; charge: number; productId: string }) {
  const sql = await getSql();
  await sql.query(
    `insert into shop_deposits (reference, user_id, credit, charge, product_id, status, detail)
     values ($1, $2, $3, $4, $5, 'awaiting', '')
     on conflict (reference) do nothing`,
    [input.reference, input.userId, Math.round(input.credit), Math.round(input.charge), input.productId || ""],
  );
}

export async function markDepositFailed(reference: string, detail: string) {
  const sql = await getSql();
  await sql.query(
    `update shop_deposits set status = 'failed', detail = $2, updated_at = now()
     where reference = $1 and status = 'awaiting'`,
    [reference, detail.slice(0, 240)],
  );
}

async function saveDeposit(input: {
  reference: string;
  userId: string;
  credit: number;
  charge: number;
  productId: string;
  status: DepositStatus;
  paystackStatus: string;
  paystackAmount: number;
  ledgerRef: string;
  manualRef: string;
  detail: string;
  paidAt: string;
}) {
  const sql = await getSql();
  await sql.query(
    `insert into shop_deposits (
       reference, user_id, credit, charge, product_id, status, paystack_status, paystack_amount, ledger_ref, manual_ref, detail, paid_at, last_verify_at, updated_at
     ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now(), now())
     on conflict (reference) do update set
       user_id = case when excluded.user_id <> '' then excluded.user_id else shop_deposits.user_id end,
       credit = case when excluded.credit > 0 then excluded.credit else shop_deposits.credit end,
       charge = case when excluded.charge > 0 then excluded.charge else shop_deposits.charge end,
       product_id = case when excluded.product_id <> '' then excluded.product_id else shop_deposits.product_id end,
       status = excluded.status,
       paystack_status = excluded.paystack_status,
       paystack_amount = excluded.paystack_amount,
       ledger_ref = case when excluded.ledger_ref <> '' then excluded.ledger_ref else shop_deposits.ledger_ref end,
       manual_ref = case when excluded.manual_ref <> '' then excluded.manual_ref else shop_deposits.manual_ref end,
       detail = excluded.detail,
       paid_at = coalesce(excluded.paid_at, shop_deposits.paid_at),
       last_verify_at = now(),
       updated_at = now()
     where shop_deposits.status <> 'credited' or excluded.status = 'credited'`,
    [
      input.reference,
      input.userId,
      Math.round(input.credit),
      Math.round(input.charge),
      input.productId || "",
      input.status,
      input.paystackStatus,
      Math.round(input.paystackAmount),
      input.ledgerRef,
      input.manualRef,
      input.detail.slice(0, 240),
      input.paidAt || null,
    ],
  );
}

export async function settlePaystackDeposit(input: { verified: VerifiedPaystack; force?: boolean; acceptManual?: boolean }) {
  const verified = input.verified;
  const reference = String(verified.reference || "").trim();
  const empty = { status: "needs_reconciliation" as DepositStatus, userId: "", amount: 0, applied: false, manualRef: "", productId: "", balance: 0, error: "Missing payment reference." };
  if (!reference) return empty;
  const sql = await getSql();
  const existingRows = await sql.query<DepositRow>("select * from shop_deposits where reference = $1", [reference]);
  const existing = existingRows[0];
  if (existing?.status === "credited") {
    const payRef = `paystack:${reference}`;
    const prior = await sql.query<{ ref: string }>("select ref from shop_ledger where ref = $1", [payRef]);
    if (!input.force || prior[0]) {
      const balanceRows = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = $1", [existing.user_id]);
      return {
        status: "credited" as DepositStatus,
        userId: existing.user_id,
        amount: Number(existing.credit) || 0,
        applied: false,
        manualRef: existing.manual_ref || "",
        productId: existing.product_id || "",
        balance: Number(balanceRows[0]?.balance) || 0,
        error: "",
      };
    }
  }
  if (verified.status !== "success") {
    const status: DepositStatus = verified.status === "failed" ? "failed" : "awaiting";
    await saveDeposit({
      reference,
      userId: existing?.user_id || "",
      credit: Number(existing?.credit) || 0,
      charge: Number(existing?.charge) || 0,
      productId: existing?.product_id || "",
      status,
      paystackStatus: verified.status,
      paystackAmount: verified.charged,
      ledgerRef: "",
      manualRef: "",
      detail: verified.status === "failed" ? "Paystack did not confirm this payment." : "Waiting for Paystack to confirm the payment.",
      paidAt: "",
    });
    return { ...empty, status, error: verified.status === "failed" ? "Paystack has not confirmed this payment." : "Paystack has not confirmed this payment yet." };
  }
  if (verified.currency !== "NGN") {
    await saveDeposit({
      reference,
      userId: existing?.user_id || "",
      credit: Number(existing?.credit) || 0,
      charge: Number(existing?.charge) || verified.charged,
      productId: existing?.product_id || verified.productId,
      status: "needs_reconciliation",
      paystackStatus: "success",
      paystackAmount: verified.charged,
      ledgerRef: "",
      manualRef: "",
      detail: "Only a naira payment can fund the wallet.",
      paidAt: verified.paidAt,
    });
    return { ...empty, error: "Only a naira payment can fund the wallet." };
  }
  const accounts = await readAccounts();
  const resolved = resolveDepositAccount({
    metadataUserId: verified.metadataUserId,
    customerEmail: verified.email,
    storedUserId: existing?.user_id || "",
    users: accounts,
  });
  if ("error" in resolved) {
    await saveDeposit({
      reference,
      userId: existing?.user_id || "",
      credit: Number(existing?.credit) || verified.metadataCredit,
      charge: Number(existing?.charge) || verified.charged,
      productId: existing?.product_id || verified.productId,
      status: "needs_reconciliation",
      paystackStatus: "success",
      paystackAmount: verified.charged,
      ledgerRef: "",
      manualRef: "",
      detail: resolved.error,
      paidAt: verified.paidAt,
    });
    return { ...empty, error: resolved.error };
  }
  const emailNote = resolved.emailNote || "";
  const noted = (detail: string) => (emailNote ? `${detail} ${emailNote}` : detail);
  const requested = Number(existing?.credit) > 0 ? Number(existing?.credit) : verified.metadataCredit;
  const priced = walletCreditFromCharge(verified.charged, requested);
  if ("error" in priced) {
    await saveDeposit({
      reference,
      userId: resolved.userId,
      credit: requested,
      charge: verified.charged,
      productId: existing?.product_id || verified.productId,
      status: "needs_reconciliation",
      paystackStatus: "success",
      paystackAmount: verified.charged,
      ledgerRef: "",
      manualRef: "",
      detail: priced.error,
      paidAt: verified.paidAt,
    });
    return { ...empty, userId: resolved.userId, error: priced.error };
  }
  const amount = priced.amount;
  const productId = existing?.product_id || verified.productId || "";
  await saveDeposit({
    reference,
    userId: resolved.userId,
    credit: amount,
    charge: Number(existing?.charge) || verified.charged,
    productId,
    status: "pending_credit",
    paystackStatus: "success",
    paystackAmount: verified.charged,
    ledgerRef: "",
    manualRef: "",
    detail: noted("Paystack confirmed the payment. Wallet credit is in progress."),
    paidAt: verified.paidAt,
  });
  const ledger = await sql.query<{ ref: string; amount: number; kind: string; created_at: string | Date; note: string }>(
    "select ref, amount, kind, created_at, note from shop_ledger where user_id = $1 and ref <> ''",
    [resolved.userId],
  );
  const hits: LedgerHit[] = ledger.map((row) => ({ ref: row.ref, amount: Number(row.amount) || 0, kind: row.kind, createdAt: stamp(row.created_at), note: row.note || "" }));
  if (input.acceptManual) {
    const payRef = `paystack:${reference}`;
    if (hits.some((row) => row.ref === payRef)) {
      await saveDeposit({
        reference, userId: resolved.userId, credit: amount, charge: verified.charged, productId,
        status: "credited", paystackStatus: "success", paystackAmount: verified.charged,
        ledgerRef: payRef, manualRef: "", detail: "Already credited from this Paystack reference.", paidAt: verified.paidAt,
      });
      const balanceRows = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = $1", [resolved.userId]);
      return { status: "credited" as DepositStatus, userId: resolved.userId, amount, applied: false, manualRef: "", productId, balance: Number(balanceRows[0]?.balance) || 0, error: "" };
    }
    const manual = hits.filter((row) => row.kind === "topup" && row.ref.startsWith("adjust:") && Math.round(row.amount) === amount);
    if (!manual.length) {
      const balanceRows = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = $1", [resolved.userId]);
      await saveDeposit({
        reference, userId: resolved.userId, credit: amount, charge: verified.charged, productId,
        status: "needs_reconciliation", paystackStatus: "success", paystackAmount: verified.charged,
        ledgerRef: "", manualRef: "", detail: "No manual credit of this amount was found, so the wallet was not changed.", paidAt: verified.paidAt,
      });
      return { status: "needs_reconciliation" as DepositStatus, userId: resolved.userId, amount, applied: false, manualRef: "", productId, balance: Number(balanceRows[0]?.balance) || 0, error: "No manual credit of this amount was found, so the wallet was not changed." };
    }
    await saveDeposit({
      reference, userId: resolved.userId, credit: amount, charge: verified.charged, productId,
      status: "credited", paystackStatus: "success", paystackAmount: verified.charged,
      ledgerRef: "", manualRef: manual[0].ref, detail: "Admin confirmed the existing manual credit. Paystack was not applied again.", paidAt: verified.paidAt,
    });
    const balanceRows = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = $1", [resolved.userId]);
    return { status: "credited" as DepositStatus, userId: resolved.userId, amount, applied: false, manualRef: manual[0].ref, productId, balance: Number(balanceRows[0]?.balance) || 0, error: "" };
  }
  const decision = decideDeposit({
    reference,
    amount,
    paidAt: verified.paidAt,
    ledger: hits,
    force: input.force,
    linkedManualRef: input.force ? "" : (existing?.manual_ref || ""),
  });
  if (decision.action === "reconcile") {
    await saveDeposit({
      reference, userId: resolved.userId, credit: amount, charge: verified.charged, productId,
      status: "needs_reconciliation", paystackStatus: "success", paystackAmount: verified.charged,
      ledgerRef: "", manualRef: "", detail: decision.reason, paidAt: verified.paidAt,
    });
    return { status: "needs_reconciliation" as DepositStatus, userId: resolved.userId, amount, applied: false, manualRef: "", productId, balance: 0, error: decision.reason };
  }
  if (decision.action === "link_manual" || decision.action === "already") {
    const manualRef = decision.action === "link_manual" ? decision.manualRef : "";
    const ledgerRef = decision.action === "already" ? decision.ledgerRef : "";
    const detail = decision.action === "link_manual"
      ? "Paystack confirmed this payment. The wallet already has the manual credit, so it was not added again."
      : "Already credited from this Paystack reference.";
    await saveDeposit({
      reference, userId: resolved.userId, credit: amount, charge: verified.charged, productId,
      status: "credited", paystackStatus: "success", paystackAmount: verified.charged,
      ledgerRef, manualRef, detail, paidAt: verified.paidAt,
    });
    const balanceRows = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = $1", [resolved.userId]);
    return { status: "credited" as DepositStatus, userId: resolved.userId, amount, applied: false, manualRef, productId, balance: Number(balanceRows[0]?.balance) || 0, error: "" };
  }
  const moved = await creditBalance(resolved.userId, amount, `paystack:${reference}`, `Paystack · ${reference}`, "topup").catch(() => null);
  if (!moved) {
    await saveDeposit({
      reference, userId: resolved.userId, credit: amount, charge: verified.charged, productId,
      status: "pending_credit", paystackStatus: "success", paystackAmount: verified.charged,
      ledgerRef: "", manualRef: "", detail: "Wallet credit did not finish. It will be retried. The reference was not credited twice.", paidAt: verified.paidAt,
    });
    return { status: "pending_credit" as DepositStatus, userId: resolved.userId, amount, applied: false, manualRef: "", productId, balance: 0, error: "Wallet credit did not finish. It will be retried." };
  }
  if (!moved.applied && moved.ok) {
    await saveDeposit({
      reference, userId: resolved.userId, credit: amount, charge: verified.charged, productId,
      status: "credited", paystackStatus: "success", paystackAmount: verified.charged,
      ledgerRef: `paystack:${reference}`, manualRef: "", detail: "Already credited from this Paystack reference.", paidAt: verified.paidAt,
    });
    return { status: "credited" as DepositStatus, userId: resolved.userId, amount, applied: false, manualRef: "", productId, balance: moved.balance, error: "" };
  }
  if (!moved.ok) {
    await saveDeposit({
      reference, userId: resolved.userId, credit: amount, charge: verified.charged, productId,
      status: "needs_reconciliation", paystackStatus: "success", paystackAmount: verified.charged,
      ledgerRef: "", manualRef: "", detail: "Wallet credit did not apply. It can be retried.", paidAt: verified.paidAt,
    });
    return { status: "needs_reconciliation" as DepositStatus, userId: resolved.userId, amount, applied: false, manualRef: "", productId, balance: moved.balance, error: "Wallet credit did not apply. It can be retried." };
  }
  await saveDeposit({
    reference, userId: resolved.userId, credit: amount, charge: verified.charged, productId,
    status: "credited", paystackStatus: "success", paystackAmount: verified.charged,
    ledgerRef: `paystack:${reference}`, manualRef: "", detail: noted("Paystack confirmed the payment and the wallet was credited."), paidAt: verified.paidAt,
  });
  return { status: "credited" as DepositStatus, userId: resolved.userId, amount, applied: true, manualRef: "", productId, balance: moved.balance, error: "" };
}

export async function verifyPaystack(reference: string): Promise<{ ok: true; verified: VerifiedPaystack } | { ok: false; state: "pending" | "failed" | "unavailable"; message: string }> {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) return { ok: false, state: "unavailable", message: "This older Paystack deposit was not checked. The historical Paystack secret is not set, so the wallet was not changed." };
  let res: Response;
  try {
    res = await fetch("https://api.paystack.co/transaction/verify/" + encodeURIComponent(reference), {
      headers: { Authorization: `Bearer ${secret}` },
    });
  } catch {
    return { ok: false, state: "unavailable", message: "Paystack could not be reached." };
  }
  const body = (await res.json().catch(() => null)) as {
    status?: boolean;
    message?: string;
    data?: {
      status?: string;
      currency?: string;
      amount?: number;
      paid_at?: string;
      reference?: string;
      customer?: { email?: string };
      metadata?: unknown;
    };
  } | null;
  if (!res.ok || !body) return { ok: false, state: "unavailable", message: "Paystack could not be verified." };
  const status = String(body.data?.status || "").toLowerCase();
  const meta = readPaystackMeta(body.data?.metadata);
  const charged = Math.round(Number(body.data?.amount || 0) / 100);
  const verified: VerifiedPaystack = {
    reference: String(body.data?.reference || reference),
    status: status === "success" ? "success" : status === "failed" || status === "abandoned" || status === "reversed" ? "failed" : "pending",
    charged,
    currency: String(body.data?.currency || "").toUpperCase(),
    email: String(body.data?.customer?.email || ""),
    paidAt: String(body.data?.paid_at || ""),
    metadataUserId: meta.userId,
    metadataCredit: meta.credit,
    productId: meta.productId,
  };
  if (!body.status) return { ok: false, state: "unavailable", message: body.message || "Paystack could not be verified." };
  return { ok: true, verified };
}

export async function listOpenDepositReferences() {
  return listRecoverableDepositReferences();
}

export async function listRecoverableDepositReferences() {
  const sql = await getSql();
  const rows = await sql.query<{ reference: string }>(
    `select reference from shop_deposits
     where coalesce(provider, 'paystack') = 'paystack'
       and (status in ('awaiting', 'pending_credit')
        or (status = 'needs_reconciliation' and manual_ref = '' and ledger_ref = ''))
     order by updated_at asc
     limit 20`,
  );
  return rows.map((row) => row.reference);
}

export async function recoverUncreditedDeposits(verify: (reference: string) => Promise<{ ok: true; verified: VerifiedPaystack } | { ok: false; state: string; message: string }>) {
  const sql = await getSql();
  const refs = await listRecoverableDepositReferences();
  let credited = 0;
  let held = 0;
  const heldRefs: string[] = [];
  for (const reference of refs) {
    await sql.query("update shop_deposits set last_recover_at = now() where reference = $1", [reference]);
    let checked: { ok: true; verified: VerifiedPaystack } | { ok: false; state: string; message: string };
    try {
      checked = await verify(reference);
    } catch {
      continue;
    }
    if (!checked.ok) {
      if (checked.state === "failed") {
        await settlePaystackDeposit({
          verified: {
            reference,
            status: "failed",
            charged: 0,
            currency: "NGN",
            email: "",
            paidAt: "",
            metadataUserId: "",
            metadataCredit: 0,
            productId: "",
          },
        });
      } else {
        const reason = (checked.message || "Paystack could not be verified.").slice(0, 240);
        await sql.query(
          "update shop_deposits set detail = $2, last_verify_at = now(), updated_at = now() where reference = $1 and status <> 'credited'",
          [reference, reason],
        );
      }
      continue;
    }
    if (checked.verified.status !== "success") continue;
    const settled = await settlePaystackDeposit({ verified: checked.verified });
    if (settled.applied) credited += 1;
    else if (settled.status === "needs_reconciliation") {
      held += 1;
      heldRefs.push(reference);
    }
  }
  return { checked: refs.length, credited, held, heldRefs };
}

export async function listDeposits() {
  const sql = await getSql();
  const [rows, accounts, hooks, purchases, balances, ledgerSums, audits] = await Promise.all([
    sql.query<DepositRow>("select * from shop_deposits order by updated_at desc limit 80"),
    readAccounts(),
    sql.query<{ event_key: string; status: string; created_at: string }>(
      "select event_key, status, created_at from shop_webhook_events where provider in ('paystack', 'flutterwave', 'payscribe') order by created_at desc limit 200",
    ),
    sql.query<{ key: string; status: string; order_id: string }>(
      "select key, status, order_id from shop_idempotency where key like 'paystack:%' or key like 'flutterwave:%' or key like 'payscribe:%' order by created_at desc limit 200",
    ),
    sql.query<{ user_id: string; balance: number }>("select user_id, balance from shop_balances"),
    sql.query<{ user_id: string; total: number }>("select user_id, coalesce(sum(amount), 0)::int as total from shop_ledger group by user_id"),
    sql.query<{ admin_id: string; target: string; created_at: string }>(
      "select admin_id, target, created_at from shop_admin_log where action in ('paystack.reconcile', 'flutterwave.reconcile', 'payscribe.reconcile') order by created_at desc limit 200",
    ),
  ]);
  const balanceOf = new Map(balances.map((row) => [row.user_id, Number(row.balance) || 0]));
  const ledgerOf = new Map(ledgerSums.map((row) => [row.user_id, Number(row.total) || 0]));
  return rows.map((row): DepositView => {
    const hook = hooks.find((item) => item.event_key === row.reference);
    const purchase = purchases.find((item) => item.key === `paystack:${row.reference}` || item.key === `flutterwave:${row.reference}` || item.key === `payscribe:${row.reference}`);
    const audit = audits.find((item) => item.target === row.reference || item.target.startsWith(`${row.reference} `));
    const balance = balanceOf.get(row.user_id) || 0;
    const ledgerTotal = ledgerOf.get(row.user_id) || 0;
    return {
      reference: row.reference,
      userId: row.user_id,
      email: accounts.find((item) => item.id === row.user_id)?.email || "",
      customerName: accounts.find((item) => item.id === row.user_id)?.name || "",
      provider: row.provider || "paystack",
      gatewayTxId: row.gateway_tx_id || "",
      gatewayRef: row.gateway_ref || "",
      gatewayStatus: row.gateway_status || "",
      paymentType: row.payment_type || "",
      currency: row.currency || "NGN",
      verifiedAmount: Number(row.verified_amount) || 0,
      credit: Number(row.credit) || 0,
      charge: Number(row.charge) || 0,
      status: (row.status in { awaiting: 1, pending_credit: 1, credited: 1, failed: 1, needs_reconciliation: 1 } ? row.status : "needs_reconciliation") as DepositStatus,
      paystackStatus: row.paystack_status || "",
      paystackAmount: Number(row.paystack_amount) || 0,
      ledgerRef: row.ledger_ref || "",
      manualRef: row.manual_ref || "",
      detail: row.detail || "",
      productId: row.product_id || "",
      paidAt: stamp(row.paid_at),
      updatedAt: stamp(row.updated_at),
      lastVerifyAt: stamp(row.last_verify_at),
      lastRecoverAt: stamp(row.last_recover_at),
      webhookStatus: hook?.status || "",
      webhookAt: stamp(hook?.created_at),
      purchaseStatus: purchase?.status || "",
      orderId: purchase?.order_id || "",
      balance,
      ledgerTotal,
      ledgerAgrees: balance === ledgerTotal,
      lastAudit: audit ? `${audit.admin_id} · ${stamp(audit.created_at)} · ${audit.target}` : "",
    };
  });
}

/** Every SQL wallet that does not equal its ledger. Read only. Balances are not changed. */
export async function listLedgerGaps() {
  const sql = await getSql();
  const [rows, accounts] = await Promise.all([
    sql.query<{ user_id: string; balance: number; total: number }>(
      `select b.user_id, b.balance::int as balance, coalesce(l.total, 0)::int as total
       from shop_balances b
       left join (
         select user_id, coalesce(sum(amount), 0)::int as total
         from shop_ledger
         group by user_id
       ) l on l.user_id = b.user_id
       where b.balance <> coalesce(l.total, 0)
       order by abs(b.balance - coalesce(l.total, 0)) desc`,
    ),
    readAccounts(),
  ]);
  const people = new Map(accounts.map((item) => [item.id, item]));
  return rows.map((row) => {
    const person = people.get(row.user_id);
    const balance = Number(row.balance) || 0;
    const ledger = Number(row.total) || 0;
    return {
      userId: row.user_id,
      email: person?.email || "",
      name: person?.name || "",
      balance,
      ledger,
      difference: balance - ledger,
    };
  });
}

export async function searchCustomerDirectory(query: string, page: number) {
  const sql = await getSql();
  const q = String(query || "").trim().slice(0, 80);
  const like = `%${q.replace(/[%_\\]/g, "")}%`;
  const current = Math.max(1, Math.min(50, Math.round(page) || 1));
  const offset = (current - 1) * 20;
  const filter = [q ? like : "", offset];
  const [rows, counted] = await Promise.all([
    sql.query<{ id: string; name: string; email: string; phone: string; role: string; google: string; balance: number }>(
      `with people as (
         select person->>'id' as id,
                coalesce(person->>'name', '') as name,
                coalesce(person->>'email', '') as email,
                coalesce(person->>'phone', '') as phone,
                coalesce(person->>'role', '') as role,
                coalesce(person->>'google', '') as google
         from shop_state,
              jsonb_array_elements(coalesce(doc::jsonb->'users', '[]'::jsonb)) person
         where id = 'main'
           and coalesce(person->>'deleted', '') not in ('true', '1')
           and ($1 = '' or person->>'name' ilike $1 or person->>'email' ilike $1)
       )
       select people.id, people.name, people.email, people.phone, people.role, people.google,
              coalesce(b.balance, 0)::int as balance
       from people
       left join shop_balances b on b.user_id = people.id
       order by lower(people.name), lower(people.email)
       limit 20 offset $2`,
      filter,
    ),
    sql.query<{ total: number }>(
      `select count(*)::int as total
       from shop_state,
            jsonb_array_elements(coalesce(doc::jsonb->'users', '[]'::jsonb)) person
       where id = 'main'
         and coalesce(person->>'deleted', '') not in ('true', '1')
         and ($1 = '' or person->>'name' ilike $1 or person->>'email' ilike $1)`,
      [q ? like : ""],
    ),
  ]);
  const total = Number(counted[0]?.total) || 0;
  return {
    total,
    page: current,
    pages: Math.max(1, Math.ceil(total / 20)),
    rows: rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      phone: row.phone,
      role: row.role,
      google: row.google === "true" || row.google === "1",
      balance: Number(row.balance) || 0,
    })),
  };
}

export async function customerCounts(now = new Date()) {
  const window = lagosWindow(now);
  const sql = await getSql();
  const rows = await sql.query<{ total: number; today: number; month: number }>(
    `with customers as (
       select lower(trim(person->>'email')) as email,
              min(coalesce(person->>'createdAt', '')) as created_at
       from shop_state,
            jsonb_array_elements(coalesce(doc::jsonb->'users', '[]'::jsonb)) person
       where id = 'main'
         and coalesce(person->>'role', '') = 'customer'
         and length(trim(coalesce(person->>'email', ''))) > 0
         and coalesce(person->>'deleted', '') not in ('true', '1')
       group by lower(trim(person->>'email'))
     )
     select count(*)::int as total,
            count(*) filter (where created_at >= $1)::int as today,
            count(*) filter (where created_at >= $2)::int as month
     from customers`,
    [window.today, window.month],
  );
  return {
    total: Number(rows[0]?.total) || 0,
    today: Number(rows[0]?.today) || 0,
    month: Number(rows[0]?.month) || 0,
  };
}

export async function logDepositAction(adminId: string, reference: string, detail: string, action = "paystack.reconcile") {
  const sql = await getSql();
  await sql.query(
    "insert into shop_admin_log (id, admin_id, action, target, created_at) values ($1, $2, $3, $4, $5)",
    [uid("log"), adminId, action.slice(0, 40), `${reference} ${detail}`.slice(0, 180), new Date().toISOString()],
  );
}

export async function depositExceptionSummary() {
  const sql = await getSql();
  const rows = await sql.query<{ uncredited: number; pending: number; awaiting_credit: number; linked_manual: number; failed: number }>(
    `select
       count(*) filter (where status = 'needs_reconciliation' and ledger_ref = '' and manual_ref = '' and (paystack_status = 'success' or gateway_status = 'successful'))::int as uncredited,
       count(*) filter (where status = 'awaiting')::int as pending,
       count(*) filter (where status = 'pending_credit')::int as awaiting_credit,
       count(*) filter (where status = 'credited' and manual_ref <> '' and ledger_ref = '')::int as linked_manual,
       count(*) filter (where status = 'failed')::int as failed
     from shop_deposits`,
  );
  const hooks = await sql.query<{ failures: number; duplicates: number }>(
    `select
       count(*) filter (where status in ('rejected', 'failed'))::int as failures,
       coalesce(sum(duplicates), 0)::int as duplicates
     from shop_webhook_events
     where provider in ('paystack', 'flutterwave', 'payscribe')`,
  );
  const mismatch = await sql.query<{ n: number }>(
    `select count(*)::int as n from shop_balances b
     left join (select user_id, coalesce(sum(amount), 0)::int as total from shop_ledger group by user_id) l on l.user_id = b.user_id
     where b.balance <> coalesce(l.total, 0)`,
  );
  const last = await sql.query<{ target: string; created_at: string | Date }>(
    "select target, created_at from shop_admin_log where action in ('paystack.recover', 'flutterwave.recover', 'payscribe.recover') order by created_at desc limit 1",
  );
  const row = rows[0];
  return {
    uncredited: Number(row?.uncredited) || 0,
    pending: Number(row?.pending) || 0,
    awaitingCredit: Number(row?.awaiting_credit) || 0,
    linkedManual: Number(row?.linked_manual) || 0,
    failed: Number(row?.failed) || 0,
    webhookFailures: Number(hooks[0]?.failures) || 0,
    duplicateEvents: Number(hooks[0]?.duplicates) || 0,
    ledgerMismatches: Number(mismatch[0]?.n) || 0,
    lastRecovery: last[0] ? `${stamp(last[0].created_at)} · ${last[0].target}` : "",
  };
}

/** Confirms the secret is accepted. Does not create a payment. */
export async function probePaystackAuth(): Promise<{ state: "ok" | "rejected" | "unreachable" | "skipped"; http: number; checkedAt: string }> {
  const checkedAt = new Date().toISOString();
  const secret = String(process.env.PAYSTACK_SECRET_KEY || "").trim();
  if (!secret) return { state: "skipped", http: 0, checkedAt };
  try {
    const res = await fetch("https://api.paystack.co/transaction/verify/verilogs-auth-probe", {
      headers: { Authorization: `Bearer ${secret}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    const body = await res.json().catch(() => null) as { message?: string } | null;
    const message = String(body?.message || "");
    if (res.status === 401 || res.status === 403 || /invalid key|unauthorized/i.test(message)) return { state: "rejected", http: res.status, checkedAt };
    if (res.status === 200 || res.status === 400 || res.status === 404) return { state: "ok", http: res.status, checkedAt };
    return { state: "unreachable", http: res.status, checkedAt };
  } catch {
    return { state: "unreachable", http: 0, checkedAt };
  }
}

/** Opens Paystack hosted checkout. Card numbers are never accepted here. */
export async function initializePaystackCheckout(input: { userId: string; email: string; credit: number; charge: number; productId: string }) {
  const secret = String(process.env.PAYSTACK_SECRET_KEY || "").trim();
  const credit = Math.round(input.credit);
  const charge = Math.round(input.charge);
  const email = String(input.email || "").trim().toLowerCase();
  const failed = (error: string, reference = "") => ({ error, url: "", reference, credit, charge });
  if (!secret) return failed("Wallet funding is temporarily unavailable. Please try again later.");
  if (!input.userId || !email || credit < 100 || credit > 500000 || charge < credit || charge > 2000000) {
    return failed(credit < 100 || credit > 500000 ? "Amount must be between ₦100 and ₦500,000." : "Wallet funding is temporarily unavailable. Please try again later.");
  }
  const reference = "vl_" + crypto.randomUUID().replace(/-/g, "").slice(0, 24);
  await recordDepositIntent({ reference, userId: input.userId, credit, charge, productId: input.productId });
  const origin = String(process.env.APP_URL || "https://veri-logs.com").replace(/\/$/, "");
  let res: Response;
  try {
    res = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        email,
        amount: charge * 100,
        currency: "NGN",
        reference,
        callback_url: `${origin}/dashboard/wallet`,
        metadata: { user_id: input.userId, credit, product_id: input.productId || "" },
      }),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    await markDepositFailed(reference, "Paystack did not answer. The wallet was not charged.");
    return failed("Wallet funding is temporarily unavailable. Please try again later.", reference);
  }
  const body = await res.json().catch(() => null) as { status?: boolean; message?: string; data?: { authorization_url?: string } } | null;
  const { paystackCheckoutUrl } = await import("@/lib/payment-gateway");
  const url = body?.status ? paystackCheckoutUrl(String(body.data?.authorization_url || "")) : "";
  if (!res.ok || !url) {
    const note = String(body?.message || "").replace(/[\r\n]/g, " ").slice(0, 160);
    await markDepositFailed(reference, note ? `Paystack did not open checkout. HTTP ${res.status}. ${note}` : `Paystack did not open checkout. HTTP ${res.status}.`);
    return failed("Wallet funding is temporarily unavailable. Please try again later.", reference);
  }
  return { error: "", url, reference, credit, charge };
}

export async function listPaystackPayments(query: string, filter: string) {
  const sql = await getSql();
  const deposits = await sql.query<{
    reference: string; user_id: string; credit: number; charge: number; status: string; currency: string;
    gateway_tx_id: string; gateway_status: string; paystack_status: string; detail: string; paid_at: string | null; updated_at: string | null; created_at: string | null;
  }>(
    `select reference, user_id, credit, charge, status, coalesce(currency,'NGN') as currency,
            coalesce(gateway_tx_id,'') as gateway_tx_id, coalesce(gateway_status,'') as gateway_status,
            coalesce(paystack_status,'') as paystack_status, coalesce(detail,'') as detail,
            paid_at::text, updated_at::text, created_at::text
     from shop_deposits where provider = 'paystack' order by updated_at desc limit 200`,
  );
  const accounts = await sql.query<{ id: string; name: string; email: string }>(
    `select person->>'id' as id, coalesce(person->>'name','') as name, coalesce(person->>'email','') as email
     from shop_state, jsonb_array_elements(coalesce(doc::jsonb->'users','[]'::jsonb)) person where id = 'main'`,
  ).catch(() => []);
  const people = new Map(accounts.map((row) => [row.id, row]));
  const needle = query.trim().toLowerCase();
  const rows = deposits.map((row) => {
    const person = people.get(row.user_id);
    return {
      reference: row.reference,
      email: person?.email || "",
      customerName: person?.name || "",
      credit: Number(row.credit) || 0,
      charge: Number(row.charge) || 0,
      currency: row.currency || "NGN",
      status: row.status,
      gatewayStatus: row.paystack_status || row.gateway_status || "",
      gatewayTxId: row.gateway_tx_id || "",
      gatewayRef: row.reference,
      provider: "Paystack",
      detail: String(row.detail || "").slice(0, 180),
      paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : "",
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : "",
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : "",
    };
  });
  const matched = needle
    ? rows.filter((row) => [row.reference, row.gatewayTxId, row.email, row.customerName].some((value) => value.toLowerCase().includes(needle)))
    : rows;
  const filtered = matched.filter((row) => {
    if (filter === "successful") return row.status === "credited";
    if (filter === "pending") return row.status === "awaiting" || row.status === "pending_credit";
    if (filter === "failed") return row.status === "failed" || row.status === "needs_reconciliation";
    if (filter === "uncredited") return row.gatewayStatus === "success" && row.status !== "credited";
    return true;
  });
  return { rows: filtered };
}

