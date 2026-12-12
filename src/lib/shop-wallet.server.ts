import { createHash } from "node:crypto";
import type { Data, Order } from "@/lib/catalog";
import { getSql } from "@/lib/db";
import { deferWalletReconcile } from "@/lib/rakib-recover";
import { uid } from "@/lib/money";
import {
  classifyWallet,
  jsonCacheMayFollowSql,
  possibleUnmigratedCredit,
  unexplainedJsonCredits,
  type JsonTxn,
  type LedgerRow,
  type WalletClassification,
  type WalletSnapshot,
} from "@/lib/wallet-reconcile";

export type BalanceDiff = { userId: string; email: string; sql: number; json: number; classification: WalletClassification };

const diffs: BalanceDiff[] = [];
const diffSeen = new Set<string>();

export function walletDiscrepancies() {
  return diffs;
}

type StoredUser = { id: string; email?: string; balance?: number };
type StoredTxn = { userId?: string; amount?: number; note?: string };

function auditId(userId: string, snapshot: WalletSnapshot, classification: WalletClassification) {
  const raw = [userId, classification, snapshot.jsonBalance, snapshot.sqlBalance ?? "none", snapshot.ledgerSum, snapshot.unexplainedJsonCredit].join("|");
  return "wallet_" + createHash("sha256").update(raw).digest("hex").slice(0, 32);
}

async function rememberGap(input: { userId: string; email: string; snapshot: WalletSnapshot; classification: WalletClassification; fundsChanged?: boolean }) {
  if (input.classification === "match") return true;
  const sql = await getSql();
  const snap = input.snapshot;
  try {
    await sql.query(
      `insert into shop_wallet_audit (
         id, user_id, email, json_balance, sql_balance, ledger_sum, json_txn_sum, unexplained_json_credit, classification, funds_changed
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       on conflict (id) do nothing`,
      [
        auditId(input.userId, snap, input.classification),
        input.userId,
        input.email.slice(0, 180),
        snap.jsonBalance,
        snap.sqlBalance,
        snap.ledgerSum,
        snap.jsonTxnSum,
        snap.unexplainedJsonCredit,
        input.classification,
        !!input.fundsChanged,
      ],
    );
    return true;
  } catch (err) {
    console.error("wallet audit skipped", err instanceof Error ? err.message : err);
    return false;
  }
}

async function ledgerFor(userIds: string[]) {
  const sql = await getSql();
  if (!userIds.length) return new Map<string, LedgerRow[]>();
  const rows = await sql.query<{ user_id: string; amount: number; note: string; ref: string }>(
    "select user_id, amount, note, ref from shop_ledger where user_id = any($1::text[])",
    [userIds],
  );
  const grouped = new Map<string, LedgerRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.user_id) || [];
    list.push({ amount: Number(row.amount) || 0, note: row.note || "", ref: row.ref || "" });
    grouped.set(row.user_id, list);
  }
  return grouped;
}

function snapshotOf(jsonBalance: number, sqlBalance: number | null, txns: JsonTxn[], ledger: LedgerRow[]): WalletSnapshot {
  const ledgerSum = ledger.reduce((sum, row) => sum + Math.round(Number(row.amount) || 0), 0);
  const jsonTxnSum = txns.reduce((sum, row) => sum + Math.round(Number(row.amount) || 0), 0);
  return {
    jsonBalance: Math.round(Number(jsonBalance) || 0),
    sqlBalance: sqlBalance === null ? null : Math.round(Number(sqlBalance) || 0),
    ledgerSum,
    jsonTxnSum,
    unexplainedJsonCredit: unexplainedJsonCredits(txns, ledger),
  };
}

function txnsFor(doc: { txns?: StoredTxn[] }, userId: string): JsonTxn[] {
  return (doc.txns || [])
    .filter((txn) => txn.userId === userId)
    .map((txn) => ({ amount: Number(txn.amount) || 0, note: String(txn.note || "") }));
}

