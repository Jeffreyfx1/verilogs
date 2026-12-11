import assert from "node:assert/strict";
import test from "node:test";
import { airtimeSalesOpen, historyFilterFromHash, isRawFacebookDelivery, isRetiredBill, listPurchases, logsPurchaseDetail, mergeStoredDelivery, orderQuantity, pagePurchases, purchaseAccess, purchaseStatusLabel, purchaseTypeLabel, smmSalesOpen, verifiedDeliveryText, type HistoryOrder } from "./purchase-history.ts";

const rows: HistoryOrder[] = [
  { id: "log-1", userId: "ada", category: "logs", title: "Facebook followers pack", amount: 1500, status: "completed", createdAt: "2026-11-01T10:00:00.000Z", detail: "pack" },
  { id: "vpn-1", userId: "ada", category: "vpn", title: "Month VPN", amount: 4000, status: "waiting", createdAt: "2026-11-02T10:00:00.000Z", detail: JSON.stringify({ quantity: 2 }) },
  { id: "num-1", userId: "ada", category: "numbers", title: "WhatsApp USA", amount: 900, status: "received", createdAt: "2026-11-03T10:00:00.000Z", phone: "+15550001", code: "1234" },
  { id: "rent-1", userId: "ada", category: "rent", title: "Rent Telegram", amount: 2500, status: "refunded", createdAt: "2026-11-04T10:00:00.000Z", phone: "+447700900" },
  { id: "smm-1", userId: "ada", category: "smm", title: "Instagram likes", amount: 800, status: "completed", createdAt: "2026-11-05T10:00:00.000Z", detail: JSON.stringify({ quantity: 1000 }) },
  { id: "data-1", userId: "ada", category: "data", title: "MTN 1GB", amount: 500, status: "completed", createdAt: "2026-11-06T10:00:00.000Z" },
  { id: "bill-1", userId: "ada", category: "cable", title: "DStv Padi", amount: 2500, status: "completed", createdAt: "2026-10-01T10:00:00.000Z" },
  { id: "log-1", userId: "ada", category: "logs", title: "Facebook followers pack", amount: 9999, status: "completed", createdAt: "2026-11-01T10:00:00.000Z" },
  { id: "other-user", userId: "bola", category: "logs", title: "Secret pack", amount: 5000, status: "completed", createdAt: "2026-11-07T10:00:00.000Z" },
];

test("purchase history keeps one user's real orders and their statuses", () => {
  const all = listPurchases(rows, { userId: "ada", filter: "all" });
  assert.deepEqual(all.map((row) => row.id), ["data-1", "smm-1", "rent-1", "num-1", "vpn-1", "log-1", "bill-1"]);
  assert.equal(all.find((row) => row.id === "log-1")?.amount, 1500);
  assert.equal(all.find((row) => row.id === "rent-1")?.status, "refunded");
  assert.equal(all.find((row) => row.id === "vpn-1")?.status, "waiting");
  assert.equal(listPurchases(rows, { userId: "bola", filter: "all" }).some((row) => row.userId === "ada"), false);
});

