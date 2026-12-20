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
  provider: DepositProvider;
  label: string;
  credit: number;
  charge: number;
  currency: string;
  status: string;
  creditStatus: string;
  providerReference: string;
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
    provider,
    label: providerLabel(provider),
    credit: row.credit,
    charge: row.charge,
    currency: row.currency || "NGN",
    status: customerDepositStatus(row.status, row.expiresAt || ""),
    creditStatus: row.status === "credited" ? "Credited" : "Not credited",
    providerReference: row.gatewayTxId || row.reference,
    createdAt: row.createdAt,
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
