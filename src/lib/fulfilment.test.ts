import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { getSql } from "@/lib/db";
import { mergeMessages, parseFiveSimCheck, parseGetatextStatus, parseGetatextWebhook, purchaseView } from "@/lib/fulfilment";
import { acceptGetatextWebhook, markNeedsDelivery, rememberFulfilment, webhookHealth } from "@/lib/fulfilment.server";
import { paystackSignatureOk } from "@/lib/paystack-sign";

const orderId = "ord-fulfil-test";

async function cleanup() {
  const sql = await getSql();
  await sql.query("delete from shop_fulfilments where order_id = $1", [orderId]);
  await sql.query("delete from shop_webhook_events where provider = 'getatext' and (event_key like '900001:%' or summary like 'SMS 900001%' or summary = 'Rejected webhook' or summary = 'Unreadable payload' or error = 'Unmatched')");
}

test("purchase view shows only stored provider data", () => {
  const empty = purchaseView({ id: "a", category: "numbers", title: "WhatsApp", amount: 620, status: "waiting", phone: "", code: "should-not-show" });
  assert.equal(empty.phone, "");
  assert.equal(empty.code, "");
  assert.equal(empty.delivery.length, 0);
  assert.equal(empty.poll, false);
  assert.match(empty.note, /Nothing is shown until it arrives/);

  const base = { id: "b", category: "numbers", title: "WhatsApp", amount: 620, status: "waiting", phone: "+234800", providerOrderId: "55", country: "nigeria", service: "whatsapp" };
  const waiting = purchaseView(base);
  assert.equal(waiting.phone, "+234800");
  assert.equal(waiting.poll, true);
  assert.equal(waiting.country, "nigeria");
  assert.equal(waiting.cancellable, false);

  const server1 = purchaseView({ ...base, server: "Server 1" });
  assert.equal(server1.cancellable, true);
  assert.equal(server1.phase, "waiting");
  const coded = purchaseView({ ...base, server: "USA", status: "received", providerStatus: "active", code: "444", messages: [{ at: "", sender: "", text: "", code: "444" }] });
  assert.equal(coded.poll, true);
  assert.equal(coded.phase, "received");
  assert.equal(coded.cancellable, false);
  assert.equal(purchaseView({ ...base, server: "Server 2" }).cancellable, false);
  assert.equal(purchaseView({ ...base, server: "Server 3" }).cancellable, false);

  const done = purchaseView({ ...base, id: "c", providerStatus: "TIMEOUT" });
  assert.equal(done.phase, "expired");
  assert.equal(done.cancellable, false);
  assert.equal(done.poll, true);
  const settled = purchaseView({ ...base, id: "c", status: "refunded", providerStatus: "TIMEOUT" });
  assert.equal(settled.phase, "expired");
  assert.equal(settled.poll, false);

  const logs = purchaseView({ id: "d", category: "logs", title: "AccsZone Gmail", amount: 900, status: "completed", server: "AccsZone", providerOrderId: "az-42", delivery: "user@mail.com:secret-pass", detail: "Account format: Email : Password" });
  assert.deepEqual(logs.delivery, []);
  assert.equal(logs.server, "");
  assert.equal(logs.reference, "");
  assert.equal(logs.title, "Gmail");
  assert.equal(logs.accounts[0]?.fields[0]?.label, "Email");
  assert.equal(logs.accounts[0]?.fields[1]?.value, "secret-pass");
  assert.equal(JSON.stringify(logs).includes("user@mail.com:secret-pass"), false);
  assert.equal(JSON.stringify(logs).includes("az-42"), false);
  const admin = purchaseView({ id: "d2", category: "logs", title: "AccsZone Gmail", amount: 900, status: "completed", server: "AccsZone", providerOrderId: "az-42", delivery: "user@mail.com:secret-pass" }, [], { admin: true });
  assert.equal(admin.server, "AccsZone");
  assert.equal(admin.reference, "az-42");
  assert.deepEqual(admin.delivery, ["user@mail.com:secret-pass"]);
  assert.equal(logs.poll, false);
  const facebook = "buyer@example.com:fb-secret:mail-secret";
  const listing = "Account format: Facebook Email : Facebook Password : Email Password\nINTERNAL NOTE do not show this listing";
  const held = purchaseView({ id: "fb", category: "logs", title: "USA Facebook", service: "Facebook", amount: 1800, status: "completed", server: "AccsZone", providerOrderId: "az-fb", delivery: facebook, detail: listing });
  assert.equal(held.rawHeld, true);
  assert.deepEqual(held.delivery, []);
  assert.equal(held.accounts[0]?.layout, "facebook");
  assert.equal(held.accounts[0]?.fields[0]?.label, "User ID (Login ID)");
  assert.equal(held.accounts[0]?.fields[0]?.value, "buyer@example.com");
  assert.equal(held.accounts[0]?.fields[1]?.label, "Facebook Password");
  assert.equal(held.accounts[0]?.fields[1]?.value, "fb-secret");
  assert.equal(held.accounts[0]?.fields.find((field) => field.label === "Linked Email Password")?.value, "mail-secret");
  assert.equal(held.detail, "");
  assert.equal(JSON.stringify(held).includes("INTERNAL NOTE"), false);
  assert.equal(JSON.stringify(held).includes("az-fb"), false);
  assert.equal(JSON.stringify(held).includes(facebook), false);
  const heldAdmin = purchaseView({ id: "fb", category: "logs", title: "USA Facebook", service: "Facebook", amount: 1800, status: "completed", server: "AccsZone", providerOrderId: "az-fb", delivery: facebook, detail: listing }, [], { admin: true });
  assert.equal(heldAdmin.delivery[0], facebook);
  assert.match(heldAdmin.detail, /INTERNAL NOTE/);
  assert.equal(heldAdmin.reference, "az-fb");
  assert.equal(JSON.stringify(heldAdmin).includes("AccsZone sends"), false);

  const missing = purchaseView({ id: "miss", category: "logs", title: "Gmail", amount: 900, status: "completed", providerOrderId: "az-9", code: "az-9", detail: "Account format: Email : Password" });
  assert.deepEqual(missing.delivery, []);
  assert.equal(missing.accounts.length, 0);
  assert.match(missing.note, /no stored delivery/);
  assert.equal(JSON.stringify(missing).includes("az-9"), false);
  assert.equal(JSON.stringify(missing).includes("Account format"), false);

  const stored = { id: "hist", category: "logs", title: "Gmail", amount: 900, status: "completed", delivery: "user@mail.com:secret-pass", detail: "Account format: Email : Password\nINTERNAL NOTE keep" };
  const before = JSON.stringify(stored);
  const reread = purchaseView(stored);
  assert.equal(JSON.stringify(stored), before);
  assert.equal(reread.accounts[0]?.fields[1]?.value, "secret-pass");
  assert.equal(stored.delivery, "user@mail.com:secret-pass");

  const passwordLooksLikeFacebook = purchaseView({ id: "not-fb", category: "logs", title: "Instagram", service: "Instagram", amount: 900, status: "completed", delivery: "ada:fb-secret", detail: "Account format: Username : Password" });
  assert.equal(passwordLooksLikeFacebook.accounts[0]?.layout, undefined);
  assert.equal(passwordLooksLikeFacebook.accounts[0]?.fields[1]?.value, "fb-secret");
  assert.deepEqual(passwordLooksLikeFacebook.delivery, []);

  const unlabelled = purchaseView({ id: "raw", category: "logs", title: "Gmail", amount: 900, status: "completed", delivery: "ada:secret:extra", detail: "Account format: Username : Password" });
  assert.equal(unlabelled.accounts[0]?.fields[0]?.label, "Account details");
  assert.equal(unlabelled.accounts[0]?.fields[0]?.value, "ada:secret:extra");
  assert.equal(unlabelled.delivery.length, 0);
  const unlabelledAdmin = purchaseView({ id: "raw", category: "logs", title: "Gmail", amount: 900, status: "completed", delivery: "ada:secret:extra", detail: "Account format: Username : Password" }, [], { admin: true });
  assert.deepEqual(unlabelledAdmin.delivery, ["ada:secret:extra"]);
  const technical = purchaseView({ id: "html", category: "logs", title: "Gmail", amount: 900, status: "completed", delivery: "<html>secret</html>" });
  assert.equal(technical.accounts.length, 0);
  assert.match(technical.note, /could not be labelled/);
  assert.equal(JSON.stringify(technical).includes("<html>"), false);

  const pending = purchaseView({ id: "empty-text", category: "logs", title: "Gmail", amount: 900, status: "waiting", delivery: "" });
  assert.equal(pending.accounts.length, 0);
  assert.match(pending.note, /not ready/);

  const late = purchaseView({ id: "late", category: "vpn", title: "Outline", amount: 500, status: "completed", delivery: "ada:secret", detail: "Format: Username : Password" });
  assert.equal(late.accounts[0]?.fields[0]?.label, "Username");
  assert.equal(late.accounts[0]?.fields[1]?.value, "secret");
  assert.deepEqual(late.delivery, []);

  const older = purchaseView({ id: "old", userId: "ada", category: "logs", title: "Older", amount: 100, status: "completed", delivery: "older-secret" });
  const newer = purchaseView({ id: "new", userId: "bola", category: "logs", title: "Newer", amount: 100, status: "completed", delivery: "newer-secret" });
  assert.equal(JSON.stringify(older).includes("newer-secret"), false);
  assert.equal(JSON.stringify(newer).includes("older-secret"), false);
  assert.equal(JSON.stringify(older).includes("older-secret"), true);

  const fromCode = purchaseView({ id: "e", category: "data", title: "1GB", amount: 300, status: "completed", code: "VTU-REF-1" });
  assert.deepEqual(fromCode.delivery, ["VTU-REF-1"]);
});

