import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button, inputClass } from "@/components/ui";
import { naira } from "@/lib/money";
import { adminCustomerCounts, searchCustomers } from "@/lib/shop-fns";
import { useStore } from "@/lib/store";

export const Route = createFileRoute("/admin/customers")({ component: CustomersPage });

type Customer = { id: string; name: string; email: string; phone: string; role: string; google: boolean; balance: number };

function CustomersPage() {
  const adjust = useStore((s) => s.adjustBalance);
  const mail = useStore((s) => s.mailUser);
  const [counts, setCounts] = useState({ total: 0, today: 0, month: 0 });
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<Customer[]>([]);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [subject, setSubject] = useState("A note from VeriLogs");
  const [body, setBody] = useState("");
  const load = (q: string, p: number) => {
    searchCustomers({ data: { query: q, page: p } })
      .then((res) => {
        if (res.error) toast.error(res.error);
        setRows(res.rows);
        setTotal(res.total);
        setPages(res.pages);
      })
      .catch(() => toast.error("Could not search customers."));
  };
  useEffect(() => { adminCustomerCounts().then(setCounts).catch(() => undefined); }, [total]);
  useEffect(() => {
    const timer = setTimeout(() => load(query, page), 250);
    return () => clearTimeout(timer);
  }, [query, page]);
  return (
    <div className="space-y-3">
      <h1 className="text-2xl font-extrabold">Customers</h1>
      <p className="text-sm text-muted">Wallet changes and messages show up in the customer's notifications. Total customers {counts.total.toLocaleString("en-NG")} · today {counts.today.toLocaleString("en-NG")} · this month {counts.month.toLocaleString("en-NG")}. Today and this month use Africa/Lagos.</p>
      <form className="flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); setPage(1); load(query, 1); }}>
        <input className={`${inputClass} min-w-40 flex-1`} value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }} placeholder="Name or email" aria-label="Search customers" />
        <Button tone="soft" type="submit">Search</Button>
      </form>
      <p className="text-xs text-muted">{total.toLocaleString("en-NG")} {total === 1 ? "match" : "matches"} · page {page} of {pages}</p>
      {rows.map((u) => (
        <article key={u.id} className="space-y-3 rounded-card border border-line bg-card p-4 text-sm shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-semibold">{u.name} · {u.role}</p>
              <p className="text-xs text-muted">{u.email} · {u.phone} · {u.google ? "Google linked" : "Password"}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold">{naira(u.balance)}</span>
              <input className={`${inputClass} w-28`} inputMode="numeric" placeholder="± amount" value={amounts[u.id] || ""} onChange={(e) => setAmounts({ ...amounts, [u.id]: e.target.value })} />
              <Button tone="soft" onClick={() => {
                const n = Number(amounts[u.id]);
                if (!Number.isFinite(n) || n === 0) return toast.error("Enter an amount, negative to deduct.");
                void adjust(u.id, Math.round(n), "Admin adjustment").then((err) => {
                  if (err) toast.error(err);
                  else { toast.success("Wallet updated"); load(query, page); }
                });
              }}>Apply</Button>
            </div>
          </div>
          {u.role !== "admin" ? (
            <div className="flex flex-wrap gap-2">
              <input className={`${inputClass} min-w-40 flex-1`} value={subject} onChange={(e) => setSubject(e.target.value)} />
              <input className={`${inputClass} min-w-40 flex-1`} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Message" />
              <Button tone="soft" onClick={() => void mail(u.id, subject, body).then((err) => err ? toast.error(err) : toast.success("Sent"))}>Message</Button>
            </div>
          ) : null}
        </article>
      ))}
      {!rows.length ? <p className="text-sm text-muted">{query.trim() ? "No customers match that search." : "No customers yet."}</p> : null}
      {pages > 1 ? (
        <div className="flex flex-wrap gap-2">
          <Button tone="soft" disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>Previous</Button>
          <Button tone="soft" disabled={page >= pages} onClick={() => setPage((current) => current + 1)}>Next</Button>
        </div>
      ) : null}
    </div>
  );
}