/** shop_balances is the spendable wallet. A different JSON figure is recorded and is not added to it. */
export async function overlayBalances(doc: Data): Promise<Data> {
  if (!doc.users.length) return doc;
  const sql = await getSql();
  const ids = doc.users.map((user) => user.id);
  const rows = await sql.query<{ user_id: string; balance: number }>(
    "select user_id, balance from shop_balances where user_id = any($1::text[])",
    [ids],
  );
  const balances = new Map(rows.map((row) => [row.user_id, Number(row.balance) || 0]));
  const missing = doc.users.filter((user) => !balances.has(user.id));
  if (missing.length) {
    const values: unknown[] = [];
    const groups = missing.map((user, index) => {
      values.push(user.id, Math.round(Number(user.balance) || 0));
      return `($${index * 2 + 1}, $${index * 2 + 2})`;
    });
    const seeded = await sql.query<{ user_id: string }>(
      `insert into shop_balances (user_id, balance) values ${groups.join(",")} on conflict (user_id) do nothing returning user_id`,
      values,
    );
    const seededIds = new Set(seeded.map((row) => row.user_id));
    const reread = await sql.query<{ user_id: string; balance: number }>(
      "select user_id, balance from shop_balances where user_id = any($1::text[])",
      [missing.map((user) => user.id)],
    );
    for (const row of reread) balances.set(row.user_id, Number(row.balance) || 0);
    for (const user of missing) {
      const jsonBalance = Math.round(Number(user.balance) || 0);
      if (!seededIds.has(user.id) || jsonBalance === 0) continue;
      const ledger = await ledgerFor([user.id]);
      const snapshot = snapshotOf(jsonBalance, balances.get(user.id) ?? null, txnsFor(doc, user.id), ledger.get(user.id) || []);
      await rememberGap({ userId: user.id, email: user.email || "", snapshot, classification: "seeded_from_json", fundsChanged: true });
      console.error(`Wallet seed for ${user.email}: JSON ${jsonBalance} became the new SQL row. It was not added to an existing balance.`);
    }
  }
  const divergent = doc.users.filter((user) => balances.has(user.id) && (balances.get(user.id) || 0) !== Math.round(Number(user.balance) || 0));
  const ledger = await ledgerFor(divergent.map((user) => user.id));
  for (const user of divergent) {
    const jsonBalance = Math.round(Number(user.balance) || 0);
    const sqlBalance = balances.get(user.id) || 0;
    const snapshot = snapshotOf(jsonBalance, sqlBalance, txnsFor(doc, user.id), ledger.get(user.id) || []);
    const classification = classifyWallet(snapshot);
    if (diffSeen.has(user.id)) continue;
    diffSeen.add(user.id);
    diffs.push({ userId: user.id, email: user.email, sql: sqlBalance, json: jsonBalance, classification });
    await rememberGap({ userId: user.id, email: user.email || "", snapshot, classification });
    console.error(`Wallet discrepancy for ${user.email}: class=${classification} sql=${sqlBalance} json=${jsonBalance} ledger=${snapshot.ledgerSum} unexplained=${snapshot.unexplainedJsonCredit}. They were not added together.`);
  }
  return {
    ...doc,
    users: doc.users.map((user) => (balances.has(user.id) ? { ...user, balance: balances.get(user.id) || 0 } : user)),
  };
}

/** Keep a divergent legacy JSON figure in the document unless the SQL ledger already explains the SQL balance. Does not update shop_balances. */
export async function balancesToStore(doc: Data, stored: Map<string, number>) {
  const divergent = doc.users.filter((user) => stored.has(user.id) && stored.get(user.id) !== Math.round(Number(user.balance) || 0));
  const ledger = await ledgerFor(divergent.map((user) => user.id));
  const keepJson = new Map<string, number>();
  for (const user of divergent) {
    const jsonBalance = stored.get(user.id) || 0;
    const sqlBalance = Math.round(Number(user.balance) || 0);
    const snapshot = snapshotOf(jsonBalance, sqlBalance, txnsFor(doc, user.id), ledger.get(user.id) || []);
    const classification = classifyWallet(snapshot);
    const recorded = await rememberGap({ userId: user.id, email: user.email || "", snapshot, classification });
    if (!recorded || !jsonCacheMayFollowSql(classification)) keepJson.set(user.id, jsonBalance);
  }
  return doc.users.map((user) => (keepJson.has(user.id) ? { ...user, balance: keepJson.get(user.id) || 0 } : user));
}

export type WalletInspection = {
  changedBalances: false;
  liveCustomers: number;
  jsonHigher: { customers: number; amount: number };
  sqlHigher: { customers: number; amount: number };
  ledgerMismatches: { customers: number; amount: number };
  possibleUnmigrated: { customers: number; amount: number; unknown: number };
  recorded: { observations: number; possibleMissing: number };
  rows: {
    userId: string;
    email: string;
    json: number;
    sql: number | null;
    ledger: number;
    unexplained: number;
    classification: WalletClassification;
    possibleMissing: number | null;
    firstLoggedSql: number | null;
    firstLoggedJson: number | null;
  }[];
};

