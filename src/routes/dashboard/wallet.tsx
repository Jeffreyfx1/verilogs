import { useEffect, useMemo, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button, Field, inputClass } from "@/components/ui";
import { naira, when } from "@/lib/money";
import { topupQuote } from "@/lib/catalog";
import { beginFlutterwave, confirmFlutterwave, confirmPaystack, hostStatus, pullShop, purchasePreview } from "@/lib/shop-fns";
import { useStore, useUser } from "@/lib/store";
import { trackCheckout, trackWalletDeposit } from "@/lib/tiktok-client";

export const Route = createFileRoute("/dashboard/wallet")({ component: WalletPage });

const PRESETS = [1000, 2000, 5000, 10000, 20000, 50000];

function WalletPage() {
  const user = useUser();
  const allTxns = useStore((s) => s.txns);
  const session = useStore((s) => s.sessionUserId);
  const settings = useStore((s) => s.settings);
  const adopt = useStore((s) => s.adopt);
  const buy = useStore((s) => s.buy);
  const nav = useNavigate();
  const txns = useMemo(() => allTxns.filter((t) => t.userId === session && t.kind === "topup"), [allTxns, session]);
  const [amount, setAmount] = useState(5000);
  const [custom, setCustom] = useState("");
  const [item, setItem] = useState("");
  const [productId, setProductId] = useState("");
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof purchasePreview>> | null>(null);
  const [gatewayReady, setGatewayReady] = useState<boolean | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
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
    hostStatus().then((s) => setGatewayReady(s.flutterwave)).catch(() => setGatewayReady(false));
    if (id) {
      purchasePreview({ data: { productId: id } })
        .then((res) => setPreview(res))
        .catch(() => setPreview({ error: "Could not open checkout." }));
    }
    const flutterwaveReturn = gateway === "flutterwave" || txRef.startsWith("fw_");
    if (!flutterwaveReturn && !reference) return;
    const done = (message: string, tone: "ok" | "wait" | "bad") => {
      setNotice(message);
      if (tone === "ok") toast.success(message);
      else if (tone === "wait") toast.message(message);
      else toast.error(message);
      window.history.replaceState({}, "", id ? `/dashboard/wallet?product=${encodeURIComponent(id)}` : "/dashboard/wallet");
    };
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
        .catch(() => done("Could not confirm the Flutterwave payment.", "bad"));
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
            toast.success("Paystack confirmed the top up");
            trackWalletDeposit(reference);
          }
        }
        window.history.replaceState({}, "", id ? `/dashboard/wallet?product=${encodeURIComponent(id)}` : "/dashboard/wallet");
      })
      .catch(() => toast.error("Could not confirm the Paystack payment."));
  }, [adopt]);
  if (!user) return null;
  const value = custom ? Number(custom) : amount;
  const quote = topupQuote(Number.isFinite(value) ? value : 0, settings || { paystackPercent: 0, paystackFlat: 0 });
  const pay = async () => {
    setBusy(true);
    try {
      const res = await beginFlutterwave({ data: { amount: value, productId } });
      if (res.error || !res.url) toast.error(res.error || "Flutterwave did not return a checkout link.");
      else {
        trackCheckout({ id: productId || "wallet", name: item || "Wallet top up", category: "wallet", value: quote.credit, quantity: 1 });
        window.location.href = res.url;
      }
    } catch {
      toast.error("Could not start Flutterwave.");
    } finally {
      setBusy(false);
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
            {gatewayReady === false ? <p className="mt-3 text-sm text-muted">Wallet top-up is not available right now. Flutterwave is not connected.</p> : null}
          </>
        )}
      </section>
    );
  }
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="rounded-card border border-line bg-card p-5 shadow-card">
        <h1 className="text-2xl font-extrabold">{item ? "Pay for this number" : "Fund wallet"}</h1>
        <p className="mt-1 text-sm text-muted">Balance {naira(user.balance)}. Flutterwave adds the wallet amount after the charge is verified. The site charge is not added to the wallet. Older Paystack top-ups stay in this history.</p>
        {notice ? <p className="mt-3 rounded-xl border border-line bg-paper px-3 py-2 text-sm">{notice}</p> : null}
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
        <Button className="mt-4 w-full" busy={busy} disabled={gatewayReady === false} onClick={() => void pay()}>
          {busy ? "Opening Flutterwave…" : item ? `Pay ${naira(quote.pay)} for this number` : `Pay ${naira(quote.pay)} with Flutterwave`}
        </Button>
        {quote.fee > 0 ? <p className="mt-2 text-sm text-muted">Wallet receives {naira(quote.credit)}. Site charge {naira(quote.fee)}.</p> : null}
        <p className="mt-2 text-sm text-muted">You pay on Flutterwave’s page. Card numbers are not entered on VeriLogs. NGN card, bank transfer and USSD appear when your Flutterwave account has them enabled.</p>
        {gatewayReady === false ? (
          <p className="mt-3 text-sm text-muted">
            Wallet top-up is not available right now. Flutterwave is not connected.
          </p>
        ) : null}
      </section>
      <section className="rounded-card border border-line bg-card p-5 shadow-card">
        <h2 className="font-bold">Top up history</h2>
        <div className="scroll-pane mt-3 divide-y divide-line">
          {txns.map((t) => (
            <div key={t.id} className="flex justify-between py-2 text-sm">
              <span>{when(t.createdAt)}<br /><span className="text-xs text-muted">{t.note}</span></span>
              <span className="font-semibold text-ok">{naira(t.amount)}</span>
            </div>
          ))}
          {!txns.length ? <p className="py-6 text-sm text-muted">No top ups yet.</p> : null}
        </div>
      </section>
    </div>
  );
}
