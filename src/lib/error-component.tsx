import { useEffect } from "react";
import type { ErrorComponentProps } from "@tanstack/react-router";
import { Glyph, glyph } from "@/components/icons";
import { clientDiagnostic, isStaleModuleError, staleModuleCopy } from "@/lib/stale-module";

const FALLBACK_MESSAGE = "An unexpected error occurred. Try reloading the page.";

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return FALLBACK_MESSAGE;
}

async function dropStaleShell() {
  if ("serviceWorker" in navigator) {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((reg) => reg.unregister().catch(() => undefined)));
  }
  if ("caches" in window) {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("verilogs-shell")).map((key) => caches.delete(key)));
  }
}

export function AppErrorComponent({ error }: ErrorComponentProps) {
  const message = errorMessage(error);
  const stale = isStaleModuleError(message);
  useEffect(() => {
    const path = window.location.pathname;
    const report = clientDiagnostic({ kind: stale ? "stale-module" : "route-error", path, detail: message });
    void fetch("/api/client-log", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(report),
      keepalive: true,
    }).catch(() => undefined);
    if (!stale) return;
    const key = "verilogs-module-reload";
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
    } catch {
      return;
    }
    void dropStaleShell().finally(() => window.location.reload());
  }, [message, stale]);
  return (
    <main
      className={
        "flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center " +
        "bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-50"
      }
    >
      <span className="text-red-500" aria-hidden="true">
        <Glyph icon={glyph.alert} className="size-10" />
      </span>
      <h1 className="text-lg font-semibold">Something went wrong</h1>
      <p className="max-w-md text-sm break-words text-zinc-500 dark:text-zinc-400">{staleModuleCopy(message)}</p>
    </main>
  );
}