/** Compare stored JSON, SQL balances and the ledger. Writes an audit row only. Does not change either balance. */
export async function inspectWalletStores(): Promise<WalletInspection> {
  const sql = await getSql();
  const state = await sql.query<{ doc: string }>("select doc from shop_state where id = 'main'");
  let users: StoredUser[] = [];
  let txns: StoredTxn[] = [];
  if (state[0]?.doc) {
    try {
      const parsed = JSON.parse(state[0].doc) as { users?: StoredUser[]; txns?: StoredTxn[] };
      users = Array.isArray(parsed.users) ? parsed.users : [];
      txns = Array.isArray(parsed.txns) ? parsed.txns : [];
    } catch {
      users = [];
    }
  }
  const beforeBalances = await sql.query<{ user_id: string; balance: number }>("select user_id, balance from shop_balances");
  const [sumRows, backups] = await Promise.all([
    sql.query<{ user_id: string; total: number }>("select user_id, coalesce(sum(amount), 0)::int as total from shop_ledger group by user_id"),
    sql.query<{ id: string; note: string }>("select id, note from shop_catalog_backups where id like 'wallet-diff-%'"),
  ]);
  const sqlOf = new Map(beforeBalances.map((row) => [row.user_id, Number(row.balance) || 0]));
  const sumOf = new Map(sumRows.map((row) => [row.user_id, Number(row.total) || 0]));
  const firstLog = new Map<string, { sql: number; json: number }>();
  for (const backup of backups) {
    const match = /^user=(.*) sql=(-?\d+) json=(-?\d+) kept=sql$/.exec(backup.note || "");
    if (!match) continue;
    firstLog.set(backup.id.slice("wallet-diff-".length), { sql: Number(match[2]), json: Number(match[3]) });
  }
  const ids = new Set<string>([...users.map((user) => user.id), ...sqlOf.keys(), ...sumOf.keys()]);
  const need = [...ids].filter((id) => {
    const user = users.find((item) => item.id === id);
    const json = user ? Math.round(Number(user.balance) || 0) : 0;
    const sqlBalance = sqlOf.has(id) ? sqlOf.get(id) || 0 : null;
    const ledgerSum = sumOf.get(id) || 0;
    if (sqlBalance === null) return json !== 0 || ledgerSum !== 0;
    return json !== sqlBalance || sqlBalance !== ledgerSum;
  });
  const ledger = await ledgerFor(need);
  const txnsByUser = new Map<string, JsonTxn[]>();
  for (const txn of txns) {
    if (!txn.userId) continue;
    const list = txnsByUser.get(txn.userId) || [];
    list.push({ amount: Number(txn.amount) || 0, note: String(txn.note || "") });
    txnsByUser.set(txn.userId, list);
  }
  const report: WalletInspection = {
    changedBalances: false,
    liveCustomers: 0,
    jsonHigher: { customers: 0, amount: 0 },
    sqlHigher: { customers: 0, amount: 0 },
    ledgerMismatches: { customers: 0, amount: 0 },
    possibleUnmigrated: { customers: 0, amount: 0, unknown: 0 },
    recorded: { observations: 0, possibleMissing: 0 },
    rows: [],
  };
  for (const id of ids) {
    const user = users.find((item) => item.id === id);
    const json = user ? Math.round(Number(user.balance) || 0) : 0;
    const sqlBalance = sqlOf.has(id) ? sqlOf.get(id) || 0 : null;
    const rows = ledger.get(id) || [];
    const snapshot = snapshotOf(json, sqlBalance, txnsByUser.get(id) || [], rows);
    if (rows.length === 0 && sumOf.has(id)) snapshot.ledgerSum = sumOf.get(id) || 0;
    const classification = classifyWallet(snapshot);
    if (classification === "match") continue;
    await rememberGap({ userId: id, email: user?.email || "", snapshot, classification });
    const possible = possibleUnmigratedCredit(snapshot);
    const logged = firstLog.get(id);
    report.liveCustomers += 1;
    if (sqlBalance !== null && json > sqlBalance) {
      report.jsonHigher.customers += 1;
      report.jsonHigher.amount += json - sqlBalance;
    }
    if (sqlBalance !== null && sqlBalance > json) {
      report.sqlHigher.customers += 1;
      report.sqlHigher.amount += sqlBalance - json;
    }
    if (classification === "ledger_mismatch" && sqlBalance !== null) {
      report.ledgerMismatches.customers += 1;
      report.ledgerMismatches.amount += Math.abs(sqlBalance - snapshot.ledgerSum);
    }
    if (possible === null) report.possibleUnmigrated.unknown += 1;
    else if (possible > 0) {
      report.possibleUnmigrated.customers += 1;
      report.possibleUnmigrated.amount += possible;
    }
    report.rows.push({
      userId: id,
      email: user?.email || "",
      json,
      sql: sqlBalance,
      ledger: snapshot.ledgerSum,
      unexplained: snapshot.unexplainedJsonCredit,
      classification,
      possibleMissing: possible,
      firstLoggedSql: logged ? logged.sql : null,
      firstLoggedJson: logged ? logged.json : null,
    });
  }
  report.rows.sort((a, b) => Math.abs((b.sql ?? 0) - b.json) - Math.abs((a.sql ?? 0) - a.json));
  const recorded = await sql.query<{ observations: number; possible_missing: number }>(
    `select count(*)::int as observations,
            count(*) filter (where classification in ('json_credit_not_in_ledger', 'unseeded_json'))::int as possible_missing
     from shop_wallet_audit`,
  );
  report.recorded = {
    observations: Number(recorded[0]?.observations) || 0,
    possibleMissing: Number(recorded[0]?.possible_missing) || 0,
  };
  return report;
}

