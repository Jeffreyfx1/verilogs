import { useEffect, useState } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { StatusPill } from "@/components/complaint-view";
import { Button, inputClass } from "@/components/ui";
import { COMPLAINT_CATEGORIES, COMPLAINT_STATUSES, adminStatusLabel, complaintListSearch, type ComplaintListSearch, type ComplaintRow, type ComplaintStats } from "@/lib/complaints";
import { when } from "@/lib/money";
import { adminComplaintDesk } from "@/lib/shop-fns";

export const Route = createFileRoute("/admin/complaints/")({
  validateSearch: (search: Record<string, unknown>) => complaintListSearch(search),
  component: AdminComplaintsPage,
});

const emptyStats: ComplaintStats = { total: 0, fresh: 0, unread: 0, pending: 0, awaiting: 0, resolved: 0 };

function AdminComplaintsPage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const [rows, setRows] = useState<ComplaintRow[]>([]);
  const [stats, setStats] = useState<ComplaintStats>(emptyStats);
  const [q, setQ] = useState(search.q);
  const [status, setStatus] = useState(search.status);
  const [category, setCategory] = useState(search.category);
  const [sort, setSort] = useState(search.sort);
  const [unreadOnly, setUnreadOnly] = useState(search.unread === "1");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);

  const go = (next: Partial<ComplaintListSearch>) => {
    void navigate({
      to: "/admin/complaints",
      search: complaintListSearch({ ...search, ...next }),
    });
  };

  useEffect(() => {
    setQ(search.q);
    setStatus(search.status);
    setCategory(search.category);
    setSort(search.sort);
    setUnreadOnly(search.unread === "1");
    setLoading(true);
    adminComplaintDesk({
      data: {
        q: search.q,
        status: search.status,
        category: search.category,
        sort: search.sort,
        page: search.page,
        unread: search.unread === "1",
      },
    })
      .then((res) => {
        if (res.error) {
          setError(res.error);
          toast.error(res.error);
        } else setError("");
        setRows(Array.isArray(res.rows) ? res.rows : []);
        setStats(res.stats || emptyStats);
        setPages(res.pages || 1);
        setTotal(res.total || 0);
      })
      .catch(() => setError("Could not load complaints."))
      .finally(() => setLoading(false));
  }, [search.q, search.status, search.category, search.sort, search.unread, search.page]);

  const cards = [
    ["Total", stats.total, { status: "", unread: "" as const }, search.status === "" && search.unread !== "1"],
    ["New", stats.fresh, { status: "new", unread: "" as const }, search.status === "new"],
    ["Unread", stats.unread, { status: "", unread: "1" as const }, search.unread === "1" && search.status === ""],
    ["Awaiting admin", stats.pending, { status: "under_review", unread: "" as const }, search.status === "under_review"],
    ["Awaiting customer", stats.awaiting, { status: "awaiting_customer", unread: "" as const }, search.status === "awaiting_customer"],
    ["Resolved", stats.resolved, { status: "resolved", unread: "" as const }, search.status === "resolved"],
  ] as const;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-extrabold">Complaints</h1>
        <p className="mt-1 text-sm text-muted">Open a complaint to read it and reply. The customer sees the same conversation.</p>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {cards.map(([label, count, next, on]) => (
          <button
            key={label}
            type="button"
            onClick={() => go({ ...next, page: 1 })}
            className={`rounded-card border bg-card p-3 text-left shadow-card ${on ? "border-primary" : "border-line"}`}
          >
            <p className="text-xs text-muted">{label}</p>
            <p className="text-2xl font-extrabold">{count.toLocaleString("en-NG")}</p>
          </button>
        ))}
      </div>
      <form
        className="grid gap-2 rounded-card border border-line bg-card p-4 shadow-card sm:grid-cols-2 lg:grid-cols-5"
        onSubmit={(event) => {
          event.preventDefault();
          go({ q, status, category, sort, unread: unreadOnly ? "1" : "", page: 1 });
        }}
      >
        <input className={inputClass} value={q} onChange={(event) => setQ(event.target.value)} placeholder="Reference, name, email or order" />
        <select className={inputClass} value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">All statuses</option>
          {COMPLAINT_STATUSES.map((item) => <option key={item} value={item}>{adminStatusLabel(item)}</option>)}
        </select>
        <select className={inputClass} value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="">All categories</option>
          {COMPLAINT_CATEGORIES.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <select className={inputClass} value={sort} onChange={(event) => setSort(event.target.value === "oldest" ? "oldest" : "newest")}>
          <option value="newest">Newest</option>
          <option value="oldest">Oldest</option>
        </select>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={unreadOnly} onChange={(event) => setUnreadOnly(event.target.checked)} />
          Unread only
        </label>
        <Button type="submit">Search</Button>
      </form>
      {loading ? <p className="text-sm text-muted">Loading complaints…</p> : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <div className="space-y-3">
        {rows.map((row) => (
          <Link
            key={row.id}
            to="/admin/complaints/$id"
            params={{ id: row.id }}
            search={search}
            className="block rounded-card border border-line bg-card p-4 text-sm shadow-card"
          >
            <div className="flex items-start justify-between gap-2">
              <p className="font-extrabold text-primary">{row.reference}{row.adminUnread ? " · unread" : ""}</p>
              <StatusPill status={row.status} admin />
            </div>
            <p className="mt-1 font-semibold">{row.subject}</p>
            <p className="text-xs text-muted">{row.userName || "Customer"} · {row.userEmail}</p>
            <p className="text-xs text-muted">Account {row.userId}</p>
            <p className="mt-1 text-xs text-muted">{row.category} · {when(row.createdAt)}{row.orderRef ? ` · ${row.orderRef}` : ""}</p>
            <p className="mt-2 text-muted">{row.body.slice(0, 220)}</p>
            <p className="mt-2 text-xs text-muted">{row.lastReplyAt ? `Last reply ${when(row.lastReplyAt)}` : "No reply yet"}</p>
          </Link>
        ))}
      </div>
      {!loading && !rows.length ? <p className="text-sm text-muted">No complaints match that search.</p> : null}
      <div className="flex items-center justify-between gap-3 text-sm">
        <p className="text-muted">{total.toLocaleString("en-NG")} in this filter · page {search.page} of {pages}</p>
        <div className="flex gap-2">
          <Button tone="soft" disabled={search.page <= 1 || loading} onClick={() => go({ page: search.page - 1 })}>Previous</Button>
          <Button tone="soft" disabled={search.page >= pages || loading} onClick={() => go({ page: search.page + 1 })}>Next</Button>
        </div>
      </div>
    </div>
  );
}
