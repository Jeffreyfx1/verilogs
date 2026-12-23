/** Deposit provider selection. No network and no database. */

export const DEPOSIT_PROVIDERS = ["paystack", "flutterwave", "payscribe"] as const;
export type DepositProvider = (typeof DEPOSIT_PROVIDERS)[number];

export function isDepositProvider(value: string): value is DepositProvider {
  return value === "paystack" || value === "flutterwave" || value === "payscribe";
}

export function providerLabel(provider: string) {
  if (provider === "paystack") return "Paystack";
  if (provider === "flutterwave") return "Flutterwave";
  if (provider === "payscribe") return "Payscribe";
  return "Payment";
}

/** Paystack's hosted checkout only. A non-Paystack URL is not opened. */
export function paystackCheckoutUrl(link: string) {
  try {
    const url = new URL(link);
    if (url.protocol !== "https:") return "";
    if (url.hostname !== "checkout.paystack.com") return "";
    return url.toString();
  } catch {
    return "";
  }
}

export type CustomerDeposit = {
  reference: string;
  label: string;
  credit: number;
  charge: number;
  currency: string;
  status: string;
  creditStatus: string;
  createdAt: string;
};

const CREDIT_STATUS: Record<string, string> = {
  credited: "Successful",
  awaiting: "Pending",
  pending_credit: "Pending",
  failed: "Failed",
  cancelled: "Cancelled",
  needs_reconciliation: "Pending",
};

export function customerDepositStatus(status: string, expiresAt = "") {
  if ((status === "awaiting" || status === "pending_credit") && expiresAt) {
    const at = Date.parse(expiresAt);
    if (Number.isFinite(at) && at <= Date.now()) return "Expired";
  }
  return CREDIT_STATUS[status] || "Pending";
}

/** Customer rows never include admin detail, secrets, or provider error bodies. */
export function toCustomerDeposit(row: {
  reference: string;
  provider: string;
  credit: number;
  charge: number;
  currency: string;
  status: string;
  gatewayTxId: string;
  createdAt: string;
  expiresAt?: string;
}): CustomerDeposit | null {
  const provider = isDepositProvider(row.provider) ? row.provider : row.provider === "" ? "paystack" : null;
  if (!provider) return null;
  return {
    reference: row.reference,
    label: "Wallet Deposit",
    credit: row.credit,
    charge: row.charge,
    currency: row.currency || "NGN",
    status: customerDepositStatus(row.status, row.expiresAt || ""),
    creditStatus: row.status === "credited" ? "Credited" : "Not credited",
    createdAt: row.createdAt,
  };
}

export const CHECKOUT_EXPIRED = "This payment session has expired. Please start a new deposit.";

export type CustomerCheckout = {
  error: string;
  method: "transfer" | "redirect" | "";
  bank: string;
  account: string;
  amount: number;
  url: string;
  phase: string;
  label: string;
};

function customerSafeText(value: string, phase: string) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (phase === "expired" || /\bexpired\b/i.test(text)) return CHECKOUT_EXPIRED;
  if (/\b(paystack|flutterwave|payscribe)\b/i.test(text)) {
    if (phase === "credited") return "Payment confirmed.";
    if (phase === "failed" || phase === "cancelled") return "This payment did not succeed. Your wallet was not credited.";
    return "Wallet funding is temporarily unavailable. Please try again later.";
  }
  return text;
}

function checkoutLabel(method: CustomerCheckout["method"], phase: string) {
  if (phase === "expired") return "Payment expired";
  if (phase === "cancelled") return "Payment cancelled";
  if (phase === "credited" || phase === "successful") return "Payment successful";
  if (phase === "failed") return "Payment failed";
  if (phase === "processing" || phase === "pending" || phase === "delayed" || phase === "review") return "Payment processing";
  if (method === "redirect") return "Awaiting payment";
  if (method === "transfer") return "Awaiting bank transfer";
  return "";
}