test("parsers and message merge do not invent or duplicate SMS", () => {
  const five = parseFiveSimCheck({ status: "RECEIVED", phone: "+100", sms: [{ sender: "Google", text: "code 444", code: "444", created_at: "2026-01-01T00:00:00Z" }] });
  assert.equal(five.terminal, false);
  assert.equal(five.messages.length, 1);
  assert.equal(five.messages[0]?.code, "444");
  const again = mergeMessages(five.messages, five.messages);
  assert.equal(again.length, 1);

  const geta = parseGetatextStatus({ status: "active", number: "+1800", codes: ["111"], code: "111" });
  assert.equal(geta.terminal, false);
  assert.equal(geta.messages.length, 1);
  assert.equal(parseGetatextWebhook({ id: "12", number: "+1" }), null);
  assert.equal(parseGetatextWebhook({ id: "12", code: "999", number: "+1" })?.code, "999");
});

test("paystack signatures reject a forged body", () => {
  const raw = '{"event":"charge.success"}';
  const good = createHmac("sha512", "secret").update(raw).digest("hex");
  assert.equal(paystackSignatureOk(raw, good, "secret"), true);
  assert.equal(paystackSignatureOk(raw, good, "other"), false);
  assert.equal(paystackSignatureOk(raw + " ", good, "secret"), false);
  assert.equal(paystackSignatureOk(raw, "", "secret"), false);
  assert.equal(paystackSignatureOk(raw, good, ""), false);
});

