import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { hostStatus } from "@/lib/shop-fns";

export const Route = createFileRoute("/admin/hosting")({ component: HostingPage });

function Row({ on, title, body }: { on: boolean; title: string; body: string }) {
  return (
    <article className="rounded-card border border-line bg-card p-4 shadow-card">
      <p className="text-xs font-semibold text-muted">{on ? "Connected" : "Not connected"}</p>
      <h2 className="mt-1 text-lg font-bold">{title}</h2>
      <p className="mt-2 text-sm leading-relaxed text-muted">{body}</p>
    </article>
  );
}

function HostingPage() {
  const [status, setStatus] = useState({
    paystack: false,
    flutterwave: false,
    flutterwaveEnv: "" as "" | "sandbox" | "live",
    flutterwavePublicKey: false,
    flutterwaveSecretKey: false,
    flutterwaveSecretHash: false,
    flutterwavePublicMode: "unset",
    flutterwaveSecretMode: "unset",
    resend: false,
    google: false,
    ai: false,
    appUrl: "",
  });
  useEffect(() => {
    hostStatus().then((next) => setStatus((prev) => ({ ...prev, ...next }))).catch(() => undefined);
  }, []);
  const mode = status.flutterwaveEnv === "live" ? "live" : status.flutterwaveEnv === "sandbox" ? "sandbox" : "not set";
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-extrabold">Connections</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">Keys stay on the host. This page only shows whether each one is set. Values are not shown.</p>
      </div>
      <Row on={status.flutterwave} title="Flutterwave checkout" body={status.flutterwave ? `New wallet deposits use Flutterwave ${mode}. Customers are sent to the hosted payment page.` : "New wallet deposits stay off until FLW_ENV and FLW_SECRET_KEY match (sandbox with a test secret, or live with a live secret)."} />
      <Row on={status.flutterwavePublicKey} title="Flutterwave public key" body={status.flutterwavePublicKey ? `Public key is set (${status.flutterwavePublicMode}). It is not sent to the browser for hosted checkout.` : "FLW_PUBLIC_KEY is not set. Hosted checkout does not need it in the browser."} />
      <Row on={status.flutterwaveSecretKey} title="Flutterwave secret key" body={status.flutterwaveSecretKey ? `Secret key is set (${status.flutterwaveSecretMode}). It is used only on the server.` : "FLW_SECRET_KEY is not set. Checkout and verification cannot run."} />
      <Row on={status.flutterwaveSecretHash} title="Flutterwave webhook hash" body={status.flutterwaveSecretHash ? "FLW_SECRET_HASH is set. Webhooks must send a matching verif-hash header." : "FLW_SECRET_HASH is not set. Webhooks are rejected and do not credit a wallet."} />
      <Row on={status.paystack} title="Paystack history" body={status.paystack ? "Older Paystack deposits can still be verified. New wallet top-ups use Flutterwave." : "The Paystack secret is not set. Historical Paystack rows stay in the deposit list."} />
      <Row on={status.resend} title="Email" body={status.resend ? "Account and wallet messages are emailed." : "Email is off. Customers still get notices inside the app."} />
      <Row on={status.google} title="Google sign-in" body={status.google ? "Customers can continue with Google." : "Google sign-in is off. Email and password still work."} />
      <Row on={!!status.appUrl} title="Public address" body={status.appUrl ? status.appUrl : "The public address is not set on the host."} />
      <Row on={status.ai} title="Support chat" body="Vera answers from your FAQs. Signed-in complaints are saved as tickets." />
    </div>
  );
}
