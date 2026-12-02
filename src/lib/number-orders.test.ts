import assert from "node:assert/strict";
import test from "node:test";
import {
  NUMBER_TIPS,
  countryFlag,
  historyPhase,
  inOrderWindow,
  isActiveNumber,
  listNumberOrders,
  matchesNumberQuery,
  numberCancelAvailable,
  numberStatusLabel,
  orderInScope,
  rentFinishAvailable,
  scopeFromServerLabel,
  storedSmsCount,
  type NumberOrderRow,
} from "./number-orders.ts";

const NOW = Date.parse("2026-12-02T12:00:00.000Z");

function row(patch: Partial<NumberOrderRow> = {}): NumberOrderRow {
  return {
    id: "ord-1",
    userId: "u1",
    category: "numbers",
    title: "WhatsApp",
    server: "Server 1",
    network: "any",
    amount: 500,
    phone: "+234 801 234 5678",
    status: "waiting",
    createdAt: "2026-12-02T10:00:00.000Z",
    providerOrderId: "99",
    service: "WhatsApp",
    country: "Nigeria",
    ...patch,
  };
}

test("active orders exclude completed, cancelled, expired and refunded", () => {
  const orders = [
    row({ id: "open", createdAt: "2026-12-02T08:00:00.000Z" }),
    row({ id: "sms", status: "received", code: "1234", messages: [{ code: "1234" }], createdAt: "2026-12-02T10:00:00.000Z" }),
    row({ id: "done", status: "completed" }),
    row({ id: "cancel", providerStatus: "cancelled" }),
    row({ id: "timeout", providerStatus: "TIMEOUT" }),
    row({ id: "refund", status: "refunded" }),
    row({ id: "code-only", code: "555", createdAt: "2026-12-02T09:00:00.000Z" }),
  ];
  const active = listNumberOrders({ orders, userId: "u1", scope: "Server 1", view: "active", mode: "active", now: NOW });
  assert.deepEqual(active.map((item) => item.id), ["sms", "code-only", "open"]);
  assert.equal(isActiveNumber(row({ status: "refunded" })), false);
  assert.equal(isActiveNumber(row({ providerStatus: "finished" })), false);
  assert.equal(historyPhase(row({ status: "refunded", providerStatus: "TIMEOUT" })), "refunded");
  assert.equal(numberStatusLabel(row({ providerStatus: "expired", status: "waiting" })), "Expired");
});

test("order window hides a past timer and keeps missing or future timers", () => {
  const past = row({ id: "past", expiresAt: "2026-12-02T11:00:00.000Z" });
  const future = row({ id: "future", expiresAt: "2026-12-02T13:00:00.000Z", createdAt: "2026-12-02T09:00:00.000Z" });
  const none = row({ id: "none", expiresAt: "" });
  const junk = row({ id: "junk", expiresAt: "not-a-date", createdAt: "2026-12-02T08:00:00.000Z" });
  const closed = row({ id: "closed", status: "completed", expiresAt: "2026-12-02T13:00:00.000Z" });
  assert.equal(inOrderWindow(past, NOW), false);
  assert.equal(inOrderWindow(future, NOW), true);
  assert.equal(inOrderWindow(none, NOW), true);
  assert.equal(inOrderWindow(junk, NOW), true);
  const windowed = listNumberOrders({
    orders: [past, future, none, junk, closed],
    userId: "u1",
    scope: "Server 1",
    view: "active",
    mode: "window",
    now: NOW,
  });
  assert.deepEqual(windowed.map((item) => item.id), ["none", "future", "junk"]);
  const stillActive = listNumberOrders({
    orders: [past],
    userId: "u1",
    scope: "Server 1",
    view: "active",
    mode: "active",
    now: NOW,
  });
  assert.deepEqual(stillActive.map((item) => item.id), ["past"]);
  assert.equal(stillActive[0]?.status, "waiting");
});

test("search matches this user's phone, order id and service only", () => {
  const mine = row({ id: "ord-abc", phone: "+1 (202) 555-0100", service: "Telegram", title: "TG number" });
  const other = row({ id: "ord-other", userId: "u2", phone: "+1 (202) 555-0199", service: "Telegram" });
  const orders = [mine, other];
  assert.equal(matchesNumberQuery(mine, "555-0100"), true);
  assert.equal(matchesNumberQuery(mine, "telegram"), true);
  assert.equal(matchesNumberQuery(mine, "tg number"), true);
  assert.equal(matchesNumberQuery(mine, "ord-abc"), true);
  assert.equal(matchesNumberQuery(mine, "any"), false);
  const byPhone = listNumberOrders({ orders, userId: "u1", scope: "Server 1", q: "2025550100", view: "active", now: NOW });
  assert.deepEqual(byPhone.map((item) => item.id), ["ord-abc"]);
  const hidden = listNumberOrders({ orders, userId: "u1", scope: "Server 1", q: "555-0199", view: "active", now: NOW });
  assert.equal(hidden.length, 0);
});