test("getatext webhook rejects a bad token and stores one SMS", async () => {
  const previous = process.env.GETATEXT_WEBHOOK_TOKEN;
  await cleanup();
  try {
    delete process.env.GETATEXT_WEBHOOK_TOKEN;
    const closed = await acceptGetatextWebhook("anything", { id: "900001", code: "222" });
    assert.equal(closed.http, 503);

    process.env.GETATEXT_WEBHOOK_TOKEN = "test-token";
    const forged = await acceptGetatextWebhook("wrong", { id: "900001", code: "222" });
    assert.equal(forged.http, 401);
    const missing = await acceptGetatextWebhook("test-token", { hello: true });
    assert.equal(missing.http, 400);
    const unmatched = await acceptGetatextWebhook("test-token", { id: "900001", code: "222", number: "+1800555" });
    assert.equal(unmatched.http, 202);

    await rememberFulfilment({
      orderId,
      userId: "fulfil-user",
      category: "usa",
      title: "USA Google",
      providerId: "p1",
      provider: "getatext.com",
      providerRef: "900001",
      phone: "+1800555",
      country: "usa",
      service: "google",
      delivery: "",
      status: "waiting",
    });
    const accepted = await acceptGetatextWebhook("test-token", { id: "900001", code: "222", number: "+1800555", service_name: "Google", received_at: "2026-01-02T00:00:00Z" });
    assert.equal(accepted.http, 200);
    assert.equal(accepted.duplicate, false);
    const duplicate = await acceptGetatextWebhook("test-token", { id: "900001", code: "222", number: "+1800555", service_name: "Google", received_at: "2026-01-02T00:00:00Z" });
    assert.equal(duplicate.http, 200);
    assert.equal(duplicate.duplicate, true);
    const sql = await getSql();
    const rows = await sql.query<{ messages: string }>("select messages from shop_fulfilments where order_id = $1", [orderId]);
    const messages = JSON.parse(rows[0]?.messages || "[]") as Array<{ code: string }>;
    assert.equal(messages.length, 1);
    assert.equal(messages[0]?.code, "222");

    const health = await webhookHealth();
    const geta = health.find((row) => row.id === "getatext");
    const five = health.find((row) => row.id === "5sim");
    assert.equal(geta?.health, "Configured but untested");
    assert.equal(five?.health, "Unsupported by provider");
    assert.equal(health.some((row) => row.health === "Working" && row.id === "getatext"), false);
  } finally {
    if (previous == null) delete process.env.GETATEXT_WEBHOOK_TOKEN;
    else process.env.GETATEXT_WEBHOOK_TOKEN = previous;
    await cleanup();
  }
});

