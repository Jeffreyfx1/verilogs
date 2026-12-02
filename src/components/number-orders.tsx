import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { operatorLabel } from "@/components/operator-card";
import { inputClass } from "@/components/ui";
import { naira, when } from "@/lib/money";
import {
  NUMBER_TIPS,
  countryFlag,
  listNumberOrders,
  numberCancelAvailable,
  numberStatusLabel,
  rentFinishAvailable,
  storedSmsCount,
  type HistoryFilter,
  type NumberMode,
  type NumberOrderRow,
  type NumberScope,
  type NumberView,
} from "@/lib/number-orders";
import { cancelRentNumber, cancelServer1Number, cancelUsaNumber, finishRentNumber, purchaseResult } from "@/lib/shop-fns";
import { useStore } from "@/lib/store";

const HISTORY_FILTERS: { id: HistoryFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "completed", label: "Completed" },
  { id: "cancelled", label: "Cancelled" },
  { id: "expired", label: "Expired" },
  { id: "refunded", label: "Refunded" },
];

export function NumberOrders({
  scope,
  orders,
  userId,
  buyAnchor,
  buyLabel = "Buy a number",
  allowFinish = false,
}: {
  scope: NumberScope;
  orders: NumberOrderRow[];
  userId: string;
  buyAnchor: string;
  buyLabel?: string;
  allowFinish?: boolean;
}) {
  const adopt = useStore((s) => s.adopt);
  const tickWaiting = useStore((s) => s.tickWaiting);
  const [view, setView] = useState<NumberView>("active");
  const [mode, setMode] = useState<NumberMode>("active");
  const [history, setHistory] = useState<HistoryFilter>("all");
  const [q, setQ] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState("");
  const [confirmId, setConfirmId] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});

  const shown = useMemo(
    () => listNumberOrders({ orders, userId, scope, q, view, mode, history, now }),
    [orders, userId, scope, q, view, mode, history, now],
  );
  const activeCount = useMemo(
    () => listNumberOrders({ orders, userId, scope, q, view: "active", mode: "active", now }).length,
    [orders, userId, scope, q, now],
  );
  const historyCount = useMemo(
    () => listNumberOrders({ orders, userId, scope, q, view: "history", history: "all", now }).length,
    [orders, userId, scope, q, now],
  );
  const ticking = view === "active" && shown.some((order) => order.expiresAt);

  useEffect(() => {
    if (!ticking && !(view === "active" && mode === "window")) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking, view, mode]);

  const checkSms = async (order: NumberOrderRow) => {
    if (!order.providerOrderId) return;
    setBusy(`${order.id}:sms`);
    setNotes((prev) => ({ ...prev, [order.id]: "Checking for new SMS…" }));
    const before = storedSmsCount(order);
    try {
      const res = await purchaseResult({ data: { orderId: order.id, refresh: true } });
      tickWaiting();
      if (res.error || !res.view) {
        setNotes((prev) => ({ ...prev, [order.id]: "Unable to retrieve SMS. Try again." }));
        return;
      }
      const after = storedSmsCount({ code: res.view.code, messages: res.view.messages });
      setNotes((prev) => ({ ...prev, [order.id]: after > before ? "SMS received." : "No new SMS yet." }));
    } catch {
      setNotes((prev) => ({ ...prev, [order.id]: "Unable to retrieve SMS. Try again." }));
    } finally {
      setBusy("");
    }
  };

  const cancel = async (order: NumberOrderRow) => {
    if (!numberCancelAvailable(order)) return;
    setBusy(`${order.id}:cancel`);
    try {
      const res = order.server === "Rent number"
        ? await cancelRentNumber({ data: { orderId: order.id } })
        : order.server === "USA"
          ? await cancelUsaNumber({ data: { orderId: order.id } })
          : order.server === "Server 1"
            ? await cancelServer1Number({ data: { orderId: order.id } })
            : { error: "This number cannot be cancelled from here.", state: null };
      if (res.state) adopt(res.state);
      if (res.error) toast.error(safeNote(res.error, "Could not cancel this number. Nothing was refunded."));
      else toast.success(("notice" in res && res.notice) || "The service confirmed the cancellation.");
      setConfirmId("");
    } catch {
      toast.error("Could not cancel this number. Nothing was refunded.");
    } finally {
      setBusy("");
    }
  };

  const finish = async (order: NumberOrderRow) => {
    if (!allowFinish || !rentFinishAvailable(order)) return;
    setBusy(`${order.id}:finish`);
    try {
      const res = await finishRentNumber({ data: { orderId: order.id } });
      if (res.state) adopt(res.state);
      if (res.error) toast.error(safeNote(res.error, "Could not finish this rental."));
      else toast.success("Rental marked finished.");
    } catch {
      toast.error("Could not finish this rental.");
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="rounded-[1.4rem] border border-line bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-extrabold text-[#08324A]">{scope === "Rent number" ? "Rent numbers" : scope}</h2>
          <p className="text-xs text-muted">This list is only {scope}.</p>
        </div>
        <button type="button" className="shrink-0 rounded-full bg-[#08324A] px-3 py-2 text-xs font-extrabold text-white" onClick={() => document.getElementById(buyAnchor)?.scrollIntoView({ behavior: "smooth", block: "start" })}>
          {buyLabel}
        </button>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2" role="tablist" aria-label="Number orders">
        <TabButton selected={view === "active"} onClick={() => { setView("active"); setConfirmId(""); }} label="Active numbers" count={activeCount} />
        <TabButton selected={view === "history"} onClick={() => { setView("history"); setConfirmId(""); }} label="Order history" count={historyCount} />
      </div>

      <label className="relative mt-3 block">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#0B6E8A]" aria-hidden="true">
          <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2.4">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" strokeLinecap="round" />
          </svg>
        </span>
        <input
          className={`${inputClass} pl-9`}
          type="search"
          value={q}
          placeholder="Search phone, order or service"
          aria-label="Search your numbers by phone, order or service"
          onChange={(event) => setQ(event.target.value)}
        />
      </label>

      {view === "active" ? (
        <div className="mt-3">
          <div className="grid grid-cols-2 gap-2 rounded-full bg-[#E5F2F8] p-1">
            <ModeButton selected={mode === "active"} onClick={() => setMode("active")} label="Active orders" />
            <ModeButton selected={mode === "window"} onClick={() => setMode("window")} label="Order window" />
          </div>
          <p className="mt-2 text-xs text-muted">
            {mode === "window"
              ? "Numbers still inside their timer. An ended timer is not a refund. The wallet is credited only after the server confirms."
              : "Open orders stay listed until the service closes them."}
          </p>
        </div>
      ) : (
        <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
          {HISTORY_FILTERS.map((filter) => (
            <button key={filter.id} type="button" aria-pressed={history === filter.id} className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-extrabold ${history === filter.id ? "bg-[#0B6E8A] text-white" : "bg-[#E5F2F8] text-[#08324A]"}`} onClick={() => setHistory(filter.id)}>
              {filter.label}
            </button>
          ))}
        </div>
      )}

      <TipCarousel />

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        {shown.map((order) => {
          const label = numberStatusLabel(order);
          const service = order.service || order.title || "Number";
          const sms = storedSmsCount(order);
          const canCancel = view === "active" && numberCancelAvailable(order);
          const canFinish = allowFinish && view === "active" && rentFinishAvailable(order);
          const remain = view === "active" ? remainText(order.expiresAt, now) : "";
          return (
            <article key={order.id} className="rounded-2xl border border-line bg-[#E5F2F8] p-3">
              <div className="flex items-start gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#0B6E8A] text-sm font-extrabold text-white" aria-hidden="true">{service.trim().slice(0, 1).toUpperCase() || "?"}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <p className="truncate font-extrabold text-[#08324A]">{service}</p>
                    <span className={`shrink-0 rounded-full px-2 py-1 text-[11px] font-extrabold ${pillClass(label)}`}>{label}</span>
                  </div>
                  <p className="mt-1 text-xs text-muted">{countryFlag(order.country || "")} {[order.country, when(order.createdAt || "")].filter(Boolean).join(" · ")}</p>
                </div>
              </div>
              <p className="mt-3 font-extrabold tracking-tight text-[#08324A]">{order.phone || "Number pending"}</p>
              <p className="mt-1 text-xs text-muted">
                {[order.network ? operatorLabel(order.network) : "", naira(order.amount || 0), order.id].filter(Boolean).join(" · ")}
              </p>
              {sms > 0 ? <p className="mt-1 text-xs font-extrabold text-[#0B6E8A]">{sms} SMS</p> : null}
              {remain ? <p className="mt-1 text-xs font-extrabold text-[#0B6E8A]">{remain}</p> : null}
              {notes[order.id] ? <p className="mt-1 text-xs font-semibold text-[#08324A]">{notes[order.id]}</p> : null}
              <div className="mt-3 flex flex-wrap gap-2">
                <Link to="/purchase-result/$orderId" params={{ orderId: order.id }} className="rounded-xl bg-[#08324A] px-3 py-1.5 text-xs font-extrabold text-white">Open details</Link>
                {order.providerOrderId ? (
                  <button type="button" className="rounded-xl border border-[#0B6E8A] bg-white px-3 py-1.5 text-xs font-extrabold text-[#0B6E8A] disabled:opacity-60" disabled={!!busy} onClick={() => void checkSms(order)}>
                    {busy === `${order.id}:sms` ? "Checking…" : "Check SMS"}
                  </button>
                ) : null}
                {canFinish ? (
                  <button type="button" className="rounded-xl border border-line bg-white px-3 py-1.5 text-xs font-extrabold disabled:opacity-60" disabled={!!busy} onClick={() => void finish(order)}>Finish</button>
                ) : null}
              </div>
              {canCancel ? (
                confirmId === order.id ? (
                  <div className="mt-3 rounded-xl bg-white p-3 text-sm">
                    <p>Cancel this number? The wallet is credited only if the service confirms.</p>
                    <div className="mt-2 flex gap-2">
                      <button type="button" className="rounded-xl bg-[#c43d4b] px-3 py-1.5 text-xs font-extrabold text-white disabled:opacity-60" disabled={!!busy} onClick={() => void cancel(order)}>{busy === `${order.id}:cancel` ? "Checking…" : "Confirm cancel"}</button>
                      <button type="button" className="rounded-xl border border-line px-3 py-1.5 text-xs font-extrabold" onClick={() => setConfirmId("")}>Keep it</button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className="mt-3 rounded-xl border border-[#c43d4b] px-3 py-1.5 text-xs font-extrabold text-[#c43d4b]" onClick={() => setConfirmId(order.id)}>Cancel</button>
                )
              ) : null}
            </article>
          );
        })}
      </div>
      {!shown.length ? (
        <p className="py-6 text-sm text-muted">
          {view === "history"
            ? `No past ${scope} orders${q.trim() ? " match that search" : ""}.`
            : mode === "window"
              ? `No ${scope} numbers are inside the order window${q.trim() ? " for that search" : ""}.`
              : `No active ${scope} numbers${q.trim() ? " match that search" : ""}.`}
        </p>
      ) : null}
      <Link to="/dashboard/history" className="mt-3 inline-block text-xs font-extrabold text-[#0B6E8A]">All purchases</Link>
    </section>
  );
}

function TipCarousel() {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduce, setReduce] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduce(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    if (paused || reduce) return;
    const timer = window.setInterval(() => setIndex((current) => (current + 1) % NUMBER_TIPS.length), 7000);
    return () => window.clearInterval(timer);
  }, [paused, reduce]);

  return (
    <div className="mt-3 rounded-2xl bg-[#E5F2F8] px-4 py-3" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
      <p className="text-sm font-semibold text-[#08324A]" aria-live="polite">{NUMBER_TIPS[index]}</p>
      <div className="mt-2 flex gap-1" role="group" aria-label="Order tips">
        {NUMBER_TIPS.map((tip, tipIndex) => (
          <button
            key={tip}
            type="button"
            aria-pressed={tipIndex === index}
            aria-label={`Show tip ${tipIndex + 1}: ${tip}`}
            className={`grid size-8 place-items-center rounded-full text-xs font-extrabold ${tipIndex === index ? "bg-[#0B6E8A] text-white" : "bg-white text-[#08324A]"}`}
            onClick={() => setIndex(tipIndex)}
          >
            {tipIndex + 1}
          </button>
        ))}
      </div>
    </div>
  );
}

function TabButton({ selected, onClick, label, count }: { selected: boolean; onClick: () => void; label: string; count: number }) {
  return (
    <button type="button" role="tab" aria-selected={selected} className={`rounded-2xl px-3 py-2 text-left text-sm font-extrabold ${selected ? "bg-[#08324A] text-white" : "bg-[#E5F2F8] text-[#08324A]"}`} onClick={onClick}>
      {label}
      <span className="mt-0.5 block text-xs font-bold opacity-80">{count}</span>
    </button>
  );
}

function ModeButton({ selected, onClick, label }: { selected: boolean; onClick: () => void; label: string }) {
  return (
    <button type="button" aria-pressed={selected} className={`rounded-full px-2 py-1.5 text-xs font-extrabold ${selected ? "bg-white text-[#08324A] shadow-sm" : "text-[#0B6E8A]"}`} onClick={onClick}>
      {label}
    </button>
  );
}

function pillClass(label: string) {
  if (label === "Waiting") return "bg-amber-50 text-amber-800";
  if (label === "SMS received") return "bg-white text-[#0B6E8A]";
  if (label === "Completed") return "bg-emerald-50 text-emerald-800";
  if (label === "Refunded") return "bg-sky-50 text-sky-800";
  if (label === "Cancelled") return "bg-rose-50 text-rose-800";
  return "bg-white text-[#08324A]";
}

function remainText(expiresAt: string | undefined, now: number) {
  if (!expiresAt) return "";
  const end = Date.parse(expiresAt);
  if (!Number.isFinite(end)) return "";
  const left = Math.floor((end - now) / 1000);
  if (left <= 0) return "Timer ended. Status is being checked. Your wallet is credited only after the server confirms.";
  const hours = Math.floor(left / 3600);
  const minutes = Math.floor((left % 3600) / 60);
  const seconds = left % 60;
  const clock = hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}` : `${minutes}:${String(seconds).padStart(2, "0")}`;
  return `${clock} left`;
}

function safeNote(error: string, fallback: string) {
  const text = String(error || "").trim();
  if (!text || /https?:|5sim|getatext|bearer|api[_-]?key|token/i.test(text)) return fallback;
  return text;
}
