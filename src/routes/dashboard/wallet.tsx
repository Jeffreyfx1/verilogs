import { useEffect, useRef, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button, Field, inputClass } from "@/components/ui";
import { naira, when } from "@/lib/money";
import { topupQuote } from "@/lib/catalog";
import type { Data } from "@/lib/catalog";
import { beginDeposit, cancelCustomerCheckout, confirmCustomerCheckout, confirmFlutterwave, confirmPaystack, confirmPayscribe, hostStatus, myDeposits, openCustomerCheckout, pullShop, purchasePreview } from "@/lib/shop-fns";
import { useStore, useUser } from "@/lib/store";
import { trackCheckout, trackWalletDeposit } from "@/lib/tiktok-client";

export const Route = createFileRoute("/dashboard/wallet")({ component: WalletPage });

const FUNDING_UNAVAILABLE = "Wallet funding is temporarily unavailable. Please try again later.";
const EXPIRED = "This payment session has expired. Please start a new deposit.";
const PRESETS = [1000, 2000, 5000, 10000, 20000, 50000];

type CheckoutView = {
  error: string;
  method: "transfer" | "redirect" | "";
  bank: string;
  account: string;
  amount: number;
  url: string;
  phase: string;
  label: string;
};

function shopState(value: unknown): Data | null {
  return value && typeof value === "object" ? value as Data : null;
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
  const [deposits, setDeposits] = useState<Awaited<ReturnType<typeof myDeposits>>["deposits"]>([]);
  const [statusFilter, setStatusFilter] = useState("all");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const starting = useRef(false);
  const [checkout, setCheckout] = useState<CheckoutView | null>(null);
  const [checking, setChecking] = useState(false);
  const refreshDeposits = () => {
    myDeposits().then((res) => setDeposits(res.deposits)).catch(() => undefined);
  };
  const takeState = async (state: unknown, credited: boolean) => {
    const next = shopState(state);
    if (next) adopt(next);
    else if (credited) {
      const fresh = await pullShop().catch(() => null);
      if (fresh?.state) adopt(fresh.state);
    }
  };
  useEffect(() => {
    openCustomerCheckout()
      .then(async (res) => {
        if (res.phase === "credited") {
          const fresh = await pullShop().catch(() => null);
          if (fresh?.state) adopt(fresh.state);
          toast.success("Payment confirmed.");
          refreshDeposits();
          return;
        }
        if (res.phase === "expired" || (res.method === "transfer" && res.account)) setCheckout(res);
      })
      .catch(() => undefined);
  }, [adopt]);
  useEffect(() => {
    if (!checkout || checkout.method !== "transfer" || (checkout.phase !== "awaiting" && checkout.phase !== "processing")) return;
    const id = window.setInterval(() => {
      confirmCustomerCheckout()
        .then(async (res) => {
          await takeState(res.state, res.credited);
          if (res.credited) {
            setCheckout(null);
            toast.success(res.message || "Payment confirmed.");
            refreshDeposits();
            if (res.bought && res.orderId) nav({ to: "/purchase-result/$orderId", params: { orderId: res.orderId } });
            return;
          }
          if (res.phase === "expired") {
            setCheckout({ error: res.error || EXPIRED, method: "", bank: "", account: "", amount: res.amount, url: "", phase: "expired", label: "Payment expired" });
          }
        })
        .catch(() => undefined);
    }, 15000);
    return () => window.clearInterval(id);
  }, [checkout?.method, checkout?.phase, adopt, nav]);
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
    hostStatus().then((s) => setGatewayReady(s.funding)).catch(() => setGatewayReady(false));
    myDeposits().then((res) => setDeposits(res.deposits)).catch(() => setDeposits([]));
    if (id) {
      purchasePreview({ data: { productId: id } })
        .then((res) => setPreview(res))
        .catch(() => setPreview({ error: "Could not open checkout." }));
    }
    const flutterwaveReturn = gateway === "flutterwave" || txRef.startsWith("fw_");
    const payscribeReturn = gateway === "payscribe" || reference.startsWith("ps_") || txRef.startsWith("ps_");
    const paystackReturn = !flutterwaveReturn && !payscribeReturn && reference.startsWith("vl_");
    if (!flutterwaveReturn && !payscribeReturn && !paystackReturn) return;
    window.history.replaceState({}, "", id ? `/dashboard/wallet?product=${encodeURIComponent(id)}` : "/dashboard/wallet");
    const done = (message: string, tone: "ok" | "wait" | "bad") => {
      setNotice(message);
      if (tone === "ok") toast.success(message);
      else if (tone === "wait") toast.message(message);
      else toast.error(message);
    };
    const call = payscribeReturn
      ? confirmPayscribe({ data: { reference: reference.startsWith("ps_") ? reference : txRef } })
      : flutterwaveReturn
        ? confirmFlutterwave({ data: { txRef: txRef || reference, transactionId } })
        : confirmPaystack({ data: { reference } });
    call
      .then(async (res) => {
        await takeState(res.state, res.credited);
        if (res.bought && res.orderId) {
          nav({ to: "/purchase-result/$orderId", params: { orderId: res.orderId } });
          return;
        }
        if (res.credited) {
          trackWalletDeposit(reference || txRef);
          refreshDeposits();
          done(res.message || "Payment confirmed.", "ok");
          return;
        }
        const tone = res.phase === "pending" || res.phase === "delayed" || res.phase === "processing" ? "wait" : "bad";
        done(res.message || res.error || "Payment status updated.", tone);
      })
      .catch(() => done("Could not confirm the payment.", "bad"));
  }, [adopt, nav]);
  if (!user) return null;
  const value = custom ? Number(custom) : amount;
  const quote = topupQuote(Number.isFinite(value) ? value : 0, settings || { paystackPercent: 0, paystackFlat: 0 });
  const continueToPayment = async () => {
    if (starting.current) return;
    starting.current = true;
    setBusy(true);
    try {
      const res = await beginDeposit({ data: { amount: value, productId } });
      if (res.phase === "expired") {
        setCheckout(res);
        return;
      }
      if (res.error || (res.method !== "redirect" && !res.account)) {
        toast.error(res.error || FUNDING_UNAVAILABLE);
        return;
      }
      setCheckout(res);
      if (res.method === "transfer") trackCheckout({ id: productId || "wallet", name: item || "Wallet top up", category: "wallet", value: quote.credit, quantity: 1 });
    } catch {
      toast.error(FUNDING_UNAVAILABLE);
    } finally {
      starting.current = false;
      setBusy(false);
    }
  };
  const checkTransfer = async () => {
    if (!checkout || checkout.method !== "transfer") return;
    setChecking(true);
    try {
      const res = await confirmCustomerCheckout();
      await takeState(res.state, res.credited);
      if (res.credited) {
        setCheckout(null);
        toast.success(res.message || "Payment confirmed.");
        refreshDeposits();
        if (res.bought && res.orderId) nav({ to: "/purchase-result/$orderId", params: { orderId: res.orderId } });
        return;
      }
      if (res.phase === "expired") {
        setCheckout({ error: res.error || EXPIRED, method: "", bank: "", account: "", amount: res.amount, url: "", phase: "expired", label: "Payment expired" });
        return;
      }
      toast.message(res.message || res.error || "Payment is still pending.");
    } catch {
      toast.error("Could not confirm the payment.");
    } finally {
      setChecking(false);
    }
  };
  const cancelTransfer = async () => {
    setChecking(true);
    try {
      const res = await cancelCustomerCheckout();
      if (res.phase === "credited") {
        const fresh = await pullShop().catch(() => null);
        if (fresh?.state) adopt(fresh.state);
        setCheckout(null);
        toast.success("Payment confirmed.");
        refreshDeposits();
        return;
      }
      setCheckout(null);
      toast.message("Payment cancelled");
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
        {notice ? <p className="mt-3 rounded-xl border border-line bg-paper px-3 py-2 text-sm">{notice}</p> : null}
        {checkout?.phase === "expired" ? (
          <div className="mt-4 rounded-xl border border-line bg-paper p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">Complete your bank transfer</p>
            <p className="mt-3 text-sm">{EXPIRED}</p>
            <Button type="button" className="mt-4 min-h-11 w-full" busy={checking} onClick={() => void cancelTransfer()}>Start a new deposit</Button>
          </div>
        ) : checkout?.method === "redirect" && checkout.url ? (
          <div className="mt-4 rounded-xl border border-line bg-paper p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">Complete your payment</p>
            <p className="mt-2 text-sm font-semibold">Awaiting payment</p>
            <p className="mt-3 text-sm text-muted">Amount</p>
            <p className="text-3xl font-extrabold tracking-tight">{naira(checkout.amount || quote.pay)}</p>
            <p className="mt-3 text-sm text-muted">Card numbers are not entered on VeriLogs. This continues on a secure page. Your wallet is credited only after the payment is confirmed.</p>
            <a className="mt-4 inline-flex min-h-11 w-full items-center justify-center rounded-xl bg-primary px-4 font-semibold text-white" href={checkout.url}>Continue to payment</a>
          </div>
        ) : checkout?.method === "transfer" && checkout.account ? (
          <div className="mt-4 rounded-xl border border-line bg-paper p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">Complete your bank transfer</p>
            <p className="mt-2 text-sm font-semibold">Awaiting bank transfer</p>
            <p className="mt-3 text-sm text-muted">Bank</p>
            <p className="text-base font-semibold">{checkout.bank || "Transfer the exact amount to this account."}</p>
            <p className="mt-3 text-sm text-muted">Account number</p>
            <p className="break-all font-mono text-2xl font-extrabold tracking-wide">{checkout.account}</p>
            <p className="mt-3 text-sm text-muted">Amount to transfer</p>
            <p className="text-3xl font-extrabold tracking-tight">{naira(checkout.amount || quote.pay)}</p>
            <div className="mt-4 grid gap-2">
              <Button type="button" tone="soft" className="min-h-11 w-full" onClick={() => void copyText(checkout.account, "Account number copied")}>Copy account number</Button>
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
            <p className="mt-2 text-sm text-muted">Card numbers are not entered on VeriLogs. Your wallet is credited only after the payment is confirmed.</p>
            {gatewayReady === false ? <p className="mt-3 text-sm text-muted">{FUNDING_UNAVAILABLE}</p> : null}
          </>
        )}
      </section>
      <section className="rounded-card border border-line bg-card p-5 shadow-card">
        <h2 className="font-bold">Wallet deposits</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          {["all", "Successful", "Pending", "Failed", "Cancelled", "Expired"].map((id) => (
            <button key={id} type="button" className={`min-h-10 rounded-full border px-3 text-sm ${statusFilter === id ? "border-primary bg-paper text-primary" : "border-line"}`} onClick={() => setStatusFilter(id)}>{id === "all" ? "All statuses" : id}</button>
          ))}
        </div>
        <div className="scroll-pane mt-3 divide-y divide-line">
          {deposits.filter((row) => statusFilter === "all" || row.status === statusFilter).map((row) => (
            <div key={row.reference} className="py-3 text-sm">
              <div className="flex items-start justify-between gap-3">
                <span className="font-semibold">Wallet Deposit</span>
                <span className="font-semibold">{naira(row.credit)} {row.currency}</span>
              </div>
              <p className="mt-1 text-sm">{row.status}</p>
              <p className="mt-1 break-all text-xs text-muted">Reference: {row.reference}</p>
              <p className="text-xs text-muted">{when(row.createdAt)}</p>
            </div>
          ))}
          {!deposits.length ? <p className="py-6 text-sm text-muted">No wallet deposits yet.</p> : null}
        </div>
      </section>
    </div>
  );
}
