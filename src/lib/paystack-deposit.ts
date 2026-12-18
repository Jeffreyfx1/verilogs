/** Paystack wallet credit rules. No network and no database. */

export const DEPOSIT_LABEL = {
  awaiting: "Pending payment",
  pending_credit: "Successful — awaiting wallet credit",
  credited: "Credited",
  failed: "Failed",
  needs_reconciliation: "Verification required",
  cancelled: "Cancelled",
} as const;

export type DepositStatus = keyof typeof DEPOSIT_LABEL;

export type PaystackMeta = { userId: string; credit: number; productId: string };

export type LedgerHit = { ref: string; amount: number; kind: string; createdAt: string; note?: string };

export type DepositDecision =
  | { action: "already"; ledgerRef: string }
  | { action: "link_manual"; manualRef: string }
  | { action: "credit" }
  | { action: "reconcile"; reason: string };

/** A manual ledger row counts only when its note or ref names this exact reference, not a longer one. */
function namesThisReference(text: string, reference: string) {
  const needle = reference.toLowerCase();
  if (needle.length < 6) return false;
  const hay = text.toLowerCase();
  let from = 0;
  while (from <= hay.length - needle.length) {
    const at = hay.indexOf(needle, from);
    if (at < 0) return false;
    const before = at > 0 ? hay.charCodeAt(at - 1) : 0;
    const after = at + needle.length < hay.length ? hay.charCodeAt(at + needle.length) : 0;
    const word = (code: number) => (code >= 48 && code <= 57) || (code >= 97 && code <= 122);
    if (!word(before) && !word(after)) return true;
    from = at + 1;
  }
  return false;
}

/** A verified reference is credited unless this exact reference is already in the ledger, or a manual entry names it. Other top-ups never block it. */
export function decideDeposit(input: {
  reference: string;
  amount: number;
  paidAt: string;
  ledger: LedgerHit[];
  force?: boolean;
  linkedManualRef?: string;
}): DepositDecision {
  const reference = String(input.reference || "").trim();
  const payRef = reference ? `paystack:${reference}` : "";
  if (payRef && input.ledger.some((row) => row.ref === payRef)) return { action: "already", ledgerRef: payRef };
  const named = reference
    ? input.ledger.find((row) => row.kind === "topup" && row.ref.startsWith("adjust:") && namesThisReference(`${row.note || ""} ${row.ref}`, reference))
    : undefined;
  if (!input.force && input.linkedManualRef) return { action: "link_manual", manualRef: input.linkedManualRef };
  if (!input.force && named) return { action: "link_manual", manualRef: named.ref };
  void input.amount;
  void input.paidAt;
  return { action: "credit" };
}
export function readPaystackMeta(metadata: unknown): PaystackMeta {
  let bag: Record<string, unknown> = {};
  if (typeof metadata === "string") {
    try {
      const parsed = JSON.parse(metadata) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) bag = parsed as Record<string, unknown>;
    } catch {
      bag = {};
    }
  } else if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    bag = metadata as Record<string, unknown>;
  }
  const custom = Array.isArray(bag.custom_fields) ? bag.custom_fields : [];
  const fromCustom = (name: string) => {
    for (const item of custom) {
      if (!item || typeof item !== "object") continue;
      const row = item as { variable_name?: unknown; display_name?: unknown; value?: unknown };
      const key = String(row.variable_name || row.display_name || "");
      if (key === name) return row.value;
    }
    return undefined;
  };
  const userId = String(bag.userId || bag.user_id || fromCustom("userId") || "").trim();
  const credit = Math.round(Number(bag.credit ?? fromCustom("credit") ?? 0));
  const productId = String(bag.productId || bag.product_id || fromCustom("productId") || "").trim();
  return { userId, credit: Number.isFinite(credit) && credit > 0 ? credit : 0, productId };
}

export function readWebhookEvent(raw: string): { event: string; reference: string } | null {
  try {
    const body = JSON.parse(raw) as { event?: unknown; data?: { reference?: unknown } };
    return { event: String(body?.event || ""), reference: String(body?.data?.reference || "").trim() };
  } catch {
    return null;
  }
}

