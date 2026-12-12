import type { Category, Data, Order } from "@/lib/catalog";
import { getSql } from "@/lib/db";
import { rememberFulfilment } from "@/lib/fulfilment.server";
import { uid } from "@/lib/money";
import { noteRakibDetail, rakibHoldKind, savedRakibDelivery, type RakibHoldKind } from "@/lib/rakib-recover";
import { pushShopNote } from "@/lib/shop-logic";
import { debitBalance } from "@/lib/shop-wallet.server";

type Hold = {
  key: string;
  user_id: string;
  product_id: string;
  amount: number;
  status: string;
  order_id: string;
  provider_order_id: string;
  detail: string;
  created_at: string;
};

export type RakibRecovery = {
  doc: Data;
  changed: boolean;
  restored: number;
  missing: number;
  uncertain: number;
  debited: number;
  held: boolean;
  orderId: string;
};

function orderCategory(value: string): Category {
  return value === "logs" ? "logs" : "vpn";
}

async function saveDelivery(input: Parameters<typeof rememberFulfilment>[0]) {
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await rememberFulfilment(input);
      return true;
    } catch (err) {
      last = err;
    }
  }
  console.error("fulfilment save failed", last instanceof Error ? last.name : "error");
  return false;
}

function notifyAdmins(doc: Data, title: string, body: string) {
  let next = doc;
  for (const user of doc.users) {
    if (user.role !== "admin" || !user.id) continue;
    next = pushShopNote(next, user.id, title, body, "/admin/import");
  }
  return next;
}

function findOrder(doc: Data, row: Hold, delivery: string, providerOrderId: string) {
  if (row.order_id) {
    const linked = doc.orders.find((order) => order.id === row.order_id);
    if (linked) return linked;
  }
  if (providerOrderId) {
    const byRef = doc.orders.find((order) => order.userId === row.user_id && order.providerOrderId === providerOrderId);
    if (byRef) return byRef;
  }
  return doc.orders.find((order) => order.userId === row.user_id && order.productId === row.product_id && (order.code === delivery || order.providerOrderId === delivery));
}

async function finishKey(row: Hold, orderId: string, providerOrderId: string, attached: boolean) {
  const sql = await getSql();
  await sql.query(
    `update shop_idempotency
     set status = 'completed',
         order_id = $2,
         provider_order_id = case when $3 <> '' then $3 else provider_order_id end,
         detail = $4
     where key = $1`,
    [row.key, orderId, providerOrderId, attached ? noteRakibDetail(row.detail, "delivery-attached") : row.detail],
  );
}

/**
 * Restores a customer order from a buy response that was already saved.
 * Does not call the supplier and does not create a second ledger debit.
 */