test("an empty completed logs fulfilment is flagged and a stored delivery is not rewritten", async () => {
  const sql = await getSql();
  const id = "ord-needs-delivery";
  const missing = "ord-needs-delivery-absent";
  await sql.query("delete from shop_fulfilments where order_id = $1 or order_id = $2", [id, missing]);
  try {
    await markNeedsDelivery(missing);
    const none = await sql.query<{ order_id: string }>("select order_id from shop_fulfilments where order_id = $1", [missing]);
    assert.equal(none.length, 0);
    await rememberFulfilment({
      orderId: id,
      userId: "fulfil-user",
      category: "logs",
      title: "Gmail",
      providerId: "",
      provider: "supplier",
      providerRef: "ref-1",
      phone: "",
      country: "",
      service: "gmail",
      delivery: "",
      status: "completed",
    });
    await markNeedsDelivery(id);
    const flagged = await sql.query<{ status: string; delivery: string }>("select status, delivery from shop_fulfilments where order_id = $1", [id]);
    assert.equal(flagged[0]?.status, "needs_delivery");
    assert.equal(flagged[0]?.delivery, "");
    await rememberFulfilment({
      orderId: id,
      userId: "fulfil-user",
      category: "logs",
      title: "Gmail",
      providerId: "",
      provider: "supplier",
      providerRef: "ref-1",
      phone: "",
      country: "",
      service: "gmail",
      delivery: "kept-secret",
      status: "completed",
    });
    await markNeedsDelivery(id);
    const kept = await sql.query<{ status: string; delivery: string }>("select status, delivery from shop_fulfilments where order_id = $1", [id]);
    assert.equal(kept[0]?.delivery, "kept-secret");
    assert.equal(kept[0]?.status, "completed");
  } finally {
    await sql.query("delete from shop_fulfilments where order_id = $1 or order_id = $2", [id, missing]);
  }
});
