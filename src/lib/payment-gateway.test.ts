import assert from "node:assert/strict";
import test from "node:test";
import { CHECKOUT_EXPIRED, isDepositProvider, paystackCheckoutUrl, providerLabel, reconcileNotice, toCustomerCheckout, toCustomerConfirmation, toCustomerDeposit } from "@/lib/payment-gateway";

test("gateway selection does not accept an unknown provider or a non-Paystack checkout URL", () => {
  assert.equal(isDepositProvider("paystack"), true);
  assert.equal(isDepositProvider("flutterwave"), true);
  assert.equal(isDepositProvider("payscribe"), true);
  assert.equal(isDepositProvider("card"), false);
  assert.equal(providerLabel("payscribe"), "Payscribe");
  assert.equal(paystackCheckoutUrl("https://checkout.paystack.com/abc"), "https://checkout.paystack.com/abc");
  assert.equal(paystackCheckoutUrl("https://evil.example/checkout"), "");
  assert.equal(paystackCheckoutUrl("http://checkout.paystack.com/abc"), "");
});

test("customer deposits omit admin detail", () => {
  const row = toCustomerDeposit({
    reference: "ps_abc",
    provider: "payscribe",
    credit: 2000,
    charge: 2000,
    currency: "NGN",
    status: "failed",
    gatewayTxId: "tx_1",
    createdAt: "2026-12-20T00:00:00.000Z",
  });
  assert.equal(row?.label, "Wallet Deposit");
  assert.equal("provider" in (row || {}), false);
  assert.equal("providerReference" in (row || {}), false);
  assert.equal(row?.status, "Failed");
  assert.equal(row?.creditStatus, "Not credited");
  assert.equal("detail" in (row || {}), false);
  assert.equal(toCustomerDeposit({ reference: "x", provider: "other", credit: 1, charge: 1, currency: "NGN", status: "credited", gatewayTxId: "", createdAt: "" }), null);
  const expired = toCustomerDeposit({
    reference: "ps_old",
    provider: "payscribe",
    credit: 1000,
    charge: 1000,
    currency: "NGN",
    status: "awaiting",
    gatewayTxId: "",
    createdAt: "",
    expiresAt: "2020-01-01T00:00:00.000Z",
  });
  assert.equal(expired?.status, "Expired");
  assert.equal(reconcileNotice({ status: "credited" }).text, "Payment verified successfully.");
  assert.equal(reconcileNotice({ status: "credited", message: "This payment was already credited." }).text, "Already credited.");
  assert.equal(reconcileNotice({ error: "No matching deposit record.", status: "missing" }).text, "No matching deposit record.");
  assert.equal(reconcileNotice({ error: "Verified amount does not match the expected charge." }).text, "Amount mismatch.");
  assert.equal(reconcileNotice({ error: "Only a naira payment can fund the wallet." }).text, "Currency mismatch.");
  assert.equal(reconcileNotice({ status: "awaiting" }).text, "Payment pending.");
  assert.equal(reconcileNotice({ error: "Payscribe could not be reached." }).text, "Provider unavailable.");
});

test("customer checkout keeps the bank account and drops internal payment fields", () => {
  const view = toCustomerCheckout({
    account: "0067100155",
    bank: "Flutterwave MFB",
    transferAmount: 1000,
    charge: 1000,
    phase: "awaiting",
  });
  assert.equal(view.bank, "Flutterwave MFB");
  assert.equal(view.account, "0067100155");
  assert.equal(view.amount, 1000);
  assert.equal(view.method, "transfer");
  assert.equal(view.label, "Awaiting bank transfer");
  const packed = JSON.stringify(view);
  assert.equal(packed.includes("reference"), false);
  assert.equal(packed.includes("accountName"), false);
  assert.equal(packed.includes("provider"), false);
  assert.equal(packed.includes("expires"), false);
  assert.equal(packed.includes("note"), false);
  const expired = toCustomerCheckout({ account: "0067100155", bank: "Flutterwave MFB", phase: "expired", transferAmount: 1000 });
  assert.equal(expired.error, CHECKOUT_EXPIRED);
  assert.equal(expired.account, "");
  assert.equal(expired.bank, "");
  const redirect = toCustomerCheckout({ url: "https://checkout.paystack.com/abc", charge: 1500, phase: "awaiting" });
  assert.equal(redirect.method, "redirect");
  assert.equal(redirect.url, "https://checkout.paystack.com/abc");
  assert.equal(redirect.label, "Awaiting payment");
  assert.equal(toCustomerCheckout({ url: "https://evil.example/pay", charge: 1500 }).url, "");
  const named = toCustomerCheckout({ error: "Flutterwave could not open checkout. Your wallet was not charged.", phase: "failed" });
  assert.equal(named.error.includes("Flutterwave"), false);
  const confirmed = toCustomerConfirmation({ message: "Flutterwave confirmed the payment and your wallet was credited.", phase: "credited", credited: true, amount: 1000 });
  assert.equal(confirmed.message, "Payment confirmed.");
  assert.equal("reference" in confirmed, false);
  const late = toCustomerConfirmation({ message: "This payment account has expired. Your wallet was not credited.", phase: "failed" });
  assert.equal(late.phase, "expired");
  assert.equal(late.message, CHECKOUT_EXPIRED);
});