export async function recoverRakibHolds(doc: Data, options?: { key?: string; userId?: string }): Promise<RakibRecovery> {
  const sql = await getSql();
  const onlyKey = (options?.key || "").slice(0, 80);
  const rows = await sql.query<Hold>(
    `select key, user_id, product_id, amount, status, order_id, provider_order_id, detail, created_at::text as created_at
     from shop_idempotency
     where ($1 = '' or key = $1)
       and detail not like '%credential-missing-alerted%'
       and detail not like '%uncertain-noted%'
       and detail not like '%price-missing-noted%'
       and detail not like '%delivery-attached%'
       and (
         status in ('needs_review', 'needs_reconcile')
         or (status = 'started' and created_at < now() - interval '90 seconds' and detail like '%held-fulfilment%')
         or (
           status = 'completed'
           and created_at < now() - interval '90 seconds'
           and (
             detail like '%held-fulfilment%'
             or detail like '%"category":"logs"%'
             or detail like '%"category": "logs"%'
             or detail like '%"category":"vpn"%'
             or detail like '%"category": "vpn"%'
           )
         )
       )
     order by created_at
     limit 15`,
    [onlyKey],
  );
  let next = doc;
  let changed = false;
  let restored = 0;
  let missing = 0;
  let uncertain = 0;
  let debited = 0;
  let held = false;
  let orderId = "";
  for (const row of rows) {
    if (options?.userId && row.user_id !== options.userId) continue;
    const kind: RakibHoldKind = rakibHoldKind({
      status: row.status,
      detail: row.detail,
      providerOrderId: row.provider_order_id,
      amount: Number(row.amount) || 0,
    });
    if (row.status === "started" && kind !== "restore") continue;
    if (kind === "ignore") continue;
    const delivery = savedRakibDelivery({ detail: row.detail, providerOrderId: row.provider_order_id });
    const supplierOrderId = /^\d+$/.test(row.provider_order_id || "") ? row.provider_order_id : "";
    if (kind !== "restore" || !delivery) {
      if (kind === "missing") {
        missing += 1;
        changed = true;
        const body = supplierOrderId
          ? `Supplier order ${supplierOrderId} has no saved account details. It was not bought again and the customer was not charged.`
          : "A supplier order has no saved account details. It was not bought again and the customer was not charged.";
        next = notifyAdmins(next, "Account details were not saved", body);
        console.error(`rakib fulfilment missing providerOrder=${supplierOrderId || "none"} key=${row.key.slice(0, 12)} charged=0`);
        await sql.query("update shop_idempotency set detail = $2 where key = $1", [row.key, noteRakibDetail(row.detail, "credential-missing-alerted")]);
      } else if (kind === "uncertain") {
        uncertain += 1;
        console.info(`rakib fulfilment uncertain providerOrder=${supplierOrderId || "none"} key=${row.key.slice(0, 12)} charged=0`);
        await sql.query("update shop_idempotency set detail = $2 where key = $1", [row.key, noteRakibDetail(row.detail, "uncertain-noted")]);
      }
      continue;
    }
    const amount = Math.round(Number(row.amount) || 0);
    const providerOrderId = supplierOrderId;
    const existing = findOrder(next, row, delivery, providerOrderId);
    if (existing && String(existing.delivery || "").trim()) {
      await finishKey(row, existing.id, providerOrderId, true);
      continue;
    }
    if (existing) {
      next = {
        ...next,
        orders: next.orders.map((order) => (order.id === existing.id ? { ...order, delivery } : order)),
      };
      await saveDelivery({
        orderId: existing.id,
        userId: existing.userId,
        category: existing.category,
        title: existing.title,
        providerId: "",
        provider: "",
        providerRef: providerOrderId,
        phone: existing.phone || "",
        country: existing.country || "",
        service: existing.service || "",
        delivery,
        status: existing.status || "completed",
      });
      await finishKey(row, existing.id, providerOrderId, false);
      restored += 1;
      orderId = existing.id;
      changed = true;
      continue;
    }
    if (amount <= 0) {
      held = true;
      if (!row.detail.includes("price-missing-noted")) {
        missing += 1;
        await sql.query("update shop_idempotency set detail = $2 where key = $1", [row.key, noteRakibDetail(row.detail, "price-missing-noted")]);
      }
      continue;
    }
    const productRows = await sql.query<{ name: string; category: string; service: string; country: string; network: string; provider_id: string }>(
      "select name, category, service, country, network, provider_id from shop_products where id = $1",
      [row.product_id],
    );
    const product = productRows[0];
    const category = orderCategory(product?.category || "");
    const moved = await debitBalance(row.user_id, amount, "purchase:" + row.key, product?.name || "Saved purchase");
    if (!moved.ok) {
      held = true;
      if (!row.detail.includes("debit-unfinished-alerted")) {
        next = notifyAdmins(next, "Saved account details were not charged", "The account details are saved. The wallet debit did not finish, so nothing was bought again and the customer was not charged twice.");
        await sql.query("update shop_idempotency set detail = $2 where key = $1", [row.key, noteRakibDetail(row.detail, "debit-unfinished-alerted")]);
        changed = true;
      }
      continue;
    }
    if (moved.applied) debited += 1;
    const id = uid("ord");
    const createdAt = new Date().toISOString();
    const order: Order = {
      id,
      userId: row.user_id,
      productId: row.product_id,
      category,
      title: product?.name || "Saved purchase",
      server: "",
      network: product?.network || "",
      amount,
      phone: "",
      code: "",
      status: "completed",
      detail: "",
      cost: 0,
      gain: 0,
      createdAt,
      providerOrderId,
      providerStatus: "",
      refillAvailable: false,
      delivery,
      country: product?.country || "",
      service: product?.service || "",
      expiresAt: "",
      messages: [],
    };
    next = {
      ...next,
      users: next.users.map((user) => (user.id === row.user_id ? { ...user, balance: moved.balance } : user)),
      orders: [order, ...next.orders],
      txns: moved.applied
        ? [{ id: uid("txn"), userId: row.user_id, kind: "purchase" as const, amount: -amount, note: order.title, createdAt }, ...next.txns]
        : next.txns,
    };
    await saveDelivery({
      orderId: id,
      userId: row.user_id,
      category,
      title: order.title,
      providerId: product?.provider_id || "",
      provider: "",
      providerRef: providerOrderId,
      phone: "",
      country: order.country || "",
      service: order.service || "",
      delivery,
      status: "completed",
    });
    await finishKey(row, id, providerOrderId, false);
    restored += 1;
    orderId = id;
    changed = true;
  }
  return { doc: next, changed, restored, missing, uncertain, debited, held, orderId };
}