test("filters and search cover logs, vpn, numbers and other products", () => {
  assert.deepEqual(listPurchases(rows, { userId: "ada", filter: "logs" }).map((row) => row.id), ["log-1"]);
  assert.deepEqual(listPurchases(rows, { userId: "ada", filter: "vpn" }).map((row) => row.id), ["vpn-1"]);
  assert.deepEqual(listPurchases(rows, { userId: "ada", filter: "numbers" }).map((row) => row.id), ["rent-1", "num-1"]);
  assert.deepEqual(listPurchases(rows, { userId: "ada", filter: "bought" }).map((row) => row.id), ["num-1"]);
  assert.deepEqual(listPurchases(rows, { userId: "ada", filter: "data" }).map((row) => row.id), ["data-1"]);
  assert.deepEqual(listPurchases(rows, { userId: "ada", filter: "rent" }).map((row) => row.id), ["rent-1"]);
  assert.deepEqual(listPurchases(rows, { userId: "ada", filter: "other" }).map((row) => row.id), ["data-1", "smm-1", "bill-1"]);
  assert.deepEqual(listPurchases(rows, { userId: "ada", filter: "all", q: "whatsapp" }).map((row) => row.id), ["num-1"]);
  assert.equal(purchaseTypeLabel("logs"), "Logs");
  assert.equal(purchaseTypeLabel("smm"), "SMM");
  assert.equal(orderQuantity(JSON.stringify({ quantity: 1000 })), 1000);
  assert.equal(orderQuantity("plain description"), 1);
  assert.equal(orderQuantity('{"quantity":2}\nAccount format:\nUsername : Password'), 2);
  assert.equal(logsPurchaseDetail("Ready.\nAccount format:\nUsername : Password\nINTERNAL NOTE hide", 2), '{"quantity":2}\nAccount format:\nUsername : Password');
  assert.equal(logsPurchaseDetail("No format here", 1), "");
  const page = pagePurchases(listPurchases(rows, { userId: "ada", filter: "all" }), 2, 1);
  assert.equal(page.rows.length, 2);
  assert.equal(page.more, true);
  assert.equal(historyFilterFromHash("bills"), "all");
  assert.equal(historyFilterFromHash("numbers"), "numbers");
  assert.equal(historyFilterFromHash("rent"), "rent");
  assert.equal(historyFilterFromHash("data"), "data");
  assert.equal(historyFilterFromHash("usa"), "bought");
  assert.equal(purchaseTypeLabel("rent"), "Rent");
  assert.equal(purchaseStatusLabel({ status: "waiting", category: "numbers" }), "Waiting for SMS");
  assert.equal(purchaseStatusLabel({ status: "completed", category: "data" }), "Completed");
  assert.equal(purchaseStatusLabel({ status: "waiting", category: "data" }), "Processing");
  assert.equal(purchaseStatusLabel({ status: "refunded", category: "numbers", providerStatus: "CANCELED" }), "Cancelled");
  assert.equal(purchaseStatusLabel({ status: "refunded", category: "data" }), "Refunded");
  assert.equal(purchaseStatusLabel({ status: "waiting", category: "numbers", providerStatus: "FAILED" }), "Failed");
  assert.equal(purchaseStatusLabel({ status: "waiting", category: "rent", expiresAt: "2020-01-01T00:00:00.000Z" }), "Waiting for SMS");
  assert.equal(purchaseStatusLabel({ status: "waiting", category: "usa", providerStatus: "expired" }), "Expired");
  assert.equal(purchaseStatusLabel({ status: "received", category: "numbers", code: "1234" }), "OTP received");
  assert.equal(purchaseStatusLabel({ status: "completed", category: "logs", delivery: "" }), "Delivery needs support");
  assert.equal(purchaseStatusLabel({ status: "completed", category: "logs", delivery: "user:pass" }), "Completed");
  assert.equal(purchaseStatusLabel({ status: "completed", category: "vpn", code: "az-1", providerOrderId: "az-1" }), "Delivery needs support");
  assert.equal(purchaseStatusLabel({ status: "completed", category: "logs", delivery: "", code: "legacy", providerOrderId: "az-1" }), "Completed");
});

test("airtime and SMM sales stay closed and bill categories cannot be bought", () => {
  assert.equal(airtimeSalesOpen(), false);
  assert.equal(smmSalesOpen(), false);
  for (const category of ["cable", "electricity", "exam", "giftcard", "betting"]) assert.equal(isRetiredBill(category), true);
  for (const category of ["logs", "vpn", "numbers", "data", "smm", "airtime"]) assert.equal(isRetiredBill(category), false);
});

test("facebook account deliveries are held raw and follower packs are not", () => {
  assert.equal(isRawFacebookDelivery({ category: "logs", title: "USA Facebook", detail: "Account format: Facebook Email : Facebook Password" }), true);
  assert.equal(isRawFacebookDelivery({ category: "logs", title: "Facebook followers pack", detail: "pack" }), false);
  assert.equal(isRawFacebookDelivery({ category: "logs", title: "Gmail", detail: "Account format: Email : Password" }), false);
  assert.equal(isRawFacebookDelivery({ category: "numbers", title: "Facebook" }), false);
});

test("logs delivery stays on its own order and a refresh cannot wipe it", () => {
  assert.equal(verifiedDeliveryText({ category: "logs", delivery: "user:pass", code: "az-1", providerOrderId: "az-1" }), "user:pass");
  assert.equal(verifiedDeliveryText({ category: "logs", delivery: "", code: "az-1", providerOrderId: "az-1" }), "");
  assert.equal(verifiedDeliveryText({ category: "logs", delivery: "", code: "legacy-pass", providerOrderId: "az-1" }), "legacy-pass");
  assert.equal(verifiedDeliveryText({ category: "logs", detail: "shared listing" } as { category: string }), "");
  assert.equal(mergeStoredDelivery("stored-secret", ""), "stored-secret");
  assert.equal(mergeStoredDelivery("stored-secret", "other-order"), "stored-secret");
  assert.equal(mergeStoredDelivery("", "same-order-fulfilment"), "same-order-fulfilment");
  assert.equal(purchaseAccess({ userId: "ada" }, { id: "ada", role: "customer" }), true);
  assert.equal(purchaseAccess({ userId: "ada" }, { id: "bola", role: "customer" }), false);
  assert.equal(purchaseAccess({ userId: "ada" }, { id: "admin", role: "admin" }), true);
  assert.equal(purchaseAccess(null, { id: "ada", role: "customer" }), false);
});
