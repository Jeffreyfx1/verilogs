import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button, inputClass } from "@/components/ui";
import { DEPOSIT_LABEL, type DepositStatus } from "@/lib/paystack-deposit";
import { naira, when } from "@/lib/money";
import { depositDesk, recheckDeposits, reconcileDeposit } from "@/lib/shop-fns";

export const Route = createFileRoute("/admin/deposits")({ component: DepositsPage });

type Row = {
  reference: string;
  email: string;
  credit: number;
  charge: number;
  status: DepositStatus;
  paystackStatus: string;
  paystackAmount: number;
  provider?: string;
  customerName?: string;
  gatewayTxId?: string;
  gatewayRef?: string;
  gatewayStatus?: string;
  paymentType?: string;
  currency?: string;
  verifiedAmount?: number;
  detail: string;
  manualRef: string;
  ledgerRef: string;
  productId: string;
  paidAt: string;
  updatedAt: string;
  webhookStatus: string;
  webhookAt: string;
  purchaseStatus: string;
  orderId: string;
  balance: number;
  ledgerTotal: number;
  ledgerAgrees: boolean;
  lastAudit: string;
  lastVerifyAt?: string;
  lastRecoverAt?: string;
};

function purchaseLabel(status: string, orderId: string) {
  if (!status && !orderId) return "No purchase";
  if (orderId && status === "completed") return "Purchase recorded";
  if (status === "needs_reconcile") return "Provider accepted, debit pending";
  if (status === "needs_review") return "Provider response unconfirmed";
  if (status === "failed") return "Purchase failed before charge";
  if (status === "started") return "Purchase processing";
  return status || "No purchase";
}

type Summary = {
  uncredited: number;
  pending: number;
  awaitingCredit: number;
  linkedManual: number;
  failed: number;
  webhookFailures: number;
  duplicateEvents: number;
  ledgerMismatches: number;
  lastRecovery: string;
};

const emptySummary: Summary = { uncredited: 0, pending: 0, awaitingCredit: 0, linkedManual: 0, failed: 0, webhookFailures: 0, duplicateEvents: 0, ledgerMismatches: 0, lastRecovery: "" };

type WalletRow = {
  userId: string;
  email: string;
  json: number;
  sql: number | null;
  ledger: number;
  unexplained: number;
  classification: string;
  possibleMissing: number | null;
  firstLoggedSql: number | null;
  firstLoggedJson: number | null;
};

type Wallets = {
  changedBalances: false;
  liveCustomers: number;
  jsonHigher: { customers: number; amount: number };
  sqlHigher: { customers: number; amount: number };
  ledgerMismatches: { customers: number; amount: number };
  possibleUnmigrated: { customers: number; amount: number; unknown: number };
  recorded: { observations: number; possibleMissing: number };
  rows: WalletRow[];
};

const emptyWallets: Wallets = {
  changedBalances: false,
  liveCustomers: 0,
  jsonHigher: { customers: 0, amount: 0 },
  sqlHigher: { customers: 0, amount: 0 },
  ledgerMismatches: { customers: 0, amount: 0 },
  possibleUnmigrated: { customers: 0, amount: 0, unknown: 0 },
  recorded: { observations: 0, possibleMissing: 0 },
  rows: [],
};

function walletClass(kind: string) {
  if (kind === "json_credit_not_in_ledger") return "JSON credit is not in the ledger";
  if (kind === "unseeded_json") return "JSON balance has no SQL row";
  if (kind === "ledger_mismatch") return "SQL balance does not match its ledger";
  if (kind === "cache_stale_json_ahead") return "JSON is a stale higher copy";
  if (kind === "cache_stale_json_behind") return "JSON is a stale lower copy";
  if (kind === "seeded_from_json") return "JSON was copied into a new SQL row";
  return kind;
}

type Gap = { userId: string; email: string; name: string; balance: number; ledger: number; difference: number };

function DepositsPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [summary, setSummary] = useState<Summary>(emptySummary);
  const [wallets, setWallets] = useState<Wallets>(emptyWallets);
  const [gaps, setGaps] = useState<Gap[]>([]);
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState("");
  const load = () => {
    depositDesk().then((res) => {
      if (res.error) toast.error(res.error);
      setRows(Array.isArray(res.rows) ? res.rows as Row[] : []);
      setSummary(res.summary || emptySummary);
      setWallets(res.wallets || emptyWallets);
      setGaps(Array.isArray(res.gaps) ? res.gaps : []);
    }).catch(() => toast.error("Could not load deposits."));
  };
  useEffect(() => { load(); }, []);
  const run = (ref: string, mode: "check" | "credit" | "manual") => {
    if ((mode === "credit" || mode === "manual") && reason.trim().length < 8) {
      toast.error("Write why this correction is being made.");
      return;
    }
    if (mode === "credit" && !window.confirm("This credits the wallet only after the provider verifies the payment. A reference that was already credited is not added again.")) return;
    if (mode === "manual" && !window.confirm("This keeps an existing manual credit and does not add the payment again. Payscribe and Flutterwave deposits cannot be marked paid this way.")) return;
    setBusy(ref + mode);
    reconcileDeposit({ data: { reference: ref, mode, reason } })
      .then((res) => {
        if (res.error) toast.error(res.error);
        else toast.success(res.status ? `Checked. Status: ${res.status}` : "Checked with the provider");
        load();
      })
      .catch(() => toast.error("Could not check that payment."))
      .finally(() => setBusy(""));
  };
  const recheck = () => {
    setBusy("recheck");
    recheckDeposits()
      .then((res) => {
        if (res.error) toast.error(res.error);
        else toast.success(`Checked ${res.checked}. Credited ${res.credited}. Still held ${res.held}.`);
        load();
      })
      .catch(() => toast.error("Could not re-check open payments."))
      .finally(() => setBusy(""));
  };
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-extrabold">Payment reconciliation</h1>
        <p className="mt-1 text-sm text-muted">New deposits are Payscribe. Older Paystack and Flutterwave rows stay in this list and can still be searched. A wallet is credited only after the original provider verifies the payment, and the same reference is credited once. Nothing is marked paid by hand.</p>
      </div>
      <section className="rounded-card border border-line bg-card p-4 shadow-card">
        <p className="text-sm font-bold">Check a payment reference</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <input className={`${inputClass} min-w-56 flex-1`} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="ps_…, fw_… or vl_…" />
          <Button tone="soft" disabled={!!busy} onClick={() => run(reference, "check")}>{busy.endsWith("check") ? "Checking…" : "Verify with provider"}</Button>
          <Button tone="soft" disabled={!!busy} onClick={recheck}>{busy === "recheck" ? "Checking…" : "Re-check open payments"}</Button>
        </div>
        <label className="mt-3 block text-sm font-bold">Reason for a manual correction</label>
        <input className={`${inputClass} mt-1`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this credit is being applied" />
      </section>
      {gaps.length ? (
        <section className="rounded-card border border-danger bg-card p-4 text-sm text-danger shadow-card">
          <p className="font-bold">{gaps.length} customer {gaps.length === 1 ? "balance does" : "balances do"} not match the ledger. Nothing was changed automatically.</p>
          <p className="mt-1 text-xs">Each line is that customer's stored wallet minus the sum of their ledger. No credit or debit was applied.</p>
          <div className="mt-2 space-y-1 text-xs">
            {gaps.map((row) => (
              <p key={row.userId}>{row.email || row.name || row.userId}: wallet {naira(row.balance)}, ledger {naira(row.ledger)}, difference {naira(row.difference)}.</p>
            ))}
          </div>
        </section>
      ) : null}
      <section className="rounded-card border border-line bg-card p-4 text-xs text-muted shadow-card">
        <p className="text-sm font-bold text-ink">What still needs attention</p>
        <dl className="mt-2 grid gap-1 sm:grid-cols-2">
          <div>Uncredited successes: <span className="font-bold text-ink">{summary.uncredited}</span></div>
          <div>Pending payment: <span className="font-bold text-ink">{summary.pending}</span></div>
          <div>Successful — awaiting wallet credit: <span className="font-bold text-ink">{summary.awaitingCredit}</span></div>
          <div>Failed: <span className="font-bold text-ink">{summary.failed}</span></div>
          <div>Webhook failures: <span className="font-bold text-ink">{summary.webhookFailures}</span></div>
          <div>Duplicate webhook events: <span className="font-bold text-ink">{summary.duplicateEvents}</span></div>
          <div>Ledger mismatches: <span className="font-bold text-ink">{summary.ledgerMismatches}. Not changed.</span></div>
          <div>Manual links kept: <span className="font-bold text-ink">{summary.linkedManual}. Not added again.</span></div>
        </dl>
        <p className="mt-2">Last automatic recovery: {summary.lastRecovery || "None yet"}</p>
      </section>
      <section className="rounded-card border border-line bg-card p-4 text-xs text-muted shadow-card">
        <p className="text-sm font-bold text-ink">Legacy JSON wallet versus SQL</p>
        <p className="mt-1">These figures were not added together, and neither balance was changed by this page.</p>
        <dl className="mt-2 grid gap-1 sm:grid-cols-2">
          <div>Live differences: <span className="font-bold text-ink">{wallets.liveCustomers}</span></div>
          <div>JSON higher: <span className="font-bold text-ink">{wallets.jsonHigher.customers} · {naira(wallets.jsonHigher.amount)}</span></div>
          <div>SQL higher: <span className="font-bold text-ink">{wallets.sqlHigher.customers} · {naira(wallets.sqlHigher.amount)}</span></div>
          <div>SQL not equal to its ledger: <span className="font-bold text-ink">{wallets.ledgerMismatches.customers} · {naira(wallets.ledgerMismatches.amount)}</span></div>
          <div>Possible unmigrated JSON credits: <span className="font-bold text-ink">{wallets.possibleUnmigrated.customers} · {naira(wallets.possibleUnmigrated.amount)}{wallets.possibleUnmigrated.unknown ? ` · ${wallets.possibleUnmigrated.unknown} unknown` : ""}</span></div>
          <div>Archived observations: <span className="font-bold text-ink">{wallets.recorded.observations}</span></div>
        </dl>
        <div className="mt-3 space-y-2">
          {wallets.rows.slice(0, 20).map((row) => (
            <p key={row.userId}>
              <span className="font-bold text-ink">{row.email || row.userId}</span>
              {` · JSON ${naira(row.json)} · SQL ${row.sql === null ? "none" : naira(row.sql)} · ledger ${naira(row.ledger)} · ${walletClass(row.classification)}`}
              {row.possibleMissing ? ` · possible missing ${naira(row.possibleMissing)}` : row.possibleMissing === null ? " · gap unknown until the ledger matches" : ""}
              {row.firstLoggedJson !== null ? ` · first log JSON ${naira(row.firstLoggedJson)} SQL ${naira(row.firstLoggedSql || 0)}` : ""}
            </p>
          ))}
          {!wallets.rows.length ? <p>No live JSON / SQL difference.</p> : null}
        </div>
      </section>
      <div className="space-y-3">
        {rows.map((row) => {
          const open = row.status !== "credited" && row.status !== "failed";
          const providerName = row.provider === "payscribe" ? "Payscribe" : row.provider === "flutterwave" ? "Flutterwave" : "Paystack";
          const payscribe = providerName === "Payscribe";
          const flutterwave = providerName === "Flutterwave";
          const verified = payscribe || flutterwave ? row.gatewayStatus === "successful" : row.paystackStatus === "success";
          const uncredited = verified && row.status === "needs_reconciliation" && !row.ledgerRef && !row.manualRef;
          const reconciliation = row.status === "needs_reconciliation" ? "Verification required" : row.status === "pending_credit" ? "Reconciliation in progress" : row.status === "credited" ? "Settled" : row.status === "failed" ? "Failed" : "Pending";
          return (
            <article key={row.reference} className={`rounded-card border bg-card p-4 text-sm shadow-card ${uncredited ? "border-danger" : "border-line"}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-extrabold">{row.customerName || row.email || "Unknown customer"}</p>
                  <p className="text-xs text-muted">{row.email}</p>
                  <p className="mt-1 text-xs text-muted">{row.reference}</p>
                </div>
                <p className="font-extrabold">{naira(row.credit || row.paystackAmount)} <span className="text-xs font-bold text-muted">NGN</span></p>
              </div>
              <dl className="mt-3 grid gap-1 text-xs text-muted sm:grid-cols-2">
                <div>Provider: <span className="font-bold text-ink">{providerName}</span></div>
                <div>Payment status: <span className="font-bold text-ink">{payscribe || flutterwave ? (row.gatewayStatus || "not verified") : (row.paystackStatus || "not verified")}</span></div>
                <div>Currency: <span className="font-bold text-ink">{row.currency || "NGN"}</span></div>
                <div>Wallet credit: <span className="font-bold text-ink">{DEPOSIT_LABEL[row.status] || row.status}</span></div>
                {payscribe || flutterwave ? <div>Provider transaction: <span className="font-bold text-ink">{row.gatewayTxId || "Not stored yet"}</span></div> : null}
                {payscribe || flutterwave ? <div>Provider reference: <span className="font-bold text-ink">{row.gatewayRef || row.reference}</span></div> : null}
                {payscribe || flutterwave ? <div>Method: <span className="font-bold text-ink">{row.paymentType || "Not stored yet"}</span></div> : null}
                <div>Verified amount: <span className="font-bold text-ink">{row.verifiedAmount ? naira(row.verifiedAmount) : payscribe || flutterwave ? "Not verified" : naira(row.paystackAmount || row.charge || 0)}</span></div>
                <div>Purchase: <span className="font-bold text-ink">{purchaseLabel(row.purchaseStatus, row.orderId)}</span></div>
                <div>Reconciliation: <span className="font-bold text-ink">{reconciliation}</span></div>
                <div>Last verification: <span className="font-bold text-ink">{row.lastVerifyAt ? when(row.lastVerifyAt) : "None yet"}</span></div>
                <div>Last recovery: <span className="font-bold text-ink">{row.lastRecoverAt ? when(row.lastRecoverAt) : "None yet"}</span></div>
                <div>Last webhook: <span className="font-bold text-ink">{row.webhookAt ? `${row.webhookStatus || "received"} · ${when(row.webhookAt)}` : "None recorded"}</span></div>
                <div>Ledger: <span className={`font-bold ${row.ledgerAgrees ? "text-ink" : "text-danger"}`}>{row.ledgerAgrees ? "Agrees" : `${naira(row.balance)} wallet, ${naira(row.ledgerTotal)} ledger`}</span></div>
              </dl>
              {row.detail ? <p className="mt-2 text-sm text-muted">{row.detail}</p> : null}
              <p className="mt-1 text-xs text-muted">{row.paidAt ? `Paid ${when(row.paidAt)}` : `Updated ${when(row.updatedAt)}`}{row.charge ? ` · charged ${naira(row.charge)}` : ""}{row.manualRef ? " · manual credit kept" : ""}</p>
              {row.lastAudit ? <p className="mt-1 text-xs text-muted">Last correction: {row.lastAudit}</p> : null}
              {open ? <p className="mt-1 text-xs text-muted">Automatic recovery keeps checking this reference. A verified payment is credited once.</p> : null}
              {open ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button tone="soft" disabled={!!busy} onClick={() => run(row.reference, "check")}>Verify again</Button>
                  {payscribe || flutterwave ? <Button tone="soft" disabled={!!busy} onClick={() => run(row.reference, "credit")}>Credit only if {providerName} verifies it</Button> : null}
                  {!payscribe && !flutterwave && (verified || row.status === "needs_reconciliation") ? <Button tone="soft" disabled={!!busy} onClick={() => run(row.reference, "manual")}>Keep the manual credit</Button> : null}
                  {verified && !payscribe && !flutterwave ? <Button tone="soft" disabled={!!busy} onClick={() => run(row.reference, "credit")}>Credit verified payment</Button> : null}
                </div>
              ) : null}
            </article>
          );
        })}
        {!rows.length ? <p className="text-sm text-muted">No deposits recorded yet.</p> : null}
      </div>
    </div>
  );
}
