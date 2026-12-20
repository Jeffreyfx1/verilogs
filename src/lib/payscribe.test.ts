import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import test from "node:test";
import {
  activeDepositProvider,
  hostedPayscribeUrl,
  payscribeOutboundSecret,
  payscribePhone,
  readPayscribeAccount,
  readPayscribeCheckout,
  readPayscribeEnv,
  readPayscribeVerification,
  payscribeAuthState,
  payscribeProviderNote,
  payscribeRequestSignature,
  verifyPayscribeWebhook,
} from "@/lib/payscribe";

test("sandbox and live secrets stay on the matching host", () => {
  const sandboxLive = readPayscribeEnv({ PAYSCRIBE_ENV: "sandbox", PAYSCRIBE_SECRET_KEY: "ps_sk_live_blocked" });
  assert.equal(sandboxLive.checkoutReady, false);
  assert.equal(sandboxLive.baseUrl, "https://sandbox.payscribe.ng/api/v1/");
  assert.equal(payscribeOutboundSecret({ PAYSCRIBE_ENV: "sandbox", PAYSCRIBE_SECRET_KEY: "ps_sk_live_blocked" }), "");
  const liveTest = readPayscribeEnv({ PAYSCRIBE_ENV: "live", PAYSCRIBE_SECRET_KEY: "sk_test_blocked" });
  assert.equal(liveTest.checkoutReady, false);
  assert.equal(payscribeOutboundSecret({ PAYSCRIBE_ENV: "live", PAYSCRIBE_SECRET_KEY: "sk_test_blocked" }), "");
  const sandbox = readPayscribeEnv({ PAYSCRIBE_ENV: "sandbox", PAYSCRIBE_SECRET_KEY: "ps_sk_test_ok", PAYSCRIBE_SIGNING_SECRET: "do-not-send" });
  assert.equal(sandbox.checkoutReady, true);
  assert.equal(sandbox.signingSecretSet, true);
  assert.equal(payscribeOutboundSecret({ PAYSCRIBE_ENV: "sandbox", PAYSCRIBE_SECRET_KEY: "ps_sk_test_ok", PAYSCRIBE_SIGNING_SECRET: "do-not-send" }), "ps_sk_test_ok");
  const unknown = payscribeOutboundSecret({ PAYSCRIBE_ENV: "sandbox", PAYSCRIBE_SECRET_KEY: "merchant-key" });
  assert.equal(unknown, "merchant-key");
  assert.equal(readPayscribeEnv({ PAYSCRIBE_ENV: "live", PAYSCRIBE_SECRET_KEY: "merchant-key" }).baseUrl, "https://api.payscribe.ng/api/v1/");
  assert.equal(activeDepositProvider({}), "payscribe");
  assert.equal(activeDepositProvider({ ACTIVE_DEPOSIT_PROVIDER: "flutterwave" }), "payscribe");
  assert.equal(activeDepositProvider({ ACTIVE_DEPOSIT_PROVIDER: "paystack" }), "payscribe");
});

