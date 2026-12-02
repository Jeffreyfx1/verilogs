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
  detail: string;
  manualRef: string;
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

function DepositsPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState("");
  const load = () => {
    depositDesk().then((res) => {
      if (res.error) toast.error(res.error);
      setRows(Array.isArray(res.rows) ? res.rows as Row[] : []);
    }).catch(() => toast.error("Could not load deposits."));
  };
  useEffect(() => { load(); }, []);
  const run = (ref: string, mode: "check" | "credit" | "manual") => {
    if ((mode === "credit" || mode === "manual") && reason.trim().length < 8) {
      toast.error("Write why this correction is being made.");
      return;
    }
    if (mode === "credit" && !window.confirm("This adds the verified Paystack amount once. A reference that was already credited is not added again.")) return;
    if (mode === "manual" && !window.confirm("This keeps the existing manual credit and does not add the Paystack amount again.")) return;
    setBusy(ref + mode);
    reconcileDeposit({ data: { reference: ref, mode, reason } })
      .then((res) => {
        if (res.error) toast.error(res.error);
        else toast.success(DEPOSIT_LABEL[res.status as DepositStatus] || "Checked with Paystack");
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
        else toast.success(`Checked ${res.checked}. Credited ${res.credited}.`);
        load();
      })
      .catch(() => toast.error("Could not re-check open payments."))
      .finally(() => setBusy(""));
  };
  const mismatched = rows.filter((row) => row.email && !row.ledgerAgrees);
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-extrabold">Payment reconciliation</h1>
        <p className="mt-1 text-sm text-muted">Each row is one Paystack reference. A payment is credited only after Paystack verifies it, and the same reference is credited once. Failed and pending payments are not treated as successful.</p>
      </div>
      <section className="rounded-card border border-line bg-card p-4 shadow-card">
        <p className="text-sm font-bold">Check a Paystack reference</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <input className={`${inputClass} min-w-56 flex-1`} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="vl_…" />
          <Button tone="soft" disabled={!!busy} onClick={() => run(reference, "check")}>{busy.endsWith("check") ? "Checking…" : "Verify with Paystack"}</Button>
          <Button tone="soft" disabled={!!busy} onClick={recheck}>{busy === "recheck" ? "Checking…" : "Re-check open payments"}</Button>
        </div>
        <label className="mt-3 block text-sm font-bold">Reason for a manual correction</label>
        <input className={`${inputClass} mt-1`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this credit is being applied" />
      </section>
      {mismatched.length ? <p className="text-sm font-bold text-danger">{mismatched.length} customer {mismatched.length === 1 ? "balance does" : "balances do"} not match the ledger. Nothing was changed automatically.</p> : null}
      <div className="space-y-3">
        {rows.map((row) => {
          const open = row.status !== "credited" && row.status !== "failed";
          const verified = row.paystackStatus === "success";
          return (
            <article key={row.reference} className="rounded-card border border-line bg-card p-4 text-sm shadow-card">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-extrabold">{row.email || "Unknown customer"}</p>
                  <p className="mt-1 text-xs text-muted">{row.reference}</p>
                </div>
                <p className="font-extrabold">{naira(row.credit || row.paystackAmount)}</p>
              </div>
              <dl className="mt-3 grid gap-1 text-xs text-muted sm:grid-cols-2">
                <div>Payment status: <span className="font-bold text-ink">{row.paystackStatus || "not verified"}</span></div>
                <div>Wallet credit: <span className="font-bold text-ink">{DEPOSIT_LABEL[row.status] || row.status}</span></div>
                <div>Purchase: <span className="font-bold text-ink">{purchaseLabel(row.purchaseStatus, row.orderId)}</span></div>
                <div>Reconciliation: <span className="font-bold text-ink">{row.status === "needs_reconciliation" ? "Needs review" : row.status === "credited" ? "Settled" : "Open"}</span></div>
                <div>Last webhook: <span className="font-bold text-ink">{row.webhookAt ? `${row.webhookStatus || "received"} · ${when(row.webhookAt)}` : "None recorded"}</span></div>
                <div>Ledger: <span className={`font-bold ${row.ledgerAgrees ? "text-ink" : "text-danger"}`}>{row.ledgerAgrees ? "Agrees" : `${naira(row.balance)} wallet, ${naira(row.ledgerTotal)} ledger`}</span></div>
              </dl>
              {row.detail ? <p className="mt-2 text-sm text-muted">{row.detail}</p> : null}
              <p className="mt-1 text-xs text-muted">{row.paidAt ? `Paid ${when(row.paidAt)}` : `Updated ${when(row.updatedAt)}`}{row.charge ? ` · charged ${naira(row.charge)}` : ""}{row.manualRef ? " · manual credit kept" : ""}</p>
              {row.lastAudit ? <p className="mt-1 text-xs text-muted">Last correction: {row.lastAudit}</p> : null}
              {open ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button tone="soft" disabled={!!busy} onClick={() => run(row.reference, "check")}>Verify again</Button>
                  {verified || row.status === "needs_reconciliation" ? <Button tone="soft" disabled={!!busy} onClick={() => run(row.reference, "manual")}>Keep the manual credit</Button> : null}
                  {verified ? <Button tone="soft" disabled={!!busy} onClick={() => run(row.reference, "credit")}>Credit verified payment</Button> : null}
                </div>
              ) : null}
            </article>
          );
        })}
        {!rows.length ? <p className="text-sm text-muted">No Paystack deposits recorded yet.</p> : null}
      </div>
    </div>
  );
}
