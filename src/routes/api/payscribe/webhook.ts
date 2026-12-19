import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/payscribe/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { creditPayscribeWebhook } = await import("@/lib/shop-core.server");
        const raw = await request.text();
        const signature = request.headers.get("x-payscribe-signature");
        const timestamp = request.headers.get("x-payscribe-timestamp") || "";
        const status = await creditPayscribeWebhook(raw, signature, timestamp);
        return new Response(status === 200 ? "ok" : "rejected", { status });
      },
    },
  },
});
