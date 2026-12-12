import { createFileRoute } from "@tanstack/react-router";
import { clientDiagnostic } from "@/lib/stale-module";

export const Route = createFileRoute("/api/client-log")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const quiet = new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
        const site = request.headers.get("sec-fetch-site");
        if (site && site !== "same-origin" && site !== "none") return quiet;
        const type = request.headers.get("content-type") || "";
        if (!type.includes("application/json")) return quiet;
        const text = await request.text();
        if (text.length > 2000) {
          console.info("client event=client path=/ detail=oversized");
          return quiet;
        }
        let raw: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(text) as unknown;
          if (parsed && typeof parsed === "object") raw = parsed as Record<string, unknown>;
        } catch {
          raw = {};
        }
        const report = clientDiagnostic({
          kind: typeof raw.kind === "string" ? raw.kind : "client",
          path: typeof raw.path === "string" ? raw.path : "/",
          detail: typeof raw.detail === "string" ? raw.detail : "",
        });
        console.info(`client event=${report.kind} path=${report.path} detail=${report.detail}`);
        return quiet;
      },
    },
  },
});
