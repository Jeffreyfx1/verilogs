import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button, inputClass } from "@/components/ui";
import { naira, when } from "@/lib/money";
import { paymentDesk, reconcileDeposit } from "@/lib/shop-fns";

export const Route = createFileRoute("/admin/payments")({ component: PaymentsPage });

type Desk = Awaited<ReturnType<typeof paymentDesk>>;
type Row = Desk["rows"][number];

const FILTERS = [
  ["all", "All"],
  ["pending", "Pending"],
  ["successful", "Successful"],
  ["failed", "Failed"],
  ["uncredited", "Uncredited"],
  ["recovered", "Recovered"],
  ["webhook", "Webhook rejected"],
] as const;

function PaymentsPage() {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>("all");
  const [desk, setDesk] = useState<Desk | null>(null);
  const [busy, setBusy] = useState("");

  const load = (nextQuery = query, nextFilter = filter) => {
    paymentDesk({ data: { query: nextQuery, filter: nextFilter } })
      .then((res) => {
        if (res.error) toast.error(res.error);
        setDesk(res);
      })
      .catch(() => toast.error("Could not load payments."));
  };

  useEffect(() => { load("", "all"); }, []);

  const verify = (reference: string) => {
    setBusy(reference);
    reconcileDeposit({ data: { reference, mode: "check", reason: "" } })
      .then((res) => {
        if (res.error) toast.error(res.error);
        else toast.success(res.status ? `${desk?.rows.find((item) => item.reference === reference)?.provider || "Provider"} status: ${res.status}` : "Checked with the payment provider");
        load();
      })
      .catch(() => toast.error("Could not verify that payment."))
      .finally(() => setBusy(""));
  };

  const counts = desk?.counts;
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-extrabold">Payment verification and recovery</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">Verify a Payscribe or earlier Flutterwave payment against the original VeriLogs deposit. A wallet is credited only when the provider confirms the same reference, customer, amount and naira currency. An unknown reference is not credited. Payscribe payments cannot be marked paid by hand.</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Pending" value={counts?.pending ?? 0} />
        <Stat label="Uncredited" value={counts?.uncredited ?? 0} />
        <Stat label="Failed checks" value={counts?.failed ?? 0} />
        <Stat label="Rejected webhooks" value={counts?.rejectedWebhooks ?? 0} />
        <Stat label="Duplicate events" value={counts?.duplicateEvents ?? 0} />
        <Stat label="Ledger mismatches" value={counts?.ledgerMismatches ?? 0} />
      </div>
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); load(); }}>
        <input className={inputClass} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Reference, transaction ID, email or customer ID" />
        <Button type="submit">Search</Button>
      </form>
      <div className="flex flex-wrap gap-2">
        {FILTERS.map(([id, label]) => (
          <button key={id} type="button" className={`min-h-10 rounded-full border px-3 text-sm ${filter === id ? "border-primary bg-paper text-primary" : "border-line"}`} onClick={() => { setFilter(id); load(query, id); }}>{label}</button>
        ))}
      </div>
      <div className="space-y-3">
        {(desk?.rows || []).map((row) => (
          <article key={row.reference} className="rounded-card border border-line bg-card p-4 shadow-card">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-bold">{row.customerName || "Customer"} · {row.email || row.userId}</h2>
                <p className="text-sm text-muted">{row.label}</p>
              </div>
              <Button disabled={!!busy} busy={busy === row.reference} onClick={() => verify(row.reference)}>Verify payment</Button>
            </div>
            <div className="mt-3 grid gap-1 text-sm sm:grid-cols-2">
              <div>Amount: <span className="font-bold">{naira(row.credit)}</span> · Charge {naira(row.charge)}</div>
              <div>Provider: <span className="font-bold">{row.provider || "Payment"}</span> · {row.paymentType || "not stored"}</div>
              <div>Reference: <span className="break-all font-mono text-xs">{row.reference}</span></div>
              <div>Transaction ID: <span className="font-bold">{row.gatewayTxId || "Not stored yet"}</span></div>
              <div>Provider reference: <span className="break-all font-bold">{row.gatewayRef || "Not stored yet"}</span></div>
              <div>Payment status: <span className="font-bold">{row.gatewayStatus || "not verified"}</span></div>
              <div>Wallet credit: <span className="font-bold">{row.status}</span></div>
              <div>Webhook: <span className="font-bold">{row.webhookStatus || "None"}{row.webhookAt ? ` · ${when(row.webhookAt)}` : ""}</span></div>
              <div>Verification attempts: <span className="font-bold">{row.verifyAttempts}</span></div>
              <div>Last verification: <span className="font-bold">{row.lastVerifyAt ? when(row.lastVerifyAt) : "None"}</span></div>
              <div>Bank: <span className="font-bold">{row.bank || "Not a bank transfer"}</span> {row.accountHint}</div>
              <div>Ledger: <span className="font-bold">{row.ledgerAgrees ? "Matches balance" : "Does not match balance"}</span></div>
            </div>
            {row.detail ? <p className="mt-2 text-sm text-muted">{row.detail}</p> : null}
            {row.recovery ? <p className="mt-1 text-xs text-muted">Recovery: {row.recovery}</p> : null}
          </article>
        ))}
        {desk && !desk.rows.length ? <p className="text-sm text-muted">No payments match that search.</p> : null}
      </div>
      <section className="rounded-card border border-line bg-card p-4 shadow-card">
        <h2 className="font-bold">Webhook attempts</h2>
        <div className="mt-3 space-y-2">
          {(desk?.webhooks || []).map((hook) => (
            <p key={`${hook.eventKey}-${hook.createdAt}`} className="text-sm text-muted">
              <span className="font-semibold text-ink">{hook.status}</span> · {hook.eventKey} · {hook.createdAt ? when(hook.createdAt) : ""}
              {hook.duplicates ? ` · duplicates ${hook.duplicates}` : ""}
              {hook.error ? ` · ${hook.error}` : ""}
            </p>
          ))}
          {desk && !desk.webhooks.length ? <p className="text-sm text-muted">No webhook attempts stored.</p> : null}
        </div>
      </section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <article className="rounded-card border border-line bg-card p-3 shadow-card">
      <p className="text-xs text-muted">{label}</p>
      <p className="text-xl font-extrabold">{value}</p>
    </article>
  );
}
