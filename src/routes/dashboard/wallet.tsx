import { useEffect, useRef, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button, Field, inputClass } from "@/components/ui";
import { naira, when } from "@/lib/money";
import { topupQuote } from "@/lib/catalog";
import { beginDeposit, cancelFlutterwaveTransfer, cancelPayscribeTransfer, confirmFlutterwave, confirmPaystack, confirmPayscribe, hostStatus, myDeposits, openFlutterwaveTransfer, openPayscribeTransfer, pullShop, purchasePreview } from "@/lib/shop-fns";
import { useStore, useUser } from "@/lib/store";
import { trackCheckout, trackWalletDeposit } from "@/lib/tiktok-client";

export const Route = createFileRoute("/dashboard/wallet")({ component: WalletPage });

const FUNDING_UNAVAILABLE = "Wallet funding is temporarily unavailable. Please try again later.";
const PRESETS = [1000, 2000, 5000, 10000, 20000, 50000];
const TRANSFER_KEY = "vl_fw_bank";
const PAYSCRIBE_KEY = "vl_ps_bank";
const PAYSCRIBE_CHECKOUT_KEY = "vl_ps_checkout";

type TransferView = {
  error: string;
  reference: string;
  credit: number;
  charge: number;
  account: string;
  bank: string;
  accountName: string;
  transferAmount: number;
  expiresAt: string;
  expiresMs: number | null;
  note: string;
  url?: string;
  providerLabel?: string;
  method?: "transfer" | "redirect";
  phase: "awaiting" | "processing" | "successful" | "failed" | "expired" | "cancelled";
  label: string;
};

function Countdown({ expiresMs }: { expiresMs: number | null }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!expiresMs) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [expiresMs]);
  if (!expiresMs) return null;
  const left = Math.max(0, expiresMs - now);
  const mins = Math.floor(left / 60000);
  const secs = Math.floor((left % 60000) / 1000);
  return <p className="text-sm font-semibold">{left === 0 ? "This account has expired." : `Time left ${mins}:${String(secs).padStart(2, "0")}`}</p>;
}

