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
        <p className="mt-1 max-w-2xl text-sm text-muted">Keys stay on the host. This page only shows whether each one is set. Values are not shown. New deposits use {status.depositProvider === "flutterwave" ? "Flutterwave" : status.depositProvider === "paystack" ? "Paystack" : "Payscribe"}.</p>
      </div>
      <Row on={status.payscribeEnvMatch} title="Payscribe sandbox and live" body={status.payscribeEnvMatch ? `PAYSCRIBE_ENV is ${status.payscribeEnv || "unset"} and the secret is a ${status.payscribeSecretMode} key. Sandbox calls use sandbox.payscribe.ng. Live calls use api.payscribe.ng. A mismatched secret is not sent.` : status.payscribeReason || "Sandbox and live consistency is not confirmed. A mismatched secret is not sent."} />
      <Row on={status.payscribeAuth === "ok"} title="Payscribe API authentication" body={status.payscribeAuth === "ok" ? `Payscribe accepted the ${status.payscribeSecretMode} secret. Last check ${status.payscribeAuthAt}. HTTP ${status.payscribeAuthHttp}. This is not proof that a customer payment will succeed.` : status.payscribeAuth === "rejected" ? `Payscribe rejected the secret or blocked the request. HTTP ${status.payscribeAuthHttp}. A 403 can be an IP allowlist. No wallet was credited.` : status.payscribeAuth === "unreachable" ? `Payscribe did not answer the connection check. HTTP ${status.payscribeAuthHttp}.` : status.payscribeReason ? `${status.payscribeReason} The secret was not sent.` : "The Payscribe secret is not set, so the connection was not tested."} />
      <Row on={status.payscribeHostedCheckout} title="Payscribe hosted checkout" body={status.payscribeHostedCheckout ? "The server can open a Payscribe checkout session and lock the wallet amount before the customer is sent to checkout.payscribe.co." : "Hosted checkout stays off until PAYSCRIBE_ENV and a matching secret are set."} />
      <Row on={status.payscribeBankTransfer} title="Payscribe bank transfer" body={status.payscribeBankTransfer ? "A dynamic virtual account is requested for the exact amount and expires after one hour. An account is shown only when Payscribe returns one." : "Bank transfer stays off until Payscribe checkout is configured. No account number is invented."} />
      <Row on={status.payscribeSecretKey} title="Payscribe secret key" body={status.payscribeSecretKey ? `Secret key is set (${status.payscribeSecretMode}). It is used only on the server.` : "The Payscribe secret key is not set. Checkout and verification cannot run."} />
      <Row on={status.payscribeWebhookSecret || status.payscribeSecretKey} title="Payscribe webhook configuration" body={status.payscribeWebhookSecret ? "A webhook secret is set. Payscribe must sign the raw body with X-Payscribe-Signature. Unsigned notices are rejected." : status.payscribeSecretKey ? "No separate webhook secret is set. The API secret is used to check X-Payscribe-Signature, which is what the published JavaScript SDK does. Unsigned notices are rejected." : "No webhook secret is set. Webhooks are rejected and do not credit a wallet."} />
      <Row on={status.payscribeWebhook === "received"} title="Payscribe last webhook delivery" body={status.payscribeWebhook === "received" ? `The last Payscribe webhook was accepted${status.payscribeWebhookAt ? ` at ${status.payscribeWebhookAt}` : ""}.` : status.payscribeWebhook === "rejected" ? `The last Payscribe webhook was rejected. ${status.payscribeWebhookError || "The signature did not match."} Wallets are not credited from a bad signature.` : status.payscribeWebhook === "failed" ? `The last webhook signature matched, but processing did not finish. ${status.payscribeWebhookError || "The wallet was not credited from that notice."}` : "No Payscribe webhook has arrived yet."} />
      <Row tone="unused" title="Request signing and IP allowlist" body={`Render has no stable outbound IP. The published Payscribe SDK sends only a Bearer token and does not sign outbound requests, so VeriLogs does not invent X-Payscribe-Timestamp, X-Payscribe-Nonce, or X-Payscribe-Signature on API calls. ${status.payscribeSigningSecret ? "A signing secret is set, but it is not sent." : "No signing secret is set, and none is sent."} If Payscribe requires an IP allowlist, that is a dashboard step. Signing does not replace it until Payscribe publishes the canonical signature string.`} />
      <Row on={!!status.payscribeLastRecover} title="Last Payscribe recovery" body={status.payscribeLastRecover || "No Payscribe recovery has been recorded yet."} />
      <Row on={status.payscribePending === 0} title="Pending uncredited Payscribe deposits" body={`${status.payscribePending} Payscribe deposit${status.payscribePending === 1 ? "" : "s"} still awaiting payment, credit, or review.`} />
      <Row on={status.flutterwaveEnvMatch} title="Sandbox and live keys" body={envBody} />
      <Row on={status.flutterwaveAuth === "ok"} title="API authentication" body={authBody} />
      <Row on={status.flutterwaveConfigured} title="Hosted checkout" body={checkoutBody} />
      <Row tone="unused" title="Flutterwave public key" body={publicBody} />
      <Row on={status.flutterwaveSecretKey && status.flutterwaveAuth === "ok"} title="Flutterwave secret key" body={status.flutterwaveSecretNote || (status.flutterwaveSecretKey ? `Secret key is set (${status.flutterwaveSecretMode}). It is used only on the server.` : "FLW_SECRET_KEY is not set. Checkout and verification cannot run.")} />
      <Row on={status.flutterwaveSecretHash} title="Webhook configuration" body={webhookConfigBody} />
      <Row on={status.flutterwaveWebhook === "received"} title="Last webhook delivery" body={deliveryBody} />
      <p className="text-sm text-muted">Encryption key: not required. Standard hosted checkout does not encrypt a card on VeriLogs.</p>
      {status.flutterwaveLastVerify ? <Row on={status.flutterwaveLastVerify.startsWith("successful")} title="Last Flutterwave verification" body={status.flutterwaveLastVerify} /> : null}
      <Row on={status.paystack} title="Paystack history" body={status.paystack ? "Older Paystack deposits can still be verified. New wallet top-ups use the active deposit provider." : "The Paystack secret is not set. Historical Paystack rows stay in the deposit list."} />
      <Row on={status.resend} title="Email" body={status.resend ? "Account and wallet messages are emailed." : "Email is off. Customers still get notices inside the app."} />
      <Row on={status.google} title="Google sign-in" body={status.google ? "Customers can continue with Google." : "Google sign-in is off. Email and password still work."} />
      <Row on={!!status.appUrl} title="Public address" body={status.appUrl ? status.appUrl : "The public address is not set on the host."} />
      <Row on={status.ai} title="Support chat" body="Vera answers from your FAQs. Signed-in complaints are saved as tickets." />
    </div>
  );
}