test("phone and account parsers do not invent values", () => {
  assert.equal(payscribePhone("08031234567"), "08031234567");
  assert.equal(payscribePhone("2348031234567"), "08031234567");
  assert.equal(payscribePhone("+2348031234567"), "08031234567");
  assert.equal(payscribePhone("12345"), "");
  const missing = readPayscribeAccount({ data: { details: { account: { bank_name: "Mock Bank", account_name: "Should Not Appear" } } } });
  assert.equal(missing.ok, false);
  assert.equal(missing.details, null);
  const present = readPayscribeAccount({
    data: { details: { account: { account_number: "0123456789", bank_name: "Mock Bank", account_name: "VERILOGS" }, expiry_date: "2026-12-20 01:00:00", trans_id: "txn_1" } },
  });
  assert.equal(present.details?.account, "0123456789");
  assert.equal(present.details?.bank, "Mock Bank");
  assert.equal(present.details?.accountName, "VERILOGS");
  assert.equal(present.details?.expiresAt, "2026-12-20 01:00:00");
  assert.equal(present.details?.note, "");
  const shadowed = readPayscribeAccount({
    data: { status: "ok" },
    message: { details: { account: { account_number: "5031240100", bank: "PalmPay", account_name: "VERILOGS" }, trans_id: "txn_2" } },
  });
  assert.equal(shadowed.details?.account, "5031240100");
  assert.equal(shadowed.details?.bank, "PalmPay");
  const flat = readPayscribeAccount({ status: true, data: { account_number: "5300000217", bank_name: "9PSB" } });
  assert.equal(flat.details?.account, "5300000217");
  assert.equal(flat.details?.bank, "9PSB");
  const textAccount = readPayscribeAccount({ data: { details: { account: "0123456789", bank_name: "Mock Bank" } } });
  assert.equal(textAccount.details?.account, "0123456789");
  assert.equal(readPayscribeAccount({ data: { number: "0123456789", bank_name: "Mock Bank" } }).ok, false);
  const official = readPayscribeAccount({
    message: { details: { account_number: "0987654321", customer: { id: "cus_456", name: "John Doe" } } },
  });
  assert.equal(official.ok, true);
  assert.equal(official.details?.account, "0987654321");
  assert.equal(official.details?.bank, "");
  assert.equal(official.details?.accountName, "");
  const listed = readPayscribeAccount({
    status: true,
    status_code: 200,
    message: { details: { account: [{ account: "5031240100", bank: "9PSB" }], customer: { name: "Ada Lovelace" } } },
  });
  assert.equal(listed.details?.account, "5031240100");
  assert.equal(listed.details?.bank, "9PSB");
  assert.equal(readPayscribeAccount({ status: false, description: "Virtual account is not enabled", message: { details: { account_number: "0987654321" } } }).ok, false);
  assert.equal(readPayscribeAccount({ status_code: 400, message: { details: { account_number: "0987654321", bank: "9PSB" } } }).ok, false);
});

test("hosted checkout accepts only checkout.payscribe.co", () => {
  assert.equal(hostedPayscribeUrl("https://checkout.payscribe.co/pay/tok"), "https://checkout.payscribe.co/pay/tok");
  assert.equal(hostedPayscribeUrl("http://checkout.payscribe.co/pay/tok"), "");
  assert.equal(hostedPayscribeUrl("https://evil.example/checkout.payscribe.co"), "");
  assert.equal(readPayscribeCheckout({ data: { token: "tok", canvas_url: "https://checkout.payscribe.co/pay/tok" } })?.url, "https://checkout.payscribe.co/pay/tok");
  assert.equal(readPayscribeCheckout({ data: { token: "tok", canvas_url: "https://checkout.flutterwave.com/pay/tok" } }), null);
});

test("webhook signatures and requery states fail closed", () => {
  const raw = JSON.stringify({ event_type: "accounts.payment.status", ref: "ps_aaaaaaaaaaaaaaaaaaaaaaaa", trans_id: "txn_1" });
  const secret = "ps_sk_test_hook";
  const good = createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(verifyPayscribeWebhook(raw, good, [secret]), true);
  assert.equal(verifyPayscribeWebhook(raw, "ab".repeat(32), [secret]), false);
  const stale = String(Math.floor(Date.now() / 1000) - 400);
  const stamped = createHmac("sha256", secret).update(`${stale}.${raw}`).digest("hex");
  assert.equal(verifyPayscribeWebhook(raw, stamped, [secret], stale), false);
  assert.equal(verifyPayscribeWebhook(raw, good, [secret], stale), false);
  const fresh = String(Math.floor(Date.now() / 1000));
  const freshSig = createHmac("sha256", secret).update(`${fresh}.${raw}`).digest("hex");
  assert.equal(verifyPayscribeWebhook(raw, freshSig, [secret], fresh), true);
  const pending = readPayscribeVerification(201, { status: true, data: { status: "success", amount: 1000 } });
  assert.equal(pending.state, "pending");
  const success = readPayscribeVerification(200, { status: true, status_code: 200, data: { status: "success", amount: 1000, currency: "NGN", trans_id: "txn_1", ref: "ps_aaaaaaaaaaaaaaaaaaaaaaaa" } });
  assert.equal(success.state, "success");
  assert.equal(success.tx?.amount, 1000);
  const bare = readPayscribeVerification(200, { status: true, data: { status: "success", currency: "NGN" } });
  assert.equal(bare.tx?.amount, null);
  assert.equal(readPayscribeVerification(200, { data: { status: "mystery", amount: 10 } }).state, "pending");
  assert.equal(readPayscribeVerification(404, {}).state, "not_found");
  assert.equal(readPayscribeVerification(401, {}).state, "unavailable");
  assert.equal(readPayscribeVerification(500, {}).state, "unavailable");
});

