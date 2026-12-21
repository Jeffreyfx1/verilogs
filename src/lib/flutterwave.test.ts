import assert from "node:assert/strict";
import test from "node:test";
import {
  FLUTTERWAVE_PAYMENTS_URL,
  flutterwaveHashOk,
  flutterwaveVerifyByIdUrl,
  flutterwaveVerifyByReferenceUrl,
  flutterwaveWebhookHttp,
  hostedCheckoutUrl,
  customerCanFund,
  flutterwaveAuthState,
  flutterwaveBearer,
  flutterwaveOutboundSecret,
  normalizeFlutterwaveKey,
  readFlutterwaveEnv,
  readFlutterwaveWebhook,
  readSafeTransaction,
  readBankTransferCharge,
  flutterwavePhone,
  flutterwaveFullName,
  flutterwaveNarration,
  parseFlutterwaveExpiry,
  transferCustomerStatus,
  sameNaira,
  verifyFlutterwaveWebhook,
} from "@/lib/flutterwave";
import { createHmac } from "node:crypto";

test("sandbox accepts a test secret and rejects a live secret", () => {
  const sandbox = readFlutterwaveEnv({ FLW_ENV: "sandbox", FLW_SECRET_KEY: "FLWSECK_TEST-sandbox", FLW_PUBLIC_KEY: "FLWPUBK_TEST-sandbox", FLW_SECRET_HASH: "hash" });
  assert.equal(sandbox.checkoutReady, true);
  assert.equal(sandbox.mode, "sandbox");
  assert.equal(sandbox.secretKeyMode, "test");
  assert.equal(sandbox.publicKeyMode, "test");
  assert.equal(sandbox.secretHashSet, true);
  assert.equal(sandbox.credentialsMatch, true);
  const noPublic = readFlutterwaveEnv({ FLW_ENV: "sandbox", FLW_SECRET_KEY: "FLWSECK_TEST-sandbox", FLW_SECRET_HASH: "hash" });
  assert.equal(noPublic.publicKeySet, false);
  assert.equal(noPublic.checkoutReady, true);
  assert.equal(noPublic.credentialsMatch, true);
  const badPublic = readFlutterwaveEnv({ FLW_ENV: "sandbox", FLW_SECRET_KEY: "FLWSECK_TEST-sandbox", FLW_PUBLIC_KEY: "not-a-public-key" });
  assert.equal(badPublic.checkoutReady, true);
  assert.equal(badPublic.publicKeyMode, "unknown");
  assert.match(badPublic.publicWarning, /does not turn payments off/);
  const liveKey = readFlutterwaveEnv({ FLW_ENV: "sandbox", FLW_SECRET_KEY: "FLWSECK-live" });
  assert.equal(liveKey.checkoutReady, false);
  assert.match(liveKey.reason, /sandbox/);
  assert.equal(readFlutterwaveEnv({}).checkoutReady, false);
});

