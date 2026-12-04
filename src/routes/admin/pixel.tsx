import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { pixelDesk, pixelRetryFailed } from "@/lib/shop-fns";
import { tiktokRuntime, type TikTokRuntime } from "@/lib/tiktok-client";
import { when } from "@/lib/money";

export const Route = createFileRoute("/admin/pixel")({ component: PixelDesk });

type Desk = Awaited<ReturnType<typeof pixelDesk>>;

function authLabel(state: string) {
  if (state === "verified") return "Verified";
  if (state === "failed") return "Failed";
  if (state === "unreachable") return "Unreachable";
  return "Not configured";
}

function PixelDesk() {
  const [desk, setDesk] = useState<Desk | null>(null);
  const [browser, setBrowser] = useState<TikTokRuntime | null>(null);
  const [busy, setBusy] = useState(false);
  function load() {
    return pixelDesk().then(setDesk).catch(() => toast.error("Could not load TikTok pixel diagnostics."));
  }
  useEffect(() => {
    setBrowser(tiktokRuntime());
    void load();
  }, []);
  async function retry() {
    setBusy(true);
    try {
      const res = await pixelRetryFailed();
      if (res.error) toast.error(res.error);
      else toast.success(`TikTok accepted ${res.accepted} of ${res.checked} retried events.`);
      await load();
    } catch {
      toast.error("Could not retry failed events.");
    } finally {
      setBusy(false);
    }
  }
  const script = !browser ? "Not checked" : browser.scriptError ? browser.scriptError : browser.scriptLoaded ? "events.js loaded" : browser.stubInstalled ? "Stub queued. events.js has not confirmed yet." : "Not loaded in this browser";
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-extrabold">TikTok Pixel</h1>
        <p className="mt-1 text-sm text-muted">These rows are this app's dispatch log. They are not a TikTok Events Manager receipt.</p>
      </div>
      {desk?.error ? <p className="text-sm text-danger">{desk.error}</p> : null}
      <section className="rounded-2xl border border-line bg-card p-4">
        <h2 className="text-lg font-extrabold">Configuration</h2>
        <dl className="mt-3 space-y-1 text-sm">
          <p><span className="text-muted">Pixel: </span>{desk ? (desk.configured ? "Configured" : "Not configured") : "Loading…"}</p>
          <p><span className="text-muted">Name: </span>{desk?.pixelName || "VERILOGS"}</p>
          <p><span className="text-muted">Pixel ID: </span>{desk?.pixelId || "None"}</p>
          <p><span className="text-muted">Token configured: </span>{desk ? (desk.tokenConfigured ? "Yes. Read from TIKTOK_ACCESS_TOKEN." : "No") : "…"}</p>
          {desk?.tokenNote ? <p>{desk.tokenNote}</p> : null}
          <p><span className="text-muted">Authentication: </span>{desk ? `${authLabel(desk.authState)}${desk.authCode ? ` · ${desk.authCode}` : ""}` : "…"}</p>
          {desk?.authDetail ? <p>{desk.authDetail}</p> : null}
          <p><span className="text-muted">Test event code: </span>{desk ? (desk.eventsApiTest ? "Set" : "Not set") : "…"}</p>
          <p><span className="text-muted">Base script in this browser: </span>{script}</p>
          <p><span className="text-muted">Last page in this browser: </span>{browser?.lastPage ? `${browser.lastPage} · ${browser.lastPageAt ? when(browser.lastPageAt) : ""}` : "None yet"}</p>
          <p><span className="text-muted">Last dispatch in this browser: </span>{browser?.lastDispatch ? `${browser.lastDispatch.name} · ${browser.lastDispatch.eventId} · ${when(browser.lastDispatch.at)}` : "None yet"}</p>
          {browser?.lastError ? <p className="text-danger">This browser: {browser.lastError}</p> : null}
        </dl>
      </section>
      <section className="rounded-2xl border border-line bg-card p-4">
        <h2 className="text-lg font-extrabold">Events</h2>
        <p className="mt-2 text-sm">{(desk?.events || []).join(", ") || "…"}</p>
        <div className="mt-3 space-y-2">
          {(desk?.omitted || []).map((item) => (
            <p key={item.event} className="rounded-xl bg-paper px-3 py-2 text-sm"><span className="font-extrabold">{item.event}</span> is not sent. {item.reason}</p>
          ))}
        </div>
      </section>
      <section className="rounded-2xl border border-line bg-card p-4">
        <h2 className="text-lg font-extrabold">Server log</h2>
        <p className="mt-2 text-sm text-muted">Browser events sent {desk?.sent ?? "…"} · Duplicate events blocked {desk?.duplicates ?? "…"} · Browser errors {desk?.errors ?? "…"} · Events API delivery errors {desk?.apiErrors ?? "…"} · Pending retry count {desk?.pendingRetries ?? "…"}</p>
        <p className="mt-2 text-sm text-muted">A retry uses the original event id. It is marked accepted only when TikTok returns HTTP 200 and code 0. Refunded, cancelled, and already accepted events are not sent again.</p>
        <button type="button" className="btn-accent mt-3 rounded-2xl px-4 py-2 text-sm font-extrabold text-white disabled:opacity-60" disabled={busy} onClick={() => void retry()}>
          {busy ? "Checking TikTok…" : "Retry eligible failed events"}
        </button>
        <p className="mt-1 text-sm">
          <span className="text-muted">Last browser dispatch: </span>
          {desk?.lastSent ? `${desk.lastSent.eventName} · ${desk.lastSent.contentId || "no content"} · ₦${desk.lastSent.value} · ${desk.lastSent.eventId} · ${when(desk.lastSent.at)}` : "None stored"}
        </p>
        <p className="mt-1 text-sm">
          <span className="text-muted">Last successful server event: </span>
          {desk?.lastServer ? `${desk.lastServer.eventName} · ${desk.lastServer.contentId || "no content"} · ₦${desk.lastServer.value} · code ${desk.lastServer.apiCode || "0"} · ${desk.lastServer.eventId} · ${when(desk.lastServer.at)}` : "None accepted by TikTok"}
        </p>
        <p className="mt-1 text-sm">
          <span className="text-muted">Last failed server event: </span>
          {desk?.lastFailed ? `${desk.lastFailed.eventName} · code ${desk.lastFailed.apiCode || "error"} · ${desk.lastFailed.detail || "failed"} · ${desk.lastFailed.eventId} · ${when(desk.lastFailed.at)}` : "None"}
        </p>
        <div className="mt-3 space-y-2">
          {(desk?.rows || []).map((row) => (
            <p key={row.eventId} className="rounded-xl bg-paper px-3 py-2 text-sm">
              <span className="font-extrabold">{row.eventName}</span> · {row.status}
              {row.contentId ? ` · ${row.contentId}` : ""}
              {row.value ? ` · ₦${row.value}` : ""}
              {row.path ? ` · ${row.path}` : ""}
              {row.detail ? ` · ${row.detail}` : ""}
              {row.apiStatus ? ` · API ${row.apiStatus}${row.apiCode ? ` ${row.apiCode}` : ""}${row.apiDetail ? ` · ${row.apiDetail}` : ""}` : ""}
              <span className="mt-1 block text-xs text-muted">{row.eventId} · {when(row.at)}</span>
            </p>
          ))}
          {desk && !desk.rows.length ? <p className="text-sm text-muted">No pixel events stored yet.</p> : null}
        </div>
      </section>
    </div>
  );
}