function WalletPage() {
  const user = useUser();
  const settings = useStore((s) => s.settings);
  const adopt = useStore((s) => s.adopt);
  const buy = useStore((s) => s.buy);
  const nav = useNavigate();
  const [amount, setAmount] = useState(5000);
  const [custom, setCustom] = useState("");
  const [item, setItem] = useState("");
  const [productId, setProductId] = useState("");
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof purchasePreview>> | null>(null);
  const [gatewayReady, setGatewayReady] = useState<boolean | null>(null);
  const [providerName, setProviderName] = useState("Payment");
  const [deposits, setDeposits] = useState<Awaited<ReturnType<typeof myDeposits>>["deposits"]>([]);
  const [providerFilter, setProviderFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const starting = useRef(false);
  const [transfer, setTransfer] = useState<TransferView | null>(null);
  const [checking, setChecking] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const savedPs = window.sessionStorage.getItem(PAYSCRIBE_KEY) || "";
    const savedFw = window.sessionStorage.getItem(TRANSFER_KEY) || "";
    const saved = savedPs.startsWith("ps_") ? savedPs : savedFw.startsWith("fw_") ? savedFw : "";
    if (!saved) return;
    const open = saved.startsWith("ps_") ? openPayscribeTransfer({ data: { reference: saved } }) : openFlutterwaveTransfer({ data: { reference: saved } });
    open
      .then((res) => {
        if (res.error || !res.account || res.phase === "cancelled" || res.phase === "failed" || res.phase === "successful") {
          window.sessionStorage.removeItem(saved.startsWith("ps_") ? PAYSCRIBE_KEY : TRANSFER_KEY);
          return;
        }
        setTransfer(res);
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!transfer || transfer.phase !== "awaiting") return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [transfer?.reference, transfer?.phase]);
  useEffect(() => {
    if (!transfer || transfer.phase === "successful" || transfer.phase === "failed" || transfer.phase === "cancelled") return;
    const id = window.setInterval(() => {
      const call = transfer.reference.startsWith("ps_")
        ? confirmPayscribe({ data: { reference: transfer.reference } })
        : confirmFlutterwave({ data: { txRef: transfer.reference } });
      call
        .then(async (res) => {
          if (res.state) adopt(res.state);
          else if (res.credited) {
            const fresh = await pullShop().catch(() => null);
            if (fresh?.state) adopt(fresh.state);
          }
          setTransfer((current) => current ? {
            ...current,
            phase: res.phase === "credited" ? "successful" : res.phase === "failed" || res.phase === "cancelled" ? res.phase : current.phase,
            label: res.phase === "credited" ? "Payment successful" : res.phase === "failed" ? "Payment failed" : res.phase === "cancelled" ? "Payment cancelled" : res.phase === "pending" || res.phase === "delayed" ? "Payment processing" : current.label,
          } : current);
          if (res.phase === "credited") {
            window.sessionStorage.removeItem(transfer.reference.startsWith("ps_") ? PAYSCRIBE_KEY : TRANSFER_KEY);
            toast.success(res.message || "Payment successful");
          }
        })
        .catch(() => undefined);
    }, 15000);
    return () => window.clearInterval(id);
  }, [transfer?.reference, transfer?.phase, adopt]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const due = Math.round(Number(params.get("amount")) || 0);
    const label = params.get("item") || "";
    const id = params.get("product") || "";
    const gateway = params.get("gateway") || "";
    const txRef = params.get("tx_ref") || "";
    const transactionId = params.get("transaction_id") || "";
    const reference = params.get("reference") || params.get("trxref") || "";
    if (due >= 100 && due <= 500000) {
      setCustom(String(due));
      setItem(label);
    }
    setProductId(id);
    hostStatus().then((s) => {
      setGatewayReady(s.funding);
      setProviderName(s.provider === "paystack" ? "Paystack" : s.provider === "flutterwave" ? "Flutterwave" : s.provider === "payscribe" ? "Payscribe" : "Payment");
    }).catch(() => setGatewayReady(false));
    myDeposits().then((res) => setDeposits(res.deposits)).catch(() => setDeposits([]));
    if (id) {
      purchasePreview({ data: { productId: id } })
        .then((res) => setPreview(res))
        .catch(() => setPreview({ error: "Could not open checkout." }));
    }
    const flutterwaveReturn = gateway === "flutterwave" || txRef.startsWith("fw_");
    const payscribeReturn = gateway === "payscribe" || reference.startsWith("ps_") || txRef.startsWith("ps_");
    if (!flutterwaveReturn && !payscribeReturn && !reference) return;
    const done = (message: string, tone: "ok" | "wait" | "bad") => {
      setNotice(message);
      if (tone === "ok") toast.success(message);
      else if (tone === "wait") toast.message(message);
      else toast.error(message);
      window.history.replaceState({}, "", id ? `/dashboard/wallet?product=${encodeURIComponent(id)}` : "/dashboard/wallet");
    };
    if (payscribeReturn) {
      const ref = [reference, txRef, window.sessionStorage.getItem(PAYSCRIBE_CHECKOUT_KEY) || ""].find((item) => item.startsWith("ps_")) || "";
      window.sessionStorage.removeItem(PAYSCRIBE_CHECKOUT_KEY);
      if (!ref) {
        done("We could not match this return to a payment. Your wallet was not credited.", "wait");
        return;
      }
      confirmPayscribe({ data: { reference: ref } })
        .then(async (res) => {
          if (res.state) adopt(res.state);
          else if (res.credited) {
            const fresh = await pullShop().catch(() => null);
            if (fresh?.state) adopt(fresh.state);
          }
          if (res.bought && res.orderId) {
            nav({ to: "/purchase-result/$orderId", params: { orderId: res.orderId } });
            return;
          }
          if (res.phase === "credited" && !res.bought) trackWalletDeposit(res.reference || ref);
          const tone = res.phase === "credited" ? "ok" : res.phase === "pending" || res.phase === "delayed" ? "wait" : "bad";
          done(res.message || res.error || "Payment status updated.", tone);
        })
        .catch(() => done("Could not confirm the payment.", "bad"));
      return;
    }
    if (flutterwaveReturn) {
      confirmFlutterwave({ data: { txRef: txRef || reference, transactionId } })
        .then(async (res) => {
          if (res.state) adopt(res.state);
          else if (res.credited) {
            const fresh = await pullShop().catch(() => null);
            if (fresh?.state) adopt(fresh.state);
          }
          if (res.bought && res.orderId) {
            nav({ to: "/purchase-result/$orderId", params: { orderId: res.orderId } });
            return;
          }
          if (res.phase === "credited" && !res.bought) trackWalletDeposit(res.reference || txRef || reference);
          const tone = res.phase === "credited" ? "ok" : res.phase === "pending" || res.phase === "delayed" ? "wait" : "bad";
          done(res.message || res.error || "Payment status updated.", tone);
        })
        .catch(() => done("Could not confirm the payment.", "bad"));
      return;
    }
    confirmPaystack({ data: { reference } })
      .then(async (res) => {
        if ("state" in res && res.state) adopt(res.state);
        else if (!("error" in res && res.error)) {
          const fresh = await pullShop().catch(() => null);
          if (fresh?.state) adopt(fresh.state);
        }
        if ("bought" in res && res.bought) {
          if ("error" in res && res.error) toast.error(res.error);
          else if ("orderId" in res && res.orderId) {
            nav({ to: "/purchase-result/$orderId", params: { orderId: res.orderId } });
            return;
          } else toast.success("Paid. The number is in Active numbers.");
        } else {
          if ("error" in res && res.error) toast.error(res.error);
          else {
            toast.success("Payment confirmed");
            trackWalletDeposit(reference);
          }
        }
        window.history.replaceState({}, "", id ? `/dashboard/wallet?product=${encodeURIComponent(id)}` : "/dashboard/wallet");
      })
      .catch(() => toast.error("Could not confirm the payment."));
  }, [adopt]);
  if (!user) return null;
  const value = custom ? Number(custom) : amount;
  const quote = topupQuote(Number.isFinite(value) ? value : 0, settings || { paystackPercent: 0, paystackFlat: 0 });
  const shown = transfer && transfer.phase === "awaiting" && transfer.expiresMs !== null && transfer.expiresMs <= now
    ? { ...transfer, phase: "expired" as const, label: "Payment expired" }
    : transfer;
  const continueToPayment = async () => {
    if (starting.current) return;
    starting.current = true;
    setBusy(true);
    try {
      const res = await beginDeposit({ data: { amount: value, productId } });
      if (res.error || (res.method !== "redirect" && !res.account)) {
        toast.error(res.error || FUNDING_UNAVAILABLE);
        return;
      }
      if (res.method === "redirect" && res.url) {
        setTransfer({ ...res, phase: "awaiting", label: res.label || `Continue on ${res.providerLabel || "the provider"}` });
        return;
      }
      window.sessionStorage.setItem(PAYSCRIBE_KEY, res.reference);
      setTransfer(res);
      trackCheckout({ id: productId || "wallet", name: item || "Wallet top up", category: "wallet", value: quote.credit, quantity: 1 });
    } catch {
      toast.error(FUNDING_UNAVAILABLE);
    } finally {
      starting.current = false;
      setBusy(false);
    }
  };
  const checkTransfer = async () => {
    if (!transfer) return;
    setChecking(true);
    try {
      const res = transfer.reference.startsWith("ps_")
        ? await confirmPayscribe({ data: { reference: transfer.reference } })
        : await confirmFlutterwave({ data: { txRef: transfer.reference } });
      if (res.state) adopt(res.state);
      else if (res.credited) {
        const fresh = await pullShop().catch(() => null);
        if (fresh?.state) adopt(fresh.state);
      }
      const phase = res.phase === "credited" ? "successful" : res.phase === "failed" || res.phase === "cancelled" ? res.phase : transfer.phase;
      setTransfer({
        ...transfer,
        phase,
        label: phase === "successful" ? "Payment successful" : phase === "failed" ? "Payment failed" : phase === "cancelled" ? "Payment cancelled" : res.phase === "pending" || res.phase === "delayed" ? "Payment processing" : transfer.label,
      });
      if (res.phase === "credited") {
        window.sessionStorage.removeItem(transfer.reference.startsWith("ps_") ? PAYSCRIBE_KEY : TRANSFER_KEY);
        toast.success(res.message || "Payment successful");
      } else toast.message(res.message || res.error || "Payment is still pending.");
    } catch {
      toast.error("Could not confirm the payment.");
    } finally {
      setChecking(false);
    }
  };
  const cancelTransfer = async () => {
    if (!transfer) return;
    setChecking(true);
    const key = transfer.reference.startsWith("ps_") ? PAYSCRIBE_KEY : TRANSFER_KEY;
    try {
      const res = transfer.reference.startsWith("ps_")
        ? await cancelPayscribeTransfer({ data: { reference: transfer.reference } })
        : await cancelFlutterwaveTransfer({ data: { reference: transfer.reference } });
      if (res.phase === "successful") {
        setTransfer(res);
        window.sessionStorage.removeItem(key);
        toast.success("Payment successful");
        return;
      }
      window.sessionStorage.removeItem(key);
      setTransfer(null);
      toast.message(res.error || "Payment cancelled");
    } catch {
      toast.error("Could not cancel this payment.");
    } finally {
      setChecking(false);
    }
  };
  const copyText = async (value: string, ok: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      toast.success(ok);
    } catch {
      toast.error("Could not copy that.");
    }
  };
  const payFromWallet = async () => {
    setBusy(true);
    try {
      const priced = preview && preview.error == null && "price" in preview ? preview : null;
      if (priced) trackCheckout({ id: productId, name: priced.name || priced.service || "Number", category: "number", value: priced.price, quantity: 1 });
      const res = await buy(productId, {});
      if (res.error) toast.error(res.error);
      else if (res.orderId) nav({ to: "/purchase-result/$orderId", params: { orderId: res.orderId } });
      else toast.success("Number reserved.");
    } catch {
      toast.error("Could not place that order.");
    } finally {
      setBusy(false);
    }
  };
  if (productId) {
    const order = preview && preview.error == null && "price" in preview ? preview : null;
    return (
      <section className="mx-auto max-w-lg rounded-card border border-line bg-card p-5 shadow-card">
        <h1 className="text-2xl font-extrabold">Pay for this number</h1>
        {!order ? <p className="mt-3 text-sm text-muted">{preview?.error || "Opening checkout…"}</p> : (
          <>
            <p className="mt-2 text-sm text-muted">{[order.service, order.country].filter(Boolean).join(" · ")}</p>
            <p className="mt-1 font-semibold">{order.operator || order.name}</p>
            <p className="mt-4 text-3xl font-extrabold">{naira(order.price)}</p>
            <p className="mt-2 text-sm text-muted">Wallet balance {naira(order.balance)}.</p>
            {order.short > 0 ? (
              <>
                <p className="mt-3 text-sm font-extrabold text-danger">Insufficient balance. Top up your balance to make this purchase.</p>
                <p className="mt-1 text-sm text-muted">This number is {naira(order.price)}. Your wallet has {naira(order.balance)}.</p>
                <Button className="mt-4 w-full" onClick={() => { setProductId(""); setPreview(null); setItem(""); window.history.replaceState({}, "", "/dashboard/wallet"); }}>Top up balance</Button>
              </>
            ) : (
              <Button className="mt-4 w-full" busy={busy} onClick={() => void payFromWallet()}>{busy ? "Reserving…" : `Pay ${naira(order.price)} from wallet`}</Button>
            )}
            {gatewayReady === false ? <p className="mt-3 text-sm text-muted">{FUNDING_UNAVAILABLE}</p> : null}
          </>
        )}
      </section>
    );
  }
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="rounded-card border border-line bg-card p-5 shadow-card">
        <h1 className="text-2xl font-extrabold">{item ? "Pay for this number" : "Fund wallet"}</h1>
        <p className="mt-1 text-sm text-muted">Balance {naira(user.balance)}. Choose an amount and continue. Your wallet is credited only after the payment is confirmed.</p>
        <p className="mt-2 text-sm font-semibold">Paying with {providerName}.</p>
        {notice ? <p className="mt-3 rounded-xl border border-line bg-paper px-3 py-2 text-sm">{notice}</p> : null}
        {shown && shown.url && !shown.account ? (
          <div className="mt-4 rounded-xl border border-line bg-paper p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">{shown.providerLabel || providerName}</p>
            <p className="mt-2 text-sm font-semibold">{shown.label}</p>
            <p className="mt-3 text-sm text-muted">Amount</p>
            <p className="text-3xl font-extrabold tracking-tight">{naira(shown.charge || quote.pay)}</p>
            <p className="mt-1 text-xs text-muted">Wallet receives {naira(shown.credit || quote.credit)}.</p>
            <p className="mt-3 text-sm text-muted">Payment reference</p>
            <p className="break-all font-mono text-sm">{shown.reference}</p>
            <p className="mt-3 text-sm text-muted">This payment continues on {shown.providerLabel || providerName}. VeriLogs does not collect card numbers and does not credit the wallet until the payment is verified.</p>
            <a className="mt-4 inline-flex min-h-11 w-full items-center justify-center rounded-xl bg-primary px-4 font-semibold text-white" href={shown.url}>Continue on {shown.providerLabel || providerName}</a>
          </div>
        ) : shown && shown.account ? (
          <div className="mt-4 rounded-xl border border-line bg-paper p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">{shown.providerLabel || providerName} transfer</p>
            <p className="mt-2 text-sm font-semibold">{shown.label}</p>
            <p className="mt-3 text-sm text-muted">Amount to transfer</p>
            <p className="text-3xl font-extrabold tracking-tight">{naira(shown.transferAmount || shown.charge)}</p>
            <p className="mt-1 text-xs text-muted">Wallet receives {naira(shown.credit || quote.credit)}.</p>
            {shown.bank ? (
              <>
                <p className="mt-3 text-sm text-muted">Bank</p>
                <p className="text-base font-semibold">{shown.bank}</p>
              </>
            ) : <p className="mt-3 text-sm text-muted">The account number was returned without a bank name. Transfer the exact amount to that account.</p>}
            <p className="mt-3 text-sm text-muted">Account number</p>
            <p className="break-all font-mono text-2xl font-extrabold tracking-wide">{shown.account}</p>
            {shown.accountName ? <p className="mt-2 text-sm">Account name: <span className="font-semibold">{shown.accountName}</span></p> : null}
            <p className="mt-3 text-sm text-muted">Payment reference</p>
            <p className="break-all font-mono text-sm">{shown.reference}</p>
            <div className="mt-3"><Countdown expiresMs={shown.expiresMs} /></div>
            <div className="mt-4 grid gap-2">
              <Button type="button" tone="soft" className="min-h-11 w-full" onClick={() => void copyText(shown.account, "Account number copied")}>Copy account number</Button>
              <Button type="button" tone="soft" className="min-h-11 w-full" onClick={() => void copyText(shown.reference, "Reference copied")}>Copy payment reference</Button>
              <Button type="button" className="min-h-11 w-full" busy={checking} onClick={() => void checkTransfer()}>{checking ? "Checking…" : "I've made payment"}</Button>
              <Button type="button" tone="soft" className="min-h-11 w-full" disabled={checking} onClick={() => void cancelTransfer()}>Cancel payment</Button>
            </div>
          </div>
        ) : (
          <>
            <div className="preset-grid mt-4 grid grid-cols-3 gap-2">
              {PRESETS.map((n) => (
                <button key={n} type="button" onClick={() => { setAmount(n); setCustom(""); }} className={`min-h-11 rounded-xl border px-2 py-3 text-sm font-semibold ${!custom && amount === n ? "border-primary bg-paper text-primary" : "border-line"}`}>
                  {naira(n)}
                </button>
              ))}
            </div>
            <div className="mt-4">
              <Field label="Custom amount" hint="Between ₦100 and ₦500,000">
                <input className={inputClass} inputMode="numeric" value={custom} onChange={(e) => setCustom(e.target.value.replace(/[^\d]/g, ""))} placeholder="Other amount" />
              </Field>
            </div>
            {quote.fee > 0 ? <p className="mt-2 text-sm text-muted">Wallet receives {naira(quote.credit)}. You transfer {naira(quote.pay)}.</p> : null}
            <Button type="button" className="mt-4 min-h-11 w-full" busy={busy} disabled={gatewayReady !== true} onClick={() => void continueToPayment()}>
              {busy ? "Preparing payment…" : "Continue to payment"}
            </Button>
            <p className="mt-2 text-sm text-muted">{providerName === "Paystack" ? "Paystack opens its own secure page. Card numbers are not entered on VeriLogs." : "The account stays on this page. Transfer the exact amount before the timer ends. Card numbers are not entered on VeriLogs."}</p>
            {gatewayReady === false ? <p className="mt-3 text-sm text-muted">{FUNDING_UNAVAILABLE}</p> : null}
          </>
        )}
      </section>
      <section className="rounded-card border border-line bg-card p-5 shadow-card">
        <h2 className="font-bold">Wallet deposits</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          {["all", "paystack", "flutterwave", "payscribe"].map((id) => (
            <button key={id} type="button" className={`min-h-10 rounded-full border px-3 text-sm ${providerFilter === id ? "border-primary bg-paper text-primary" : "border-line"}`} onClick={() => setProviderFilter(id)}>{id === "all" ? "All providers" : id[0].toUpperCase() + id.slice(1)}</button>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          {["all", "Successful", "Pending", "Failed", "Cancelled", "Expired"].map((id) => (
            <button key={id} type="button" className={`min-h-10 rounded-full border px-3 text-sm ${statusFilter === id ? "border-primary bg-paper text-primary" : "border-line"}`} onClick={() => setStatusFilter(id)}>{id === "all" ? "All statuses" : id}</button>
          ))}
        </div>
        <div className="scroll-pane mt-3 divide-y divide-line">
          {deposits.filter((row) => (providerFilter === "all" || row.provider === providerFilter) && (statusFilter === "all" || row.status === statusFilter)).map((row) => (
            <div key={row.reference} className="py-3 text-sm">
              <div className="flex items-start justify-between gap-3">
                <span className="font-semibold">{row.label}</span>
                <span className="font-semibold">{naira(row.credit)} {row.currency}</span>
              </div>
              <p className="mt-1 text-xs text-muted">{row.status} · {row.creditStatus}</p>
              <p className="mt-1 break-all font-mono text-xs text-muted">{row.reference}</p>
              {row.providerReference && row.providerReference !== row.reference ? <p className="break-all font-mono text-xs text-muted">{row.providerReference}</p> : null}
              <p className="text-xs text-muted">{when(row.createdAt)}</p>
            </div>
          ))}
          {!deposits.length ? <p className="py-6 text-sm text-muted">No wallet deposits yet.</p> : null}
        </div>
      </section>
    </div>
  );
}
