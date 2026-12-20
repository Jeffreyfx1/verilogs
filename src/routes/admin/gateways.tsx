import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { gatewayDesk, setGateway, testGateway } from "@/lib/shop-fns";

export const Route = createFileRoute("/admin/gateways")({ component: GatewaysPage });

type Desk = Awaited<ReturnType<typeof gatewayDesk>>;

const LABELS: Record<string, string> = { paystack: "Paystack", flutterwave: "Flutterwave", payscribe: "Payscribe" };

function GatewaysPage() {
  const [desk, setDesk] = useState<Desk | null>(null);
  const [busy, setBusy] = useState("");

  const load = () => {
    gatewayDesk().then(setDesk).catch(() => setDesk({ error: "Could not load payment gateways.", active: "payscribe", cards: [] }));
  };

  useEffect(() => { load(); }, []);

  const activate = (provider: string) => {
    setBusy(provider);
    setGateway({ data: { provider } })
      .then((res) => {
        if (res.error) toast.error(res.error);
        else toast.success(`${LABELS[provider] || "Provider"} is now used for new deposits.`);
        load();
      })
      .catch(() => toast.error("Could not change the payment gateway."))
      .finally(() => setBusy(""));
  };

  const test = (provider: string) => {
    setBusy(`test-${provider}`);
    testGateway({ data: { provider } })
      .then((res) => {
        if (res.error) toast.error(res.error);
        else if (res.state === "ok") toast.success(`${LABELS[provider]} accepted the connection.`);
        else toast.error(`${LABELS[provider]} did not accept the connection.`);
        load();
      })
      .catch(() => toast.error("Could not test that connection."))
      .finally(() => setBusy(""));
  };

  if (!desk) return <p className="text-sm text-muted">Checking payment gateways…</p>;
  if (desk.error) return <p className="text-sm text-muted">{desk.error}</p>;
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-extrabold">Payment gateways</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">New deposits use {LABELS[desk.active] || desk.active}. Existing deposits keep the provider they were opened with. Secrets stay on the server.</p>
      </div>
      <div className="grid gap-3 lg:grid-cols-3">
        {desk.cards.map((card) => (
          <article key={card.provider} className="rounded-card border border-line bg-card p-4 shadow-card">
            <p className="text-xs font-semibold text-muted">{card.active ? "Active" : "Inactive"}</p>
            <h2 className="mt-1 text-lg font-bold">{LABELS[card.provider]}</h2>
            <p className="mt-2 text-sm text-muted">{card.configured ? "Configured" : "Not configured"} · {card.lastState === "ok" ? "Connection accepted" : card.lastState ? "Connection not accepted" : "Not tested yet"}</p>
            {card.lastOkAt ? <p className="mt-1 text-xs text-muted">Last successful connection {card.lastOkAt}</p> : <p className="mt-1 text-xs text-muted">No successful connection test yet</p>}
            {card.lastCheckedAt ? <p className="mt-1 text-xs text-muted">Last test {card.lastCheckedAt} · HTTP {card.lastHttp}</p> : null}
            <p className="mt-2 text-sm leading-relaxed text-muted">{card.note}</p>
            <div className="mt-4 flex flex-col gap-2">
              <Button disabled={card.active} busy={busy === card.provider} onClick={() => activate(card.provider)}>{card.active ? "Active gateway" : "Activate"}</Button>
              <Button tone="soft" busy={busy === `test-${card.provider}`} onClick={() => test(card.provider)}>Test connection</Button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
