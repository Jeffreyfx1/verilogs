import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { adminHostStatus } from "@/lib/shop-fns";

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

type AdminStatus = Awaited<ReturnType<typeof adminHostStatus>>;

function HostingPage() {
  const [status, setStatus] = useState<AdminStatus | null>(null);
  useEffect(() => {
    adminHostStatus().then(setStatus).catch(() => setStatus({ error: "Only an admin can view connection details." }));
  }, []);
  if (!status) return <p className="text-sm text-muted">Checking connections…</p>;
  if (status.error) return <p className="text-sm text-muted">{status.error}</p>;
  const mode = status.flutterwaveEnv === "live" ? "live" : status.flutterwaveEnv === "sandbox" ? "sandbox" : "not set";
  const authBody = status.flutterwaveAuth === "ok"
    ? `Flutterwave accepted the secret key. Last check ${status.flutterwaveAuthAt}. HTTP ${status.flutterwaveAuthHttp}.`
    : status.flutterwaveAuth === "rejected"
      ? `Flutterwave rejected the secret key. HTTP ${status.flutterwaveAuthHttp}. No wallet was credited.`
      : status.flutterwaveAuth === "unreachable"
        ? `Flutterwave did not answer the connection check. HTTP ${status.flutterwaveAuthHttp}.`
        : "The secret key is not set, so the connection was not tested.";
  const webhookBody = status.flutterwaveWebhook === "received"
    ? `A Flutterwave webhook was accepted${status.flutterwaveWebhookAt ? ` at ${status.flutterwaveWebhookAt}` : ""}.`
    : status.flutterwaveWebhook === "rejected"
      ? "The last Flutterwave webhook was rejected. Wallets are not credited from a bad signature."
      : status.flutterwaveWebhook === "ready"
        ? "FLW_SECRET_HASH is set. No Flutterwave notice has arrived yet."
        : "FLW_SECRET_HASH is not set. Webhooks are rejected and do not credit a wallet.";
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-extrabold">Connections</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">Keys stay on the host. This page only shows whether each one is set. Values are not shown.</p>
      </div>
      <Row on={status.flutterwave} title="Flutterwave checkout" body={status.flutterwave ? `New wallet deposits use Flutterwave ${mode}. Customers are sent to the hosted payment page. The encryption key is not used.` : status.flutterwaveReason || "New wallet deposits stay off until FLW_ENV and a matching secret key are set."} />
      <Row on={status.flutterwaveAuth === "ok"} title="Flutterwave API" body={authBody} />
      <Row on={status.flutterwavePublicKey && !status.flutterwavePublicNote} title="Flutterwave public key" body={status.flutterwavePublicNote || (status.flutterwavePublicKey ? `Public key is set (${status.flutterwavePublicMode}). It is not sent to the browser for hosted checkout.` : "FLW_PUBLIC_KEY is not set. Hosted checkout does not need it.")} />
      <Row on={status.flutterwaveSecretKey && status.flutterwaveAuth === "ok"} title="Flutterwave secret key" body={status.flutterwaveSecretNote || (status.flutterwaveSecretKey ? `Secret key is set (${status.flutterwaveSecretMode}). It is used only on the server.` : "FLW_SECRET_KEY is not set. Checkout and verification cannot run.")} />
      <Row on={status.flutterwaveSecretHash} title="Flutterwave webhook" body={webhookBody} />
      <p className="text-sm text-muted">Encryption key: not required. Standard hosted checkout does not encrypt a card on VeriLogs.</p>
      {status.flutterwaveLastVerify ? <Row on={status.flutterwaveLastVerify.startsWith("successful")} title="Last Flutterwave verification" body={status.flutterwaveLastVerify} /> : null}
      <Row on={status.paystack} title="Paystack history" body={status.paystack ? "Older Paystack deposits can still be verified. New wallet top-ups use Flutterwave." : "The Paystack secret is not set. Historical Paystack rows stay in the deposit list."} />
      <Row on={status.resend} title="Email" body={status.resend ? "Account and wallet messages are emailed." : "Email is off. Customers still get notices inside the app."} />
      <Row on={status.google} title="Google sign-in" body={status.google ? "Customers can continue with Google." : "Google sign-in is off. Email and password still work."} />
      <Row on={!!status.appUrl} title="Public address" body={status.appUrl ? status.appUrl : "The public address is not set on the host."} />
      <Row on={status.ai} title="Support chat" body="Vera answers from your FAQs. Signed-in complaints are saved as tickets." />
    </div>
  );
}