async function balanceOf(userId: string) {
  const sql = await getSql();
  const rows = await sql.query<{ balance: number }>("select balance from shop_balances where user_id = $1", [userId]);
  return Number(rows[0]?.balance) || 0;
}

export async function debitBalance(userId: string, amount: number, ref: string, note: string) {
  const amt = Math.round(amount);
  const sql = await getSql();
  if (amt <= 0 || !ref) return { ok: false, balance: await balanceOf(userId), applied: false, insufficient: false };
  const id = uid("led");
  const rows = await sql.query<{ balance_after: number }>(
    `with upd as (
       update shop_balances
       set balance = balance - $2, updated_at = now()
       where user_id = $1 and balance >= $2
         and not exists (select 1 from shop_ledger where ref = $3)
       returning balance
     )
     insert into shop_ledger (id, user_id, kind, amount, balance_after, note, ref)
     select $4, $1, 'purchase', -$2, upd.balance, $5, $3 from upd
     returning balance_after`,
    [userId, amt, ref, id, note.slice(0, 240)],
  );
  if (rows[0]) return { ok: true, balance: Number(rows[0].balance_after) || 0, applied: true, insufficient: false };
  const existing = await sql.query<{ ref: string }>("select ref from shop_ledger where ref = $1", [ref]);
  const balance = await balanceOf(userId);
  if (existing[0]) return { ok: true, balance, applied: false, insufficient: false };
  return { ok: false, balance, applied: false, insufficient: true };
}

export async function creditBalance(userId: string, amount: number, ref: string, note: string, kind: "topup" | "refund" = "topup") {
  const amt = Math.round(amount);
  const sql = await getSql();
  if (amt === 0 || !ref || !userId) return { ok: false, balance: userId ? await balanceOf(userId) : 0, applied: false };
  await sql.query("insert into shop_balances (user_id, balance) values ($1, 0) on conflict (user_id) do nothing", [userId]);
  const id = uid("led");
  const rows = await sql.query<{ balance_after: number }>(
    `with upd as (
       update shop_balances
       set balance = balance + $2, updated_at = now()
       where user_id = $1
         and not exists (select 1 from shop_ledger where ref = $3)
       returning balance
     )
     insert into shop_ledger (id, user_id, kind, amount, balance_after, note, ref)
     select $4, $1, $6, $2, upd.balance, $5, $3 from upd
     returning balance_after`,
    [userId, amt, ref, id, note.slice(0, 240), kind],
  );
  if (rows[0]) return { ok: true, balance: Number(rows[0].balance_after) || 0, applied: true };
  return { ok: true, balance: await balanceOf(userId), applied: false };
}