/** Wallet naira from the verified Paystack charge (kobo already converted). */
export function walletCreditFromCharge(chargedNaira: number, requestedCredit: number): { amount: number } | { error: string } {
  const charged = Math.round(Number(chargedNaira) || 0);
  const credit = Math.round(Number(requestedCredit) || 0);
  if (!Number.isFinite(charged) || charged < 100) return { error: "Paystack amount is too small." };
  if (credit > charged) return { error: "Payment amount does not match the wallet credit." };
  return { amount: credit > 0 ? credit : charged };
}

export function resolveDepositAccount(input: {
  metadataUserId: string;
  customerEmail: string;
  storedUserId: string;
  users: { id: string; email: string; role: string }[];
}): { userId: string; emailNote?: string } | { error: string } {
  const email = input.customerEmail.trim().toLowerCase();
  const stored = input.storedUserId.trim();
  const meta = input.metadataUserId.trim();
  if (stored && meta && stored !== meta) return { error: "Stored account and Paystack metadata do not match." };
  const userId = stored || meta;
  if (userId) {
    const user = input.users.find((item) => item.id === userId);
    if (!user) return { error: "Account not found for this payment." };
    const emailDiffers = !!(email && user.email.trim().toLowerCase() !== email);
    if (emailDiffers && !stored) return { error: "Paystack email does not match the account on this payment." };
    if (emailDiffers) return { userId: user.id, emailNote: "Paystack email differs from the account. The checkout was started by this account, so the credit was not moved." };
    return { userId: user.id };
  }
  const byEmail = input.users.filter((item) => item.role === "customer" && item.email.trim().toLowerCase() === email);
  if (email && byEmail.length === 1) return { userId: byEmail[0].id };
  if (byEmail.length > 1) return { error: "More than one account uses the Paystack email." };
  return { error: "Payment is missing the account it belongs to." };
}

/** HTTP 200 only after a charge.success is recorded, or the event is not a charge we must credit. A pending or unreachable verify is not acknowledged, so Paystack retries. */
export function shouldAckWebhook(input: {
  signatureOk: boolean;
  event: string;
  reference: string;
  verify: "success" | "failed" | "pending" | "unavailable";
  recorded: boolean;
}) {
  if (!input.signatureOk) return false;
  if (input.event !== "charge.success") return true;
  if (!input.reference) return false;
  if (input.verify === "unavailable" || input.verify === "pending") return false;
  if (input.verify === "success" || input.verify === "failed") return input.recorded;
  return false;
}

/** Start of the Lagos civil day or month as UTC. Africa/Lagos is WAT, UTC+1, with no daylight saving. */
export function lagosStart(now: Date, part: "day" | "month") {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const pick = (type: string) => Number(parts.find((item) => item.type === type)?.value);
  const year = pick("year");
  const month = pick("month");
  const day = part === "month" ? 1 : pick("day");
  return new Date(Date.UTC(year, month - 1, day, -1, 0, 0)).toISOString();
}

export function lagosWindow(now = new Date()) {
  return { today: lagosStart(now, "day"), month: lagosStart(now, "month") };
}

export type CustomerRow = { email: string; role: string; createdAt: string; deleted?: boolean };

/** Distinct customer emails. Admins, staff, deleted rows and blank emails are out. */
export function countCustomers(rows: CustomerRow[], now = new Date()) {
  const window = lagosWindow(now);
  const seen = new Map<string, string>();
  for (const row of rows) {
    const email = String(row.email || "").trim().toLowerCase();
    if (!email || row.deleted) continue;
    if (row.role !== "customer") continue;
    const created = String(row.createdAt || "");
    const prev = seen.get(email);
    if (!prev || (created && created < prev)) seen.set(email, created);
  }
  let today = 0;
  let month = 0;
  for (const created of seen.values()) {
    if (created >= window.today) today += 1;
    if (created >= window.month) month += 1;
  }
  return { total: seen.size, today, month };
}
