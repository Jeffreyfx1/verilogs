import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/flutterwave/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { creditFlutterwaveWebhook } = await import("@/lib/shop-core.server");
        const raw = await request.text();
        const status = await creditFlutterwaveWebhook(raw, request.headers.get("verif-hash"));
        return new Response(status === 200 ? "ok" : "rejected", { status });
      },
    },
  },
});
