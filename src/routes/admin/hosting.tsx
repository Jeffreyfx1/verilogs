import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { adminHostStatus } from "@/lib/shop-fns";

export const Route = createFileRoute("/admin/hosting")({ component: HostingPage });

function Row({ on = false, tone, title, body }: { on?: boolean; tone?: "on" | "off" | "unused"; title: string; body: string }) {
  const state = tone || (on ? "on" : "off");
  const label = state === "on" ? "Connected" : state === "unused" ? "Not required" : "Not connected";
  return (
    <article className="rounded-card border border-line bg-card p-4 shadow-card">
      <p className="text-xs font-semibold text-muted">{label}</p>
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
    ? `Flutterwave accepted the ${status.flutterwaveSecretMode} secret. Last check ${status.flutterwaveAuthAt}. HTTP ${status.flutterwaveAuthHttp}.`
    : status.flutterwaveAuth === "rejected"
      ? `Flutterwave rejected the secret key. HTTP ${status.flutterwaveAuthHttp}. No wallet was credited.`
      : status.flutterwaveAuth === "unreachable"
        ? `Flutterwave did not answer the connection check. HTTP ${status.flutterwaveAuthHttp}.`
        : status.flutterwaveReason
          ? `${status.flutterwaveReason} The secret was not sent to Flutterwave.`
          : "The secret key is not set, so the connection was not tested.";
  const envBody = status.flutterwaveEnvMatch
    ? `FLW_ENV is ${mode} and the secret key is a ${status.flutterwaveSecretMode} key. Checkout and verification send only that secret to api.flutterwave.com. Sandbox does not use a live key or a separate live host.`
    : status.flutterwaveReason || status.flutterwaveSecretNote || "Sandbox and live consistency is not confirmed. A mismatched secret is not sent.";
  const checkoutBody = status.flutterwaveConfigured
    ? `The server can open Flutterwave Standard hosted checkout in ${mode} with the secret key. Customers go to checkout.flutterwave.com. A public key is not required. The encryption key is not used.`
    : status.flutterwaveReason
      ? `${status.flutterwaveReason} No checkout is created with that secret.`
      : "Hosted checkout stays off until FLW_ENV and a secret key are set.";
  const publicBody = !status.flutterwavePublicKey
    ? "FLW_PUBLIC_KEY is not set. Server-created hosted checkout does not need a public key or an encryption key."
    : status.flutterwavePublicNote || `Public key is set (${status.flutterwavePublicMode}). It is not sent to the browser and does not decide whether checkout is on.`;
  const deliveryBody = status.flutterwaveWebhook === "received"
    ? `The last Flutterwave webhook was accepted${status.flutterwaveWebhookAt ? ` at ${status.flutterwaveWebhookAt}` : ""}.`
    : status.flutterwaveWebhook === "rejected"
      ? `The last Flutterwave webhook was rejected. This delivery is not operational. ${status.flutterwaveWebhookError || "The signature did not match."} Wallets are not credited from a bad signature.`
      : status.flutterwaveWebhook === "failed"
        ? `The last webhook signature matched, but processing did not finish. ${status.flutterwaveWebhookError || "The wallet was not credited from that notice."}`
        : "No Flutterwave webhook has arrived yet.";
  const webhookConfigBody = status.flutterwaveSecretHash
    ? "FLW_SECRET_HASH is set. Flutterwave must send that current value in verif-hash, or sign the raw body in flutterwave-signature. Unsigned webhooks are rejected. An older hash is not accepted."
    : "FLW_SECRET_HASH is not set. Webhooks are rejected and do not credit a wallet.";
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-extrabold">Connections</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">Keys stay on the host. This page only shows whether each one is set. Values are not shown.</p>
      </div>
      <Row on={status.flutterwaveEnvMatch} title="Sandbox and live keys" body={envBody} />
      <Row on={status.flutterwaveAuth === "ok"} title="API authentication" body={authBody} />
      <Row on={status.flutterwaveConfigured} title="Hosted checkout" body={checkoutBody} />
      <Row tone="unused" title="Flutterwave public key" body={publicBody} />
      <Row on={status.flutterwaveSecretKey && status.flutterwaveAuth === "ok"} title="Flutterwave secret key" body={status.flutterwaveSecretNote || (status.flutterwaveSecretKey ? `Secret key is set (${status.flutterwaveSecretMode}). It is used only on the server.` : "FLW_SECRET_KEY is not set. Checkout and verification cannot run.")} />
      <Row on={status.flutterwaveSecretHash} title="Webhook configuration" body={webhookConfigBody} />
      <Row on={status.flutterwaveWebhook === "received"} title="Last webhook delivery" body={deliveryBody} />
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