export async function beginPurchaseKey(input: { key: string; userId: string; productId: string }) {
  const key = input.key.slice(0, 80);
  if (!key) return "skip" as const;
  const sql = await getSql();
  const inserted = await sql.query<{ key: string }>(
    `insert into shop_idempotency (key, user_id, product_id, status) values ($1, $2, $3, 'started')
     on conflict (key) do nothing returning key`,
    [key, input.userId, input.productId],
  );
  if (inserted[0]) return "new" as const;
  const prev = await sql.query<{ status: string }>("select status from shop_idempotency where key = $1", [key]);
  const status = prev[0]?.status || "";
  if (status === "completed") return "completed" as const;
  if (status === "needs_review") return "review" as const;
  if (status === "failed") {
    await sql.query("update shop_idempotency set status = 'started', product_id = $2, order_id = '', provider_order_id = '', detail = '' where key = $1 and status = 'failed'", [key, input.productId]);
    return "new" as const;
  }
  return "busy" as const;
}

export async function markPurchaseKey(key: string, status: "failed" | "completed" | "needs_reconcile" | "needs_review" | "started", patch?: { orderId?: string; providerOrderId?: string; amount?: number; detail?: string }) {
  if (!key) return;
  const sql = await getSql();
  await sql.query(
    `update shop_idempotency
     set status = $2,
         order_id = case when $3 <> '' then $3 else order_id end,
         provider_order_id = case when $4 <> '' then $4 else provider_order_id end,
         amount = case when $5 > 0 then $5 else amount end,
         detail = case when $6 <> '' then $6 else detail end
     where key = $1`,
    [key.slice(0, 80), status, patch?.orderId || "", patch?.providerOrderId || "", Math.round(patch?.amount || 0), patch?.detail || ""],
  );
}

type ReconcileDetail = {
  title?: string;
  category?: Order["category"];
  server?: string;
  network?: string;
  phone?: string;
  cost?: number;
  gain?: number;
  code?: string;
  status?: Order["status"];
  providerStatus?: string;
  refillAvailable?: boolean;
  detail?: string;
};

export async function reconcilePurchases(doc: Data): Promise<{ doc: Data; changed: boolean }> {
  const sql = await getSql();
  const rows = await sql.query<{
    key: string;
    user_id: string;
    product_id: string;
    amount: number;
    order_id: string;
    provider_order_id: string;
    detail: string;
  }>("select key, user_id, product_id, amount, order_id, provider_order_id, detail from shop_idempotency where status = 'needs_reconcile' order by created_at limit 10");
  if (!rows.length) return { doc, changed: false };
  let next = doc;
  let changed = false;
  for (const row of rows) {
    if (deferWalletReconcile(row.detail || "", row.provider_order_id || "")) continue;
    const amount = Math.round(Number(row.amount) || 0);
    if (amount <= 0) continue;
    const moved = await debitBalance(row.user_id, amount, "purchase:" + row.key, "Reconciled purchase");
    if (!moved.ok) continue;
    let detail: ReconcileDetail = {};
    try {
      detail = JSON.parse(row.detail || "{}") as ReconcileDetail;
    } catch {
      detail = {};
    }
    const orderId = row.order_id || uid("ord");
    const exists = next.orders.some((order) => order.id === orderId || (row.provider_order_id && order.providerOrderId === row.provider_order_id));
    const order: Order = {
      id: orderId,
      userId: row.user_id,
      productId: row.product_id,
      category: detail.category || "other",
      title: detail.title || "Reconciled order",
      server: detail.server || "",
      network: detail.network || "",
      amount,
      phone: detail.phone || "",
      code: detail.code || "",
      status: detail.status || "completed",
      detail: detail.detail || "Reconciled after the provider accepted the order.",
      cost: Math.round(Number(detail.cost) || 0),
      gain: Math.round(Number(detail.gain) || amount - Math.round(Number(detail.cost) || 0)),
      createdAt: new Date().toISOString(),
      providerOrderId: row.provider_order_id || "",
      providerStatus: detail.providerStatus || "",
      refillAvailable: !!detail.refillAvailable,
    };
    next = {
      ...next,
      users: next.users.map((user) => (user.id === row.user_id ? { ...user, balance: moved.balance } : user)),
      orders: exists ? next.orders : [order, ...next.orders],
      txns: exists ? next.txns : [{ id: uid("txn"), userId: row.user_id, kind: "purchase" as const, amount: -amount, note: order.title, createdAt: order.createdAt }, ...next.txns],
    };
    await markPurchaseKey(row.key, "completed", { orderId, providerOrderId: row.provider_order_id, amount });
    changed = true;
  }
  return { doc: next, changed };
}
