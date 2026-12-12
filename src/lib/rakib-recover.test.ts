import assert from "node:assert/strict";
import test from "node:test";
import { deferWalletReconcile, heldFulfilment, noteRakibDetail, rakibHoldKind, savedRakibDelivery } from "./rakib-recover.ts";

const delivery = "Activation details : proton-license\nEmail : ada@mail.com";

test("saved delivery is restored and a numeric order id is not treated as the product", () => {
  const held = `Supplier accepted the order.\nheld-fulfilment\n${delivery}`;
  assert.equal(heldFulfilment(held), delivery);
  assert.equal(savedRakibDelivery({ detail: held, providerOrderId: "77213" }), delivery);
  assert.equal(rakibHoldKind({ status: "needs_review", detail: held, providerOrderId: "77213", amount: 5000 }), "restore");
  assert.equal(rakibHoldKind({ status: "started", detail: held, providerOrderId: "77213", amount: 5000 }), "restore");
  assert.equal(savedRakibDelivery({ detail: "POST /buy product 128 qty 1 status 200", providerOrderId: "90" }), "");
  assert.equal(rakibHoldKind({ status: "needs_review", detail: "POST /buy product 128 qty 1 status 200", providerOrderId: "90", amount: 5000 }), "missing");
  assert.equal(rakibHoldKind({ status: "needs_review", detail: "POST /buy product 128 qty 1 status 0", providerOrderId: "", amount: 5000 }), "uncertain");
  assert.equal(rakibHoldKind({ status: "needs_review", detail: "timeout HTTP 0", providerOrderId: "90", amount: 5000 }), "ignore");
  assert.equal(rakibHoldKind({ status: "needs_review", detail: "rent timeout", providerOrderId: "", amount: 4500 }), "ignore");
  assert.equal(rakibHoldKind({ status: "failed", detail: held, providerOrderId: "90", amount: 5000 }), "ignore");
});

test("wallet reconcile skips a logs credential row and still accepts airtime", () => {
  const credential = "Activation details : proton-license";
  const logs = JSON.stringify({ title: "PIA", category: "vpn", code: credential });
  assert.equal(savedRakibDelivery({ detail: logs, providerOrderId: credential }), credential);
  assert.equal(deferWalletReconcile(logs, credential), true);
  const airtime = JSON.stringify({ title: "MTN Airtime", category: "airtime", code: "VLairtime123456" });
  assert.equal(deferWalletReconcile(airtime, "VLairtime123456"), false);
  const smm = JSON.stringify({ title: "Followers", category: "smm", code: "smm-order-88" });
  assert.equal(deferWalletReconcile(smm, "smm-order-88"), false);
  assert.equal(noteRakibDetail(heldFulfilment("") ? "" : `head\nheld-fulfilment\n${delivery}`, "delivery-attached").includes(delivery), true);
  assert.equal(noteRakibDetail(`head\nheld-fulfilment\n${delivery}`, "delivery-attached").includes("delivery-attached\nheld-fulfilment"), true);
});
