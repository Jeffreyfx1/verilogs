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
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-extrabold">Connections</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">Keys stay on the host. Values are not shown. New deposits use Payscribe. Release {status.release || "not reported by the host"}.</p>
      </div>
      <Row on={status.payscribeEnvMatch} title="Payscribe sandbox and live" body={status.payscribeEnvMatch ? `PAYSCRIBE_ENV is ${status.payscribeEnv || "unset"} and the secret is a ${status.payscribeSecretMode} key. Sandbox calls use sandbox.payscribe.ng. Live calls use api.payscribe.ng. A mismatched secret is not sent.` : status.payscribeReason || "Sandbox and live consistency is not confirmed. A mismatched secret is not sent."} />
      <Row on={status.payscribeAuth === "ok"} title="Payscribe API authentication" body={status.payscribeAuth === "ok" ? `Payscribe accepted the ${status.payscribeSecretMode} secret. Last check ${status.payscribeAuthAt}. HTTP ${status.payscribeAuthHttp}. This is not proof that a customer payment will succeed.` : status.payscribeAuth === "rejected" ? `Payscribe rejected the secret or blocked the request. HTTP ${status.payscribeAuthHttp}. ${status.payscribeAuthDetail || "A 403 can be an IP allowlist."} No wallet was credited.` : status.payscribeAuth === "unreachable" ? `Payscribe did not answer the connection check. HTTP ${status.payscribeAuthHttp}.` : status.payscribeReason ? `${status.payscribeReason} The secret was not sent.` : "The Payscribe secret is not set, so the connection was not tested."} />
      <Row on={status.payscribeHostedCheckout} title="Payscribe hosted checkout" body={status.payscribeHostedCheckout ? "The server can open a Payscribe checkout session and lock the wallet amount before the customer is sent to checkout.payscribe.co." : "Hosted checkout stays off until PAYSCRIBE_ENV and a matching secret are set."} />
      <Row on={status.payscribeBankTransfer} title="Payscribe bank transfer" body={status.payscribeBankTransfer ? "A dynamic virtual account is requested for the exact amount and expires after one hour. An account is shown only when Payscribe returns one." : "Bank transfer stays off until Payscribe checkout is configured. No account number is invented."} />
      <Row on={status.payscribeSecretKey} title="Payscribe secret key" body={status.payscribeSecretKey ? `Secret key is set (${status.payscribeSecretMode}). It is used only on the server.` : "The Payscribe secret key is not set. Checkout and verification cannot run."} />
      <Row on={status.payscribeWebhookSecret || status.payscribeSecretKey} title="Payscribe webhook configuration" body={status.payscribeWebhookSecret ? "A webhook secret is set. Payscribe must sign the raw body with X-Payscribe-Signature. Unsigned notices are rejected." : status.payscribeSecretKey ? "No separate webhook secret is set. The API secret is used to check X-Payscribe-Signature, which is what the published JavaScript SDK does. Unsigned notices are rejected." : "No webhook secret is set. Webhooks are rejected and do not credit a wallet."} />
      <Row on={status.payscribeWebhook === "received"} title="Payscribe last webhook delivery" body={status.payscribeWebhook === "received" ? `The last Payscribe webhook was accepted${status.payscribeWebhookAt ? ` at ${status.payscribeWebhookAt}` : ""}.` : status.payscribeWebhook === "rejected" ? `The last Payscribe webhook was rejected. ${status.payscribeWebhookError || "The signature did not match."} Wallets are not credited from a bad signature.` : status.payscribeWebhook === "failed" ? `The last webhook signature matched, but processing did not finish. ${status.payscribeWebhookError || "The wallet was not credited from that notice."}` : "No Payscribe webhook has arrived yet."} />
      <Row on={status.payscribeAuth === "ok"} title="Request signing and IP allowlist" body={`Payscribe's current documentation says every API call must come from a whitelisted IP. Render has no stable outbound IP, so collections such as temporary accounts are accepted from any IP only when request signing is turned on. The signature is HMAC-SHA256 of the timestamp, nonce, method, /api/v1 path, and SHA-256 of the raw body, joined by newlines. ${status.payscribeSigningSecret ? "A signing secret is set and is sent only inside that signature. If the dashboard has signing turned off, that one request is retried without the signature headers." : "No signing secret is set, so requests stay unsigned. Turn on Request Signing in the Payscribe dashboard and set PAYSCRIBE_SIGNING_SECRET to the pss_ secret."} ${status.payscribeAuthDetail ? `Last provider note: ${status.payscribeAuthDetail}` : ""}`} />
      <Row on={!!status.payscribeLastRecover} title="Last Payscribe recovery" body={status.payscribeLastRecover || "No Payscribe recovery has been recorded yet."} />
      <Row on={status.payscribePending === 0} title="Pending uncredited Payscribe deposits" body={`${status.payscribePending} Payscribe deposit${status.payscribePending === 1 ? "" : "s"} still awaiting payment, credit, or review.`} />
      <p className="pt-2 text-sm font-bold">Historical providers</p>
      <p className="text-sm text-muted">These are not used for new deposits. A missing key here does not block Payscribe.</p>
      <Row tone="unused" title="Sandbox and live keys" body="Historical Flutterwave setting. Not used for new deposits." />
      <Row tone="unused" title="API authentication" body="Historical Flutterwave check. Not used for new deposits." />
      <Row tone="unused" title="Hosted checkout" body="Historical Flutterwave checkout. New deposits open Payscribe." />
      <Row tone="unused" title="Flutterwave public key" body="Not required. New deposits do not use a Flutterwave public key." />
      <Row tone="unused" title="Flutterwave secret key" body="Not required for new deposits. Older Flutterwave rows stay searchable." />
      <Row tone="unused" title="Webhook configuration" body="Historical Flutterwave webhook setting. Payscribe uses its own webhook." />
      <Row tone="unused" on={status.flutterwaveWebhook === "received"} title="Last webhook delivery" body={status.flutterwaveWebhook === "received" ? `A historical Flutterwave webhook was accepted${status.flutterwaveWebhookAt ? ` at ${status.flutterwaveWebhookAt}` : ""}. It does not fund new deposits.` : "No historical Flutterwave webhook is required for Payscribe."} />
      <Row tone="unused" title="Paystack history" body="Older Paystack deposits stay in the reconciliation list. New top-ups do not use Paystack, so its secret is not required." />
      <Row on={status.resend} title="Email" body={status.resend ? "Account and wallet messages are emailed." : "Email is off. Customers still get notices inside the app."} />
      <Row on={status.google} title="Google sign-in" body={status.google ? "Customers can continue with Google." : "Google sign-in is off. Email and password still work."} />
      <Row on={!!status.appUrl} title="Public address" body={status.appUrl ? status.appUrl : "The public address is not set on the host."} />
      <Row on={status.ai} title="Support chat" body="Vera answers from your FAQs. Signed-in complaints are saved as tickets." />
    </div>
  );
}