test("live mode accepts a live secret and rejects a test secret", () => {
  const live = readFlutterwaveEnv({ FLW_ENV: "live", FLW_SECRET_KEY: "FLWSECK-live", FLW_PUBLIC_KEY: "FLWPUBK-live", FLW_SECRET_HASH: "hash" });
  assert.equal(live.checkoutReady, true);
  assert.equal(live.secretKeyMode, "live");
  const testKey = readFlutterwaveEnv({ FLW_ENV: "production", FLW_SECRET_KEY: "FLWSECK_TEST-sandbox" });
  assert.equal(testKey.checkoutReady, false);
  assert.equal(testKey.mode, "live");
  const quoted = readFlutterwaveEnv({ FLW_ENV: "sandbox", FLW_SECRET_KEY: '"FLWSECK_TEST-sandbox"', FLW_PUBLIC_KEY: "'FLWPUBK_TEST-sandbox'" });
  assert.equal(quoted.checkoutReady, true);
  assert.equal(quoted.secretKeyMode, "test");
  assert.equal(flutterwaveBearer({ FLW_SECRET_KEY: '"FLWSECK_TEST-sandbox"' }), "FLWSECK_TEST-sandbox");
  const pasted = readFlutterwaveEnv({ FLW_ENV: "sandbox", FLW_SECRET_KEY: "FLW_SECRET_KEY=FLWSECK_TEST-sandbox-demo-X", FLW_PUBLIC_KEY: "\u200BFLWPUBK-live" });
  assert.equal(pasted.secretKeyMode, "test");
  assert.equal(pasted.checkoutReady, true);
  assert.match(pasted.publicWarning, /live key/);
  const encryption = readFlutterwaveEnv({ FLW_ENV: "sandbox", FLW_SECRET_KEY: "FLWSECK_TESTd4e8encryptionkey" });
  assert.equal(encryption.secretKeyMode, "unknown");
  assert.equal(encryption.checkoutReady, true);
  assert.equal(encryption.reason, "");
  assert.match(encryption.secretNote, /encryption key/i);
  const alias = readFlutterwaveEnv({ FLUTTERWAVE_ENV: "sandbox", FLUTTERWAVE_SECRET_KEY: "FLWSECK_TEST-sandbox", FLUTTERWAVE_PUBLIC_KEY: "FLWPUBK_TEST-sandbox", FLUTTERWAVE_WEBHOOK_SECRET: "alias-hash" });
  assert.equal(alias.checkoutReady, true);
  assert.equal(alias.secretHashSet, true);
  assert.equal(flutterwaveOutboundSecret({ FLUTTERWAVE_ENV: "sandbox", FLUTTERWAVE_SECRET_KEY: "FLWSECK_TEST-sandbox" }), "FLWSECK_TEST-sandbox");
  assert.equal(flutterwaveBearer({ FLW_SECRET_KEY: "FLWSECK_TEST-keep", FLUTTERWAVE_SECRET_KEY: "FLWSECK_TEST-other" }), "FLWSECK_TEST-keep");
  assert.equal(customerCanFund(encryption, "ok"), true);
  assert.equal(customerCanFund(encryption, "rejected"), false);
  const unrecognized = readFlutterwaveEnv({ FLW_ENV: '"sandbox"', FLW_SECRET_KEY: "not-the-encryption-key", FLW_PUBLIC_KEY: "'also-not-a-public-key'" });
  assert.equal(unrecognized.mode, "sandbox");
  assert.equal(unrecognized.secretKeyMode, "unknown");
  assert.equal(unrecognized.publicKeyMode, "unknown");
  assert.equal(unrecognized.checkoutReady, true);
  assert.equal(customerCanFund(unrecognized, "unreachable"), false);
  assert.equal(flutterwaveAuthState(200, { status: "success", message: "Transactions fetched" }), "ok");
  assert.equal(flutterwaveAuthState(404, { status: "error", message: "No transactions found" }), "ok");
  assert.equal(flutterwaveAuthState(401, { status: "error", message: "Invalid authorization key" }), "rejected");
  assert.equal(flutterwaveAuthState(200, { status: "error", message: "Invalid authorization key" }), "rejected");
  assert.equal(flutterwaveAuthState(500, { status: "error", message: "temporarily unavailable" }), "unreachable");
  assert.equal(normalizeFlutterwaveKey("Bearer FLWSECK_LIVE-abc", "secret").startsWith("FLWSECK_LIVE-"), true);
  assert.equal(customerCanFund(quoted, "ok"), true);
  assert.equal(customerCanFund(quoted, "rejected"), false);
  assert.equal(customerCanFund(readFlutterwaveEnv({ FLW_ENV: "sandbox", FLW_SECRET_KEY: "FLWSECK-live" }), "ok"), false);
  assert.equal(flutterwaveOutboundSecret({ FLW_ENV: "sandbox", FLW_SECRET_KEY: "FLWSECK-live" }), "");
  assert.equal(flutterwaveOutboundSecret({ FLW_ENV: "sandbox", FLW_SECRET_KEY: "FLWSECK_TEST-sandbox" }), "FLWSECK_TEST-sandbox");
  assert.equal(flutterwaveOutboundSecret({ FLW_ENV: "live", FLW_SECRET_KEY: "FLWSECK_TEST-sandbox" }), "");
  assert.equal(flutterwaveOutboundSecret({ FLW_ENV: "live", FLW_SECRET_KEY: "FLWSECK-live" }), "FLWSECK-live");
  assert.equal(new URL(FLUTTERWAVE_PAYMENTS_URL).host, "api.flutterwave.com");
  assert.equal(new URL(flutterwaveVerifyByIdUrl("1")).host, "api.flutterwave.com");
});

test("webhook hash comparison is exact and trims a copied newline", () => {
  assert.equal(flutterwaveHashOk("verilogs-hash", "verilogs-hash"), true);
  assert.equal(flutterwaveHashOk("verilogs-hash", "verilogs-hash\n"), true);
  assert.equal(flutterwaveHashOk("verilogs-hash", '"verilogs-hash"'), true);
  assert.equal(flutterwaveHashOk("", "verilogs-hash"), false);
  assert.equal(flutterwaveHashOk("short", "verilogs-hash"), false);
  assert.equal(flutterwaveHashOk("verilogs-hash", "other-hash"), false);
});

test("webhook verification accepts verif-hash or flutterwave-signature and rejects unsigned calls", () => {
  const raw = JSON.stringify({ event: "charge.completed" });
  assert.equal(verifyFlutterwaveWebhook(raw, [{ name: "verif-hash", value: "hash" }], "hash").ok, true);
  assert.equal(verifyFlutterwaveWebhook(raw, [{ name: "Verif-Hash", value: " hash " }], "FLW_SECRET_HASH=hash").ok, true);
  assert.equal(verifyFlutterwaveWebhook(raw, [], "hash").reason, "header-missing");
  assert.equal(verifyFlutterwaveWebhook(raw, [{ name: "verif-hash", value: "hash" }], "").reason, "hash-missing");
  const mac = createHmac("sha256", "hash").update(raw).digest("base64");
  assert.equal(verifyFlutterwaveWebhook(raw, [{ name: "flutterwave-signature", value: mac }], "hash").ok, true);
  assert.equal(verifyFlutterwaveWebhook(raw, [{ name: "flutterwave-signature", value: "hash" }], "hash").ok, true);
  assert.equal(verifyFlutterwaveWebhook(raw, [{ name: "flutterwave-signature", value: "nope" }], "hash").ok, false);
  const wrongVerif = verifyFlutterwaveWebhook(raw, [{ name: "verif-hash", value: "nope" }, { name: "flutterwave-signature", value: mac }], "hash");
  assert.equal(wrongVerif.ok, false);
  assert.equal(wrongVerif.header, "verif-hash");
});

test("verify URLs are the documented Flutterwave v3 paths", () => {
  assert.equal(FLUTTERWAVE_PAYMENTS_URL, "https://api.flutterwave.com/v3/payments");
  assert.equal(flutterwaveVerifyByIdUrl("288200108"), "https://api.flutterwave.com/v3/transactions/288200108/verify");
  assert.equal(flutterwaveVerifyByReferenceUrl("fw_abc123"), "https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=fw_abc123");
});

test("hosted checkout links must stay on checkout.flutterwave.com", () => {
  assert.equal(hostedCheckoutUrl("https://checkout.flutterwave.com/v3/hosted/pay/abc"), "https://checkout.flutterwave.com/v3/hosted/pay/abc");
  assert.equal(hostedCheckoutUrl("https://evil.example/pay"), "");
  assert.equal(hostedCheckoutUrl("http://checkout.flutterwave.com/pay"), "");
});

test("naira amounts match to the kobo and card data is not kept", () => {
  assert.equal(sameNaira(5150, 5150), true);
  assert.equal(sameNaira("5150.00", 5150), true);
  assert.equal(sameNaira(5149.99, 5150), false);
  const tx = readSafeTransaction({
    id: 42,
    tx_ref: "fw_abc",
    amount: 5150,
    currency: "NGN",
    status: "successful",
    payment_type: "card",
    card: { first_6digits: "553188", last_4digits: "2950", token: "secret-token" },
    customer: { email: "Ada@Example.com" },
  });
  assert.equal(tx?.id, "42");
  assert.equal(tx?.email, "ada@example.com");
  assert.equal(JSON.stringify(tx).includes("553188"), false);
  assert.equal(JSON.stringify(tx).includes("secret-token"), false);
  const hook = readFlutterwaveWebhook(JSON.stringify({ event: "charge.completed", data: { id: 42, tx_ref: "fw_abc", status: "successful", card: { first_6digits: "553188" } } }));
  assert.equal(hook?.event, "charge.completed");
  assert.equal(JSON.stringify(hook).includes("553188"), false);
});

test("invalid webhook signatures are not acknowledged as success", () => {
  assert.equal(flutterwaveWebhookHttp({ signatureOk: false, event: "charge.completed", phase: "credited" }), 401);
  assert.equal(flutterwaveWebhookHttp({ signatureOk: true, event: "transfer.completed", phase: "ignored" }), 200);
  assert.equal(flutterwaveWebhookHttp({ signatureOk: true, event: "charge.completed", phase: "pending" }), 503);
  assert.equal(flutterwaveWebhookHttp({ signatureOk: true, event: "charge.completed", phase: "failed" }), 200);
});

test("bank transfer details are taken only from Flutterwave fields", () => {
  assert.equal(flutterwavePhone("08031234567"), "+2348031234567");
  assert.equal(flutterwavePhone("+2348031234567"), "+2348031234567");
  assert.equal(flutterwavePhone("2348031234567"), "+2348031234567");
  assert.equal(flutterwavePhone("12345"), "");
  assert.equal(flutterwavePhone(""), "");
  assert.equal(flutterwaveFullName(" Ada "), "Ada");
  assert.equal(flutterwaveFullName("A"), "");
  assert.equal(flutterwaveNarration("Jephter Chibuzor"), "Jephter Chibuzor - Flutterwave");
  assert.equal(flutterwaveNarration(" Ada Lovelace "), "Ada Lovelace - Flutterwave");
  assert.equal(flutterwaveNarration("A"), "");
  assert.equal(flutterwaveNarration("").includes("Flutterwave"), false);
  const parsed = readBankTransferCharge({
    status: "success",
    meta: {
      authorization: {
        transfer_account: "0067100155",
        account_number: "9999999999",
        transfer_bank: "Mock Bank",
        beneficiary: "Do Not Invent",
        transfer_amount: "5000",
        account_expiration: "2026-12-18 12:00:00",
        transfer_note: "Pay VeriLogs",
        transfer_reference: "TRF-MOCK",
      },
    },
    data: { id: 9001 },
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.details?.account, "0067100155");
  assert.equal(parsed.details?.accountName, "");
  assert.equal(parsed.details?.bank, "Mock Bank");
  assert.equal(parsed.details?.amount, 5000);
  assert.equal(parsed.details?.expiresAt, "2026-12-18 12:00:00");
  assert.equal(readBankTransferCharge({ status: "success", meta: { authorization: { transfer_bank: "Mock Bank" } } }).ok, false);
  assert.equal(readBankTransferCharge({ status: "error" }).details, null);
  const named = readBankTransferCharge({
    status: "success",
    meta: { authorization: { transfer_account: "0123456789", transfer_bank: "Test Bank", account_name: "VeriLogs Checkout" } },
  });
  assert.equal(named.details?.accountName, "VeriLogs Checkout");
  assert.equal(parseFlutterwaveExpiry(""), null);
  assert.equal(parseFlutterwaveExpiry("2026-12-18 12:00:00"), Date.UTC(2026, 11, 18, 12, 0, 0));
  assert.deepEqual(transferCustomerStatus("awaiting", "2020-01-01 00:00:00", Date.UTC(2026, 0, 1)), { phase: "expired", label: "Payment expired" });
  assert.deepEqual(transferCustomerStatus("awaiting", "2099-01-01 00:00:00", Date.UTC(2026, 0, 1)), { phase: "awaiting", label: "Awaiting bank transfer" });
  assert.deepEqual(transferCustomerStatus("credited", ""), { phase: "successful", label: "Payment successful" });
  assert.deepEqual(transferCustomerStatus("cancelled", ""), { phase: "cancelled", label: "Payment cancelled" });
  assert.deepEqual(transferCustomerStatus("failed", ""), { phase: "failed", label: "Payment failed" });
  assert.deepEqual(transferCustomerStatus("pending_credit", ""), { phase: "processing", label: "Payment processing" });
});