/** Customer checkout. Bank name and account number only. No reference, note, or provider label. */
export function toCustomerCheckout(input: {
  error?: string;
  method?: string;
  url?: string;
  account?: string;
  bank?: string;
  transferAmount?: number;
  charge?: number;
  phase?: string;
}): CustomerCheckout {
  const phase = String(input.phase || (input.error ? "failed" : "awaiting"));
  const expired = phase === "expired";
  const url = paystackCheckoutUrl(String(input.url || ""));
  const account = expired ? "" : String(input.account || "").replace(/\D/g, "");
  const bank = expired ? "" : String(input.bank || "").trim().slice(0, 80);
  const method: CustomerCheckout["method"] = !expired && url && !account ? "redirect" : !expired && account ? "transfer" : "";
  return {
    error: customerSafeText(expired ? CHECKOUT_EXPIRED : String(input.error || ""), phase),
    method,
    bank: method === "transfer" ? bank : "",
    account: method === "transfer" ? account : "",
    amount: Math.max(0, Math.round(Number(input.transferAmount || input.charge || 0) || 0)),
    url: method === "redirect" ? url : "",
    phase,
    label: checkoutLabel(method, phase),
  };
}

export type CustomerConfirmation = {
  error: string;
  message: string;
  phase: string;
  credited: boolean;
  amount: number;
  balance: number;
  currency: "NGN";
  bought: boolean;
  orderId: string;
  state: unknown;
};

/** Customer confirmation. The stored reference stays on the server. */
export function toCustomerConfirmation(input: {
  error?: string | null;
  message?: string | null;
  phase?: string;
  credited?: boolean;
  amount?: number;
  balance?: number;
  bought?: boolean;
  orderId?: string;
  state?: unknown;
}): CustomerConfirmation {
  const rawPhase = String(input.phase || (input.credited ? "credited" : "pending"));
  const blob = `${input.message || ""} ${input.error || ""}`;
  const phase = rawPhase !== "credited" && input.credited !== true && (rawPhase === "expired" || /\bexpired\b/i.test(blob)) ? "expired" : rawPhase;
  const message = customerSafeText(String(input.message || input.error || ""), phase);
  return {
    error: phase === "credited" ? "" : customerSafeText(String(input.error || ""), phase),
    message,
    phase,
    credited: phase === "credited" || input.credited === true,
    amount: Math.max(0, Math.round(Number(input.amount) || 0)),
    balance: Math.round(Number(input.balance) || 0),
    currency: "NGN",
    bought: input.bought === true,
    orderId: String(input.orderId || ""),
    state: input.state ?? null,
  };
}

/** Admin verify wording. Does not credit a wallet. */
export function reconcileNotice(input: { error?: string | null; status?: string; message?: string }) {
  const error = String(input.error || "").trim();
  const message = String(input.message || "").trim();
  const blob = `${error} ${message}`.toLowerCase();
  if (/no matching deposit/.test(blob)) return { tone: "error" as const, text: "No matching deposit record." };
  if (/another provider/.test(blob)) return { tone: "error" as const, text: "That reference belongs to another provider." };
  if (/amount/.test(blob) && /match/.test(blob)) return { tone: "error" as const, text: "Amount mismatch." };
  if (/currency|naira payment/.test(blob)) return { tone: "error" as const, text: "Currency mismatch." };
  if (/unavailable|could not be reached|did not answer|timed out/.test(blob)) return { tone: "error" as const, text: "Provider unavailable." };
  if (/invalid reference/.test(blob)) return { tone: "error" as const, text: "Invalid reference." };
  if (/already credited/.test(blob)) return { tone: "message" as const, text: "Already credited." };
  if (input.status === "credited") return { tone: "success" as const, text: "Payment verified successfully." };
  if (input.status === "pending" || input.status === "awaiting" || input.status === "pending_credit") return { tone: "message" as const, text: "Payment pending." };
  if (input.status === "failed" || input.status === "cancelled") return { tone: "error" as const, text: "Payment failed." };
  if (error) return { tone: "error" as const, text: error };
  return { tone: "message" as const, text: "Checked with the provider." };
}
