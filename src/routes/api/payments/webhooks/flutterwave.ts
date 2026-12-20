import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/payments/webhooks/flutterwave")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { creditFlutterwaveWebhook } = await import("@/lib/shop-core.server");
        const raw = await request.text();
        const presented: { name: string; value: string }[] = [];
        const seen: string[] = [];
        request.headers.forEach((value, name) => {
          const lower = name.toLowerCase();
          if (lower === "verif-hash" || lower === "verif_hash" || lower === "flutterwave-signature") presented.push({ name: lower, value });
          if (lower.includes("verif") || lower.includes("flutterwave") || lower.endsWith("-signature") || lower.endsWith("-hash")) seen.push(lower);
        });
        const status = await creditFlutterwaveWebhook(raw, presented, seen);
        return new Response(status === 200 ? "ok" : "rejected", { status });
      },
    },
  },
});