test("servers stay in their own lists", () => {
  const orders = [
    row({ id: "s1", server: "Server 1" }),
    row({ id: "s2", server: "Server 2" }),
    row({ id: "s3", server: "Server 3" }),
    row({ id: "usa", server: "USA", category: "usa", createdAt: "2026-12-02T08:00:00.000Z" }),
    row({ id: "usa-cat", server: "Server 1", category: "usa", createdAt: "2026-12-02T09:00:00.000Z" }),
    row({ id: "rent", server: "Rent number", category: "rent" }),
    row({ id: "rent-cat", server: "Server 1", category: "rent" }),
    row({ id: "airtime", server: "Server 1", category: "airtime" }),
    row({ id: "dup", server: "Server 1", createdAt: "2026-12-02T11:00:00.000Z" }),
    row({ id: "dup", server: "Server 1", createdAt: "2026-12-02T12:00:00.000Z" }),
  ];
  assert.equal(orderInScope(orders[1]!, "Server 1"), false);
  assert.equal(orderInScope(orders[3]!, "Server 1"), false);
  assert.equal(orderInScope(orders[4]!, "Server 1"), false);
  assert.equal(orderInScope(orders[5]!, "Server 1"), false);
  assert.equal(orderInScope(orders[0]!, "Rent number"), false);
  assert.equal(orderInScope(orders[3]!, "USA"), true);
  assert.equal(orderInScope(orders[4]!, "USA"), true);
  assert.deepEqual(listNumberOrders({ orders, userId: "u1", scope: "Server 1", view: "active", now: NOW }).map((item) => item.id), ["dup", "s1"]);
  assert.deepEqual(listNumberOrders({ orders, userId: "u1", scope: "Server 2", view: "active", now: NOW }).map((item) => item.id), ["s2"]);
  assert.deepEqual(listNumberOrders({ orders, userId: "u1", scope: "USA", view: "active", now: NOW }).map((item) => item.id), ["usa-cat", "usa"]);
  assert.deepEqual(listNumberOrders({ orders, userId: "u1", scope: "Rent number", view: "active", now: NOW }).map((item) => item.id), ["rent"]);
  assert.equal(scopeFromServerLabel("Server 4"), null);
  assert.equal(scopeFromServerLabel(""), null);
});

test("history filters do not drop or revive orders", () => {
  const orders = [
    row({ id: "open" }),
    row({ id: "done", status: "completed", createdAt: "2026-12-01T10:00:00.000Z" }),
    row({ id: "cancel", providerStatus: "canceled", createdAt: "2026-12-01T09:00:00.000Z" }),
    row({ id: "expired", providerStatus: "expired", status: "waiting", createdAt: "2026-12-01T08:00:00.000Z" }),
    row({ id: "refund", status: "refunded", createdAt: "2026-12-01T07:00:00.000Z" }),
  ];
  const all = listNumberOrders({ orders, userId: "u1", scope: "Server 1", view: "history", history: "all", now: NOW });
  assert.deepEqual(all.map((item) => item.id), ["done", "cancel", "expired", "refund"]);
  assert.deepEqual(listNumberOrders({ orders, userId: "u1", scope: "Server 1", view: "history", history: "refunded", now: NOW }).map((item) => item.id), ["refund"]);
  assert.deepEqual(listNumberOrders({ orders, userId: "u1", scope: "Server 1", view: "history", history: "expired", now: NOW }).map((item) => item.id), ["expired"]);
  assert.equal(listNumberOrders({ orders, userId: "u2", scope: "Server 1", view: "history", now: NOW }).length, 0);
});

test("cancel is only offered where purchase view already allows it", () => {
  const waiting = row();
  assert.equal(numberCancelAvailable(waiting), true);
  assert.equal(numberCancelAvailable(row({ server: "USA", category: "usa" })), true);
  assert.equal(numberCancelAvailable(row({ server: "Rent number", category: "rent" })), true);
  assert.equal(numberCancelAvailable(row({ server: "Server 2" })), false);
  assert.equal(numberCancelAvailable(row({ server: "Server 3" })), false);
  assert.equal(numberCancelAvailable(row({ status: "received", code: "1", messages: [{ code: "1" }] })), false);
  assert.equal(numberCancelAvailable(row({ providerOrderId: "" })), false);
  assert.equal(numberCancelAvailable(row({ status: "completed" })), false);
  assert.equal(numberCancelAvailable(row({ category: "logs" })), false);
});

test("rent finish stays on a waiting rental", () => {
  assert.equal(rentFinishAvailable(row({ server: "Rent number", category: "rent", status: "waiting" })), true);
  assert.equal(rentFinishAvailable(row({ server: "Rent number", category: "rent", status: "waiting", code: "9", messages: [{ code: "9" }] })), true);
  assert.equal(rentFinishAvailable(row({ server: "Rent number", category: "rent", status: "received", code: "9" })), false);
  assert.equal(rentFinishAvailable(row({ server: "Server 1", status: "waiting" })), false);
  assert.equal(rentFinishAvailable(row({ server: "Rent number", category: "rent", status: "completed" })), false);
});

test("sms count uses stored messages only", () => {
  assert.equal(storedSmsCount(row()), 0);
  assert.equal(storedSmsCount(row({ code: "111", messages: [{ code: "111" }, { code: "222" }] })), 2);
  assert.equal(storedSmsCount(row({ messages: [{ text: "hello" }] })), 1);
});

test("tips do not invent a vpn, proxy or success rate", () => {
  assert.equal(NUMBER_TIPS.length, 4);
  assert.equal(NUMBER_TIPS.some((tip) => /vpn|proxy/i.test(tip)), false);
  assert.equal(NUMBER_TIPS.some((tip) => /\d+\s*%/.test(tip)), false);
  assert.equal(countryFlag("ng"), "🇳🇬");
  assert.equal(countryFlag("Nigeria"), "🇳🇬");
  assert.equal(countryFlag(""), "🌐");
});
