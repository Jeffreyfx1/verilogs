/** Log a client disconnect without a body, query string, or payment secret. */

function requestClass(path: string) {
  if (path === "/api/paystack/webhook") return "paystack-webhook";
  if (path === "/api/flutterwave/webhook") return "flutterwave-webhook";
  if (path.startsWith("/api/paystack") || path.includes("wallet")) return "wallet-or-payment";
  return "browser";
}

export default async function abortedRequestLog(
  event: { url?: URL; req?: { method?: string; signal?: AbortSignal } },
  next: () => unknown | Promise<unknown>,
) {
  const path = String(event.url?.pathname || "").slice(0, 120);
  const method = String(event.req?.method || "GET").toUpperCase().slice(0, 8);
  const signal = event.req?.signal;
  const onAbort = () => {
    console.error(`Incoming request aborted: ${method} ${path} class=${requestClass(path)} code=ECONNRESET. No wallet balance was changed by this log.`);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await next();
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}