test("outbound signing uses the published five-line string and does not replace the API secret", () => {
  const body = JSON.stringify({ account_type: "dynamic" });
  const bodyHash = createHash("sha256").update(body).digest("hex");
  const expected = createHmac("sha256", "pss_test_demo").update(["1712745600", "abc123noncehex0000", "POST", "/api/v1/collections/virtual-accounts/create", bodyHash].join("\n")).digest("hex");
  assert.equal(payscribeRequestSignature({
    secret: "pss_test_demo",
    method: "post",
    path: "/api/v1/collections/virtual-accounts/create",
    body,
    timestamp: "1712745600",
    nonce: "abc123noncehex0000",
  }), expected);
  assert.equal(payscribeOutboundSecret({ PAYSCRIBE_ENV: "sandbox", PAYSCRIBE_SECRET_KEY: "ps_sk_test_ok", PAYSCRIBE_SIGNING_SECRET: "pss_test_demo" }), "ps_sk_test_ok");
  assert.equal(payscribeOutboundSecret({ PAYSCRIBE_ENV: "live", PAYSCRIBE_SECRET_KEY: "pk_live_public" }), "");
  assert.equal(readPayscribeEnv({ PAYSCRIBE_ENV: "live", PAYSCRIBE_SECRET_KEY: "pk_live_public" }).checkoutReady, false);
  assert.equal(payscribeProviderNote({ status: false, errors: { "customer.phone": ["The phone format is invalid."] } }), "customer.phone: The phone format is invalid.");
  assert.equal(payscribeProviderNote({ errors: { order: ["The order field is required."] } }), "order: The order field is required.");
  assert.equal(payscribeProviderNote({ error: { phone: "The phone field is required." } }), "phone: The phone field is required.");
  assert.equal(payscribeProviderNote({ status: true, description: "created", message: { details: { account_number: "0123456789" } } }), "created");
  assert.match(payscribeProviderNote("<html><body>Bad Request</body></html>"), /Bad Request/);
  assert.equal(payscribeProviderNote("<html>bearer ps_sk_live_secret</html>").includes("ps_sk_live_"), false);
  assert.equal(payscribeAuthState(200, { status: false, description: "Your server IP address (1.2.3.4) is not whitelisted", status_code: 403 }), "rejected");
  assert.equal(payscribeAuthState(200, { status: false, description: "Request signing is turned on for this API key, so X-Payscribe-Timestamp, X-Payscribe-Nonce and X-Payscribe-Signature are required.", status_code: 401 }), "rejected");
  assert.equal(payscribeAuthState(404, { status: false, description: "Transaction not found", status_code: 404 }), "ok");
  const raw = JSON.stringify({ event_type: "accounts.payment.status", ref: "ps_bbbbbbbbbbbbbbbbbbbbbbbb" });
  const eventId = "3f8a2e1b-1111-2222-3333-444455556666";
  const fresh = String(Math.floor(Date.now() / 1000));
  const v1 = `v1=${createHmac("sha256", "ps_sk_test_hook").update(`${fresh}.${eventId}.${raw}`).digest("hex")}`;
  assert.equal(verifyPayscribeWebhook(raw, v1, ["ps_sk_test_hook"], fresh, eventId), true);
});
