import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button, inputClass } from "@/components/ui";
import { naira, when } from "@/lib/money";
import { reconcileNotice } from "@/lib/payment-gateway";
import { paymentDesk, reconcileDeposit } from "@/lib/shop-fns";

export const Route = createFileRoute("/admin/payments")({ component: PaymentsPage });

type ProviderId = "paystack" | "flutterwave" | "payscribe";
type Row = {
  reference: string;
  email?: string;
  customerName?: string;
  credit?: number;
  charge?: number;
  currency?: string;
  status?: string;
  gatewayStatus?: string;
  gatewayTxId?: string;
  gatewayRef?: string;
  detail?: string;
  paidAt?: string;
  updatedAt?: string;
  createdAt?: string;
  provider?: string;
  bank?: string;
  account?: string;
  accountName?: string;
  note?: string;
  expiresAt?: string;
  gatewayRef?: string;
};

const PROVIDERS: { id: ProviderId; title: string; placeholder: string }[] = [
  { id: "paystack", title: "Paystack reconciliation", placeholder: "Paystack reference" },
  { id: "flutterwave", title: "Flutterwave reconciliation", placeholder: "Flutterwave reference" },
  { id: "payscribe", title: "Payscribe reconciliation", placeholder: "Payscribe reference" },
];

function Section({ provider, title, placeholder }: { provider: ProviderId; title: string; placeholder: string }) {
  const [query, setQuery] = useState("");
  const [manual, setManual] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState("");

  const load = (next = query) => {
    paymentDesk({ data: { query: next, filter: "all", provider } })
      .then((res) => {
        if (res.error) toast.error(res.error);
        setRows((res.rows || []) as Row[]);
      })
      .catch(() => toast.error(`Could not load ${title}.`));
  };

  useEffect(() => { load(""); }, []);

  const verify = (reference: string) => {
    const clean = reference.trim();
    if (!clean) return;
    setBusy(clean);
    reconcileDeposit({ data: { reference: clean, mode: "check", reason: "", provider } })
      .then((res) => {
        const notice = reconcileNotice({ error: res.error, status: res.status, message: "message" in res ? String(res.message || "") : "" });
        if (notice.tone === "success") toast.success(notice.text);
        else if (notice.tone === "error") toast.error(notice.text);
        else toast.message(notice.text);
        load();
      })
      .catch(() => toast.error("Could not verify that payment."))
      .finally(() => setBusy(""));
  };

  return (
    <section className="space-y-3 rounded-card border border-line bg-card p-4 shadow-card">
      <h2 className="text-xl font-extrabold">{title}</h2>
      <p className="text-sm text-muted">Only {title.split(" ")[0]} deposits are listed here. Verification uses that provider's own records. A missing VeriLogs deposit is not credited.</p>
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); verify(manual); }}>
        <input className={inputClass} value={manual} onChange={(event) => setManual(event.target.value)} placeholder={placeholder} />
        <Button type="submit" busy={busy === manual.trim()}>Verify payment</Button>
      </form>
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); load(); }}>
        <input className={inputClass} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search reference, email or name" />
        <Button type="submit" tone="soft">Search</Button>
      </form>
      <div className="space-y-3">
        {rows.map((row) => (
          <article key={row.reference} className="rounded-xl border border-line p-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="font-semibold">{row.customerName || "Customer"} · {row.email || "No email"}</p>
                <p className="mt-1 break-all font-mono text-xs">{row.reference}</p>
                {row.gatewayTxId ? <p className="break-all font-mono text-xs text-muted">Provider id {row.gatewayTxId}</p> : null}
                {row.gatewayRef && row.gatewayRef !== row.reference ? <p className="break-all font-mono text-xs text-muted">Gateway reference {row.gatewayRef}</p> : null}
              </div>
              <div className="text-right">
                <p className="font-semibold">{naira(row.credit || 0)} {row.currency || "NGN"}</p>
                <p className="text-xs text-muted">{row.status} · {row.gatewayStatus || "not verified"}</p>
              </div>
            </div>
            <p className="mt-2 text-xs text-muted">Created {when(row.createdAt || row.updatedAt || "")}{row.paidAt ? ` · Verified ${when(row.paidAt)}` : ""}</p>
            {row.bank || row.account || row.accountName || row.note || row.expiresAt ? (
              <dl className="mt-2 space-y-1 text-xs text-muted">
                {row.bank ? <div>Bank: <span className="font-semibold text-ink">{row.bank}</span></div> : null}
                {row.account ? <div>Account number: <span className="font-mono font-semibold text-ink">{row.account}</span></div> : null}
                {row.accountName ? <div>Account name: <span className="font-semibold text-ink">{row.accountName}</span></div> : null}
                {row.note ? <div>Transfer note: <span className="font-semibold text-ink">{row.note}</span></div> : null}
                {row.expiresAt ? <div>Expires: <span className="font-semibold text-ink">{row.expiresAt}</span></div> : null}
              </dl>
            ) : null}
            <p className="mt-1 text-xs text-muted">Wallet {row.status === "credited" ? "credited" : "not credited"}</p>
            {row.detail ? <p className="mt-2 text-sm text-muted">{row.detail}</p> : null}
            <Button className="mt-3" tone="soft" busy={busy === row.reference} onClick={() => verify(row.reference)}>Verify payment</Button>
          </article>
        ))}
        {!rows.length ? <p className="text-sm text-muted">No {title.split(" ")[0]} deposits match.</p> : null}
      </div>
    </section>
  );
}

function PaymentsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold">Payment reconciliation</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">Paystack, Flutterwave and Payscribe stay in separate lists. A payment is verified with the provider that created it, even if the active gateway later changes.</p>
      </div>
      {PROVIDERS.map((item) => <Section key={item.id} {...item} />)}
    </div>
  );
}
