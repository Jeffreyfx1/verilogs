import { createServerFn } from "@tanstack/react-start";
import type { Data, SyncReport } from "@/lib/catalog";

export type ImportStep = {
  error: string | null;
  jobId: string;
  total: number;
  saved: number;
  batch: number;
  batches: number;
  batchSize: number;
  done: boolean;
  report: SyncReport | null;
  state: Data | null;
  fetchNote?: string;
};

type ShopPayload = { error: string | null; state: Data; report: SyncReport | null; orderId?: string };

type SetupDraft = {
  method?: string;
  auth?: string;
  headerName?: string;
  contentType?: string;
  query?: string;
  headers?: string;
  body?: string;
  fieldMap?: string;
};

function setupDraft(input: SetupDraft | null | undefined): SetupDraft {
  const cut = (value: unknown, max: number) => String(value || "").slice(0, max);
  return {
    method: cut(input?.method, 10),
    auth: cut(input?.auth, 20),
    headerName: cut(input?.headerName, 40),
    contentType: cut(input?.contentType, 10),
    query: cut(input?.query, 2000),
    headers: cut(input?.headers, 2000),
    body: cut(input?.body, 2000),
    fieldMap: cut(input?.fieldMap, 2000),
  };
}

async function core() {
  return import("./shop-core.server");
}

function logShopFailure(endpoint: string, err: unknown) {
  const name = err instanceof Error ? err.name : "Error";
  const message = (err instanceof Error ? err.message : "failed").replace(/[\r\n]/g, " ").slice(0, 180);
  console.error(`shop endpoint=${endpoint} status=500 name=${name} message=${message}`);
}

export const pullShop = createServerFn({ method: "GET" }).handler(async (): Promise<ShopPayload> => {
  try {
    const { currentShop } = await core();
    return currentShop();
  } catch (err) {
    logShopFailure("GET /_serverFn/pullShop", err);
    throw err;
  }
});

export const shopAct = createServerFn({ method: "POST" })
  .validator((input: { op: string; payload?: Record<string, unknown> }) => {
    if (!input || typeof input.op !== "string" || input.op.length > 40) throw new Error("Bad request");
    return { op: input.op, payload: input.payload && typeof input.payload === "object" ? input.payload : {} };
  })
  .handler(async ({ data }): Promise<ShopPayload> => {
    try {
      const { applyAct } = await core();
      return applyAct(data.op, data.payload);
    } catch (err) {
      logShopFailure(`POST /_serverFn/shopAct op=${data.op}`, err);
      throw err;
    }
  });

export const hostStatus = createServerFn({ method: "GET" }).handler(async () => {
  const { publicIntegrationStatus } = await core();
  return publicIntegrationStatus();
});

export const adminHostStatus = createServerFn({ method: "GET" }).handler(async () => {
  const { adminIntegrationStatus } = await core();
  return adminIntegrationStatus();
});

async function asCustomerCheckout(result: {
  error?: string;
  url?: string;
  account?: string;
  bank?: string;
  transferAmount?: number;
  charge?: number;
  phase?: string;
}) {
  const { toCustomerCheckout } = await import("@/lib/payment-gateway");
  return toCustomerCheckout(result);
}

async function asCustomerConfirmation(result: {
  error?: string | null;
  message?: string | null;
  phase?: string;
  credited?: boolean;
  amount?: number;
  balance?: number;
  bought?: boolean;
  orderId?: string;
  state?: unknown;
}) {
  const { toCustomerConfirmation } = await import("@/lib/payment-gateway");
  return toCustomerConfirmation(result);
}

export const beginDeposit = createServerFn({ method: "POST" })
  .validator((input: { amount: number; productId?: string }) => ({ amount: Number(input?.amount), productId: String(input?.productId || "") }))
  .handler(async ({ data }) => {
    const { startDeposit } = await core();
    return asCustomerCheckout(await startDeposit(data.amount, data.productId));
  });

export const openCustomerCheckout = createServerFn({ method: "GET" }).handler(async () => {
  const { openCustomerCheckout: open } = await core();
  return open();
});

export const confirmCustomerCheckout = createServerFn({ method: "POST" }).handler(async () => {
  const { confirmCustomerCheckout: confirm } = await core();
  return confirm();
});

export const cancelCustomerCheckout = createServerFn({ method: "POST" }).handler(async () => {
  const { cancelCustomerCheckout: cancel } = await core();
  return cancel();
});

export const myDeposits = createServerFn({ method: "GET" }).handler(async () => {
  const { listMyDeposits } = await core();
  return { deposits: await listMyDeposits() };
});

export const gatewayDesk = createServerFn({ method: "GET" }).handler(async () => {
  const { adminContext } = await core();
  const admin = await adminContext();
  if (!admin) return { error: "Only an admin can view payment gateways.", active: "payscribe" as const, cards: [] as Awaited<ReturnType<typeof import("@/lib/payment-gateway.server").gatewayCards>>["cards"] };
  const { gatewayCards } = await import("@/lib/payment-gateway.server");
  return { error: "", ...(await gatewayCards()) };
});

export const setGateway = createServerFn({ method: "POST" })
  .validator((input: { provider?: string }) => ({ provider: String(input?.provider || "") }))
  .handler(async ({ data }) => {
    const { adminContext } = await core();
    const admin = await adminContext();
    if (!admin) return { error: "Only an admin can change the payment gateway.", provider: "" };
    const { isDepositProvider } = await import("@/lib/payment-gateway");
    if (!isDepositProvider(data.provider)) return { error: "Choose Paystack, Flutterwave, or Payscribe.", provider: "" };
    const { saveActiveDepositProvider } = await import("@/lib/payment-gateway.server");
    await saveActiveDepositProvider(data.provider, admin.userId);
    return { error: "", provider: data.provider };
  });

export const testGateway = createServerFn({ method: "POST" })
  .validator((input: { provider?: string }) => ({ provider: String(input?.provider || "") }))
  .handler(async ({ data }) => {
    const { adminContext } = await core();
    const admin = await adminContext();
    if (!admin) return { error: "Only an admin can test a payment gateway.", state: "", http: 0 };
    const { isDepositProvider } = await import("@/lib/payment-gateway");
    if (!isDepositProvider(data.provider)) return { error: "Choose Paystack, Flutterwave, or Payscribe.", state: "", http: 0 };
    const { testDepositProvider } = await import("@/lib/payment-gateway.server");
    const probe = await testDepositProvider(data.provider);
    return { error: "", state: probe.state, http: probe.http };
  });

export const beginPayscribe = createServerFn({ method: "POST" })
  .validator((input: { amount: number; productId?: string }) => ({ amount: Number(input?.amount), productId: String(input?.productId || "") }))
  .handler(async ({ data }) => {
    const { startPayscribe } = await core();
    return asCustomerCheckout(await startPayscribe(data.amount, data.productId));
  });

export const beginPayscribeTransfer = createServerFn({ method: "POST" })
  .validator((input: { amount: number; productId?: string }) => ({ amount: Number(input?.amount), productId: String(input?.productId || "") }))
  .handler(async ({ data }) => {
    const { startPayscribeTransfer } = await core();
    return asCustomerCheckout(await startPayscribeTransfer(data.amount, data.productId));
  });

export const openPayscribeTransfer = createServerFn({ method: "POST" })
  .validator((input: { reference?: string }) => ({ reference: String(input?.reference || "").slice(0, 80) }))
  .handler(async ({ data }) => {
    const { openPayscribeTransfer } = await core();
    return asCustomerCheckout(await openPayscribeTransfer(data.reference));
  });

export const cancelPayscribeTransfer = createServerFn({ method: "POST" })
  .validator((input: { reference?: string }) => ({ reference: String(input?.reference || "").slice(0, 80) }))
  .handler(async ({ data }) => {
    const { cancelPayscribeTransferForSession } = await core();
    return asCustomerCheckout(await cancelPayscribeTransferForSession(data.reference));
  });

export const confirmPayscribe = createServerFn({ method: "POST" })
  .validator((input: { reference?: string; transactionId?: string }) => ({
    reference: String(input?.reference || "").slice(0, 80),
    transactionId: String(input?.transactionId || "").replace(/[^\w-]/g, "").slice(0, 80),
  }))
  .handler(async ({ data }) => {
    if (!data.reference) return asCustomerConfirmation({ error: "Missing payment reference.", phase: "failed" });
    const { creditPayscribe } = await core();
    return asCustomerConfirmation(await creditPayscribe(data.reference, data.transactionId, "session"));
  });

export const beginFlutterwave = createServerFn({ method: "POST" })
  .validator((input: { amount: number; productId?: string }) => ({ amount: Number(input?.amount), productId: String(input?.productId || "") }))
  .handler(async ({ data }) => {
    const { startFlutterwave } = await core();
    return asCustomerCheckout(await startFlutterwave(data.amount, data.productId));
  });

export const beginFlutterwaveTransfer = createServerFn({ method: "POST" })
  .validator((input: { amount: number; productId?: string }) => ({ amount: Number(input?.amount), productId: String(input?.productId || "") }))
  .handler(async ({ data }) => {
    const { startFlutterwaveTransfer } = await core();
    return asCustomerCheckout(await startFlutterwaveTransfer(data.amount, data.productId));
  });

export const openFlutterwaveTransfer = createServerFn({ method: "POST" })
  .validator((input: { reference?: string }) => ({ reference: String(input?.reference || "").slice(0, 80) }))
  .handler(async ({ data }) => {
    const { openFlutterwaveTransfer } = await core();
    return asCustomerCheckout(await openFlutterwaveTransfer(data.reference));
  });

export const cancelFlutterwaveTransfer = createServerFn({ method: "POST" })
  .validator((input: { reference?: string }) => ({ reference: String(input?.reference || "").slice(0, 80) }))
  .handler(async ({ data }) => {
    const { cancelFlutterwaveTransferForSession } = await core();
    return asCustomerCheckout(await cancelFlutterwaveTransferForSession(data.reference));
  });

export const paymentDesk = createServerFn({ method: "POST" })
  .validator((input: { query?: string; filter?: string; provider?: string }) => {
    const filter = String(input?.filter || "all");
    const provider = String(input?.provider || "payscribe");
    return {
      query: String(input?.query || "").slice(0, 80),
      filter: ["all", "successful", "pending", "failed", "uncredited", "recovered", "webhook"].includes(filter) ? filter : "all",
      provider: provider === "paystack" || provider === "flutterwave" || provider === "payscribe" ? provider : "payscribe",
    };
  })
  .handler(async ({ data }) => {
    const { adminContext } = await core();
    const admin = await adminContext();
    const empty = { rows: [] as Record<string, unknown>[] };
    if (!admin) return { error: "Only an admin can do that.", ...empty };
    if (data.provider === "paystack") {
      const { listPaystackPayments } = await import("@/lib/paystack-deposit.server");
      return { error: null as string | null, ...(await listPaystackPayments(data.query, data.filter)) };
    }
    if (data.provider === "flutterwave") {
      const { listFlutterwavePayments } = await import("@/lib/flutterwave.server");
      const desk = await listFlutterwavePayments(data.query, data.filter);
      return { error: null as string | null, rows: desk.rows.map((row) => ({ ...row, provider: "Flutterwave" })) };
    }
    const { listPayscribePayments } = await import("@/lib/payscribe.server");
    const desk = await listPayscribePayments(data.query, data.filter);
    return { error: null as string | null, rows: desk.rows };
  });

export const confirmFlutterwave = createServerFn({ method: "POST" })
  .validator((input: { txRef?: string; transactionId?: string }) => ({
    txRef: String(input?.txRef || "").slice(0, 80),
    transactionId: String(input?.transactionId || "").replace(/\D/g, "").slice(0, 20),
  }))
  .handler(async ({ data }) => {
    if (!data.txRef) return asCustomerConfirmation({ error: "Missing payment reference.", phase: "failed" });
    const { creditFlutterwave } = await core();
    return asCustomerConfirmation(await creditFlutterwave(data.txRef, data.transactionId, "session"));
  });

export const beginPaystack = createServerFn({ method: "POST" })
  .validator((input: { amount: number; productId?: string }) => ({ amount: Number(input?.amount), productId: String(input?.productId || "") }))
  .handler(async ({ data }) => {
    const { startPaystack } = await core();
    return asCustomerCheckout(await startPaystack(data.amount, data.productId));
  });

export const purchaseResult = createServerFn({ method: "POST" })
  .validator((input: { orderId?: string; refresh?: boolean }) => ({ orderId: String(input?.orderId || "").slice(0, 80), refresh: input?.refresh !== false }))
  .handler(async ({ data }) => {
    const { openPurchase } = await core();
    return openPurchase(data.orderId, data.refresh);
  });

export const providerMapping = createServerFn({ method: "POST" })
  .validator((input: { filter?: string }) => ({ filter: String(input?.filter || "all") }))
  .handler(async ({ data }) => {
    const { adminContext } = await core();
    const admin = await adminContext();
    if (!admin) return { error: "Only an admin can do that.", counts: {}, total: 0, rows: [] };
    const { providerMappingReport } = await import("@/lib/provider-map.server");
    const report = await providerMappingReport(data.filter as "all");
    return { error: null as string | null, ...report };
  });

export const repairMappings = createServerFn({ method: "POST" }).handler(async () => {
  const { adminContext } = await core();
  const admin = await adminContext();
  if (!admin) return { error: "Only an admin can do that.", repaired: 0, review: 0, mirrored: 0 };
  const { repairProviderMappings } = await import("@/lib/provider-map.server");
  return { error: null as string | null, ...(await repairProviderMappings()) };
});

export const webhookDesk = createServerFn({ method: "GET" }).handler(async () => {
  const { adminContext } = await core();
  const admin = await adminContext();
  if (!admin) return { error: "Only an admin can do that.", rows: [], log: [] };
  const { webhookHealth, webhookLog } = await import("@/lib/fulfilment.server");
  return { error: null as string | null, rows: await webhookHealth(), log: await webhookLog() };
});

export const purchasePreview = createServerFn({ method: "POST" })
  .validator((input: { productId: string }) => ({ productId: String(input?.productId || "") }))
  .handler(async ({ data }) => {
    const { purchasePreview } = await core();
    return purchasePreview(data.productId);
  });

export const confirmPaystack = createServerFn({ method: "POST" })
  .validator((input: { reference: string }) => ({ reference: String(input?.reference || "") }))
  .handler(async ({ data }) => {
    if (!data.reference) return asCustomerConfirmation({ error: "Missing payment reference.", phase: "failed" });
    const { creditPaystack } = await core();
    const result = await creditPaystack(data.reference, "session");
    return asCustomerConfirmation({
      error: result.error,
      phase: result.credited ? "credited" : result.error ? "failed" : "pending",
      credited: result.credited === true,
      bought: result.bought,
      orderId: result.orderId,
      state: result.state,
    });
  });

export const pixelClaim = createServerFn({ method: "POST" })
  .validator((input: { kind?: string; id?: string }) => ({
    kind: input?.kind === "wallet" ? "wallet" as const : "purchase" as const,
    id: String(input?.id || "").slice(0, 80),
  }))
  .handler(async ({ data }) => {
    const { claimPixel } = await import("@/lib/tiktok-log.server");
    return claimPixel(data.kind, data.id);
  });

export const pixelFinish = createServerFn({ method: "POST" })
  .validator((input: { eventId?: string; status?: string }) => ({
    eventId: String(input?.eventId || "").slice(0, 120),
    status: input?.status === "error" ? "error" as const : "sent" as const,
  }))
  .handler(async ({ data }) => {
    const { finishPixelEvent } = await import("@/lib/tiktok-log.server");
    return finishPixelEvent(data.eventId, data.status);
  });

export const pixelNote = createServerFn({ method: "POST" })
  .validator((input: { eventName?: string; path?: string; contentId?: string; value?: number; query?: string }) => ({
    eventName: String(input?.eventName || "").slice(0, 40),
    path: String(input?.path || "").split("?")[0].slice(0, 120),
    contentId: String(input?.contentId || "").slice(0, 120),
    value: Math.round(Number(input?.value) || 0),
    query: String(input?.query || "").slice(0, 80),
  }))
  .handler(async ({ data }) => {
    const { noteSoftPixel } = await import("@/lib/tiktok-log.server");
    return noteSoftPixel(data);
  });

export const pixelDesk = createServerFn({ method: "GET" }).handler(async () => {
  const { pixelDeskData } = await import("@/lib/tiktok-log.server");
  return pixelDeskData();
});

export const pixelRetryFailed = createServerFn({ method: "POST" }).handler(async () => {
  const { adminContext } = await core();
  const admin = await adminContext();
  if (!admin) return { error: "Only an admin can do that.", state: "failed", code: "", detail: "", checked: 0, accepted: 0, failed: 0, skipped: 0, pending: 0 };
  const { retryEligibleServerEvents } = await import("@/lib/tiktok-log.server");
  return retryEligibleServerEvents();
});

export const pixelApiRetry = createServerFn({ method: "POST" })
  .validator((input: { kind?: string; id?: string }) => ({
    kind: input?.kind === "wallet" ? "wallet" as const : "purchase" as const,
    id: String(input?.id || "").slice(0, 80),
  }))
  .handler(async ({ data }) => {
    const { retryServerPixel } = await import("@/lib/tiktok-log.server");
    return retryServerPixel(data.kind, data.id);
  });

export const adminCustomerCounts = createServerFn({ method: "GET" }).handler(async () => {
  const { adminContext } = await core();
  const admin = await adminContext();
  if (!admin) return { total: 0, today: 0, month: 0 };
  const { customerCounts } = await import("@/lib/paystack-deposit.server");
  return customerCounts();
});

export const searchCustomers = createServerFn({ method: "POST" })
  .validator((input: { query?: string; page?: number }) => ({
    query: String(input?.query || "").slice(0, 80),
    page: Math.max(1, Math.min(50, Math.round(Number(input?.page) || 1))),
  }))
  .handler(async ({ data }) => {
    const { adminContext } = await core();
    const admin = await adminContext();
    const empty = { error: "Only an admin can do that.", total: 0, page: 1, pages: 1, rows: [] as { id: string; name: string; email: string; phone: string; role: string; google: boolean; balance: number }[] };
    if (!admin) return empty;
    const { searchCustomerDirectory } = await import("@/lib/paystack-deposit.server");
    const found = await searchCustomerDirectory(data.query, data.page);
    return { error: null as string | null, ...found };
  });

const emptyDepositSummary = {
  uncredited: 0,
  pending: 0,
  awaitingCredit: 0,
  linkedManual: 0,
  failed: 0,
  webhookFailures: 0,
  duplicateEvents: 0,
  ledgerMismatches: 0,
  lastRecovery: "",
};

const emptyWallets = {
  changedBalances: false as const,
  liveCustomers: 0,
  jsonHigher: { customers: 0, amount: 0 },
  sqlHigher: { customers: 0, amount: 0 },
  ledgerMismatches: { customers: 0, amount: 0 },
  possibleUnmigrated: { customers: 0, amount: 0, unknown: 0 },
  recorded: { observations: 0, possibleMissing: 0 },
  rows: [] as Awaited<ReturnType<typeof import("@/lib/shop-wallet.server").inspectWalletStores>>["rows"],
};

export const depositDesk = createServerFn({ method: "GET" }).handler(async () => {
  const { adminContext } = await core();
  const admin = await adminContext();
  if (!admin) return { error: "Only an admin can do that.", rows: [] as Awaited<ReturnType<typeof import("@/lib/paystack-deposit.server").listDeposits>>, summary: emptyDepositSummary, wallets: emptyWallets, gaps: [] as Awaited<ReturnType<typeof import("@/lib/paystack-deposit.server").listLedgerGaps>> };
  const { listDeposits, depositExceptionSummary, listLedgerGaps } = await import("@/lib/paystack-deposit.server");
  const { inspectWalletStores } = await import("@/lib/shop-wallet.server");
  const [rows, summary, wallets, gaps] = await Promise.all([listDeposits(), depositExceptionSummary(), inspectWalletStores(), listLedgerGaps()]);
  return { error: null as string | null, rows, summary, wallets, gaps };
});

export const reconcileDeposit = createServerFn({ method: "POST" })
  .validator((input: { reference?: string; mode?: string; reason?: string; provider?: string }) => ({
    reference: String(input?.reference || "").trim().slice(0, 80),
    mode: input?.mode === "credit" || input?.mode === "manual" ? input.mode : "check" as "check" | "credit" | "manual",
    reason: String(input?.reason || "").trim().slice(0, 180),
    provider: String(input?.provider || ""),
  }))
  .handler(async ({ data }) => {
    const { adminReconcileDeposit } = await core();
    return adminReconcileDeposit(data.reference, data.mode, data.reason, data.provider);
  });

export const recheckDeposits = createServerFn({ method: "POST" }).handler(async () => {
  const { adminRecheckDeposits } = await core();
  return adminRecheckDeposits();
});

export const clearNumberCatalog = createServerFn({ method: "POST" }).handler(async () => {
  const { clearNumberCatalog } = await core();
  return clearNumberCatalog();
});

export const beginCatalogImport = createServerFn({ method: "POST" })
  .validator((input: { url?: string; payload?: unknown; apiKey?: string; providerId?: string; name?: string; baseUrl?: string; currency?: string; usdRate?: number; markup?: number; publish?: boolean; kind?: string; selective?: boolean; setup?: SetupDraft }) => ({
    url: String(input?.url || ""),
    payload: input?.payload,
    apiKey: input?.apiKey ? String(input.apiKey) : "",
    providerId: input?.providerId ? String(input.providerId) : "",
    name: input?.name ? String(input.name) : "",
    baseUrl: input?.baseUrl ? String(input.baseUrl) : "",
    currency: input?.currency === "USD" ? "USD" : "NGN",
    usdRate: Number(input?.usdRate) || 0,
    markup: Number(input?.markup) || 0,
    publish: !!input?.publish,
    kind: ["vtu", "vtu-airtime", "vtu-data", "vpn", "smm", "random", "numbers", "server2", "server3", "usa"].includes(String(input?.kind)) ? String(input?.kind) : "numbers",
    selective: !!input?.selective,
    setup: setupDraft(input?.setup),
  }))
  .handler(async ({ data }): Promise<ImportStep> => {
    const { parseSetupDraft } = await import("@/lib/catalog-request");
    const parsed = parseSetupDraft(data.setup);
    if (!parsed.ok) return { error: parsed.error, jobId: "", total: 0, saved: 0, batch: 0, batches: 0, batchSize: 0, done: false, report: null, state: null };
    const { beginCatalogImport } = await core();
    return beginCatalogImport({ ...data, setup: parsed.setup });
  });

export const browseRemoteCatalog = createServerFn({ method: "POST" })
  .validator((input: { url?: string; apiKey?: string; providerId?: string; cursor?: string; q?: string; setup?: SetupDraft }) => ({
    url: String(input?.url || "").slice(0, 2000),
    apiKey: input?.apiKey ? String(input.apiKey).slice(0, 500) : "",
    providerId: input?.providerId ? String(input.providerId).slice(0, 80) : "",
    cursor: input?.cursor ? String(input.cursor).slice(0, 2000) : "",
    q: String(input?.q || "").slice(0, 80),
    setup: setupDraft(input?.setup),
  }))
  .handler(async ({ data }) => {
    const { parseSetupDraft } = await import("@/lib/catalog-request");
    const parsed = parseSetupDraft(data.setup);
    if (!parsed.ok) return { error: parsed.error, items: [], total: null, page: null, lastPage: null, nextCursor: "" };
    const { browseRemoteCatalog } = await core();
    return browseRemoteCatalog({ ...data, setup: parsed.setup });
  });

export const openCatalogSetup = createServerFn({ method: "POST" })
  .validator((input: { providerId?: string }) => ({ providerId: String(input?.providerId || "").slice(0, 80) }))
  .handler(async ({ data }) => {
    const { openCatalogSetup } = await core();
    return openCatalogSetup(data.providerId);
  });

export const testCatalogConnection = createServerFn({ method: "POST" })
  .validator((input: { url?: string; apiKey?: string; providerId?: string; setup?: SetupDraft }) => ({
    url: String(input?.url || "").slice(0, 2000),
    apiKey: input?.apiKey ? String(input.apiKey).slice(0, 500) : "",
    providerId: input?.providerId ? String(input.providerId).slice(0, 80) : "",
    setup: setupDraft(input?.setup),
  }))
  .handler(async ({ data }) => {
    const { parseSetupDraft } = await import("@/lib/catalog-request");
    const parsed = parseSetupDraft(data.setup);
    if (!parsed.ok) return { error: parsed.error, report: null };
    const { testCatalogConnection } = await core();
    return testCatalogConnection({ ...data, setup: parsed.setup });
  });

export const stepCatalogImport = createServerFn({ method: "POST" })
  .validator((input: { jobId: string }) => ({ jobId: String(input?.jobId || "") }))
  .handler(async ({ data }): Promise<ImportStep> => {
    const { stepCatalogImport } = await core();
    return stepCatalogImport(data.jobId);
  });

export const importUrl = createServerFn({ method: "POST" })
  .validator((input: { url: string; apiKey?: string; providerId?: string; name?: string; baseUrl?: string; currency?: string; usdRate?: number; markup?: number; publish?: boolean }) => ({
    url: String(input?.url || ""),
    apiKey: input?.apiKey ? String(input.apiKey) : "",
    providerId: input?.providerId ? String(input.providerId) : "",
    name: input?.name ? String(input.name) : "",
    baseUrl: input?.baseUrl ? String(input.baseUrl) : "",
    currency: input?.currency === "USD" ? "USD" : "NGN",
    usdRate: Number(input?.usdRate) || 0,
    markup: Number(input?.markup) || 0,
    publish: !!input?.publish,
  }))
  .handler(async ({ data }) => {
    const { importFromUrl } = await core();
    return importFromUrl(data);
  });

export const browseNumbers = createServerFn({ method: "POST" })
  .validator((input: { providerId?: string; category?: string; country?: string; service?: string; q?: string; detail?: boolean; list?: string; serverId?: string; after?: string }) => ({
    providerId: String(input?.providerId || ""),
    category: input?.category === "rent" ? "rent" : input?.category === "usa" ? "usa" : input?.category === "number" ? "number" : "numbers",
    serverId: String(input?.serverId || ""),
    country: String(input?.country || ""),
    service: String(input?.service || ""),
    q: String(input?.q || "").slice(0, 60),
    detail: !!input?.detail,
    list: input?.list === "countries" || input?.list === "services" ? input.list : "",
    after: String(input?.after || "").slice(0, 200),
  }))
  .handler(async ({ data }) => {
    const { browseNumbers } = await core();
    return browseNumbers(data);
  });

export const browseExtras = createServerFn({ method: "POST" })
  .validator((input: { q?: string; kind?: string; page?: number; subcategory?: string; after?: string }) => ({
    q: String(input?.q || "").slice(0, 60),
    kind: (input?.kind === "vpn" || input?.kind === "smm" ? input.kind : "random") as "vpn" | "smm" | "random",
    page: Math.max(0, Math.min(5000, Math.floor(Number(input?.page) || 0))),
    subcategory: String(input?.subcategory || "").slice(0, 40),
    after: String(input?.after || "").slice(0, 200),
  }))
  .handler(async ({ data }) => {
    const { browseExtras } = await core();
    return browseExtras(data);
  });

export const testInstaking = createServerFn({ method: "POST" })
  .validator((input: { apiKey?: string }) => ({ apiKey: String(input?.apiKey || "") }))
  .handler(async ({ data }) => {
    const { testInstakingKey } = await core();
    return testInstakingKey(data.apiKey);
  });

export const browseCatalog = createServerFn({ method: "POST" })
  .validator((input: { q?: string; category?: string; providerId?: string; only?: string; page?: number; subcategory?: string; after?: string }) => ({
    q: String(input?.q || "").slice(0, 60),
    category: String(input?.category || ""),
    providerId: String(input?.providerId || ""),
    only: input?.only === "on" || input?.only === "off" ? input.only : "all",
    page: Number(input?.page) || 0,
    subcategory: String(input?.subcategory || "").slice(0, 40),
    after: String(input?.after || "").slice(0, 200),
  }))
  .handler(async ({ data }) => {
    const { browseCatalog } = await core();
    return browseCatalog(data);
  });

export const listShelf = createServerFn({ method: "POST" })
  .validator((input: { category?: string; q?: string; network?: string }) => ({
    category: String(input?.category || ""),
    q: String(input?.q || "").slice(0, 60),
    network: String(input?.network || "").slice(0, 40),
  }))
  .handler(async ({ data }) => {
    const { listShelf } = await core();
    return listShelf(data.category, data.q, data.network);
  });

export const catalogStats = createServerFn({ method: "GET" }).handler(async () => {
  const { adminCatalogStats } = await core();
  return adminCatalogStats();
});

export const pricingSample = createServerFn({ method: "GET" }).handler(async () => {
  const { pricingSample } = await core();
  return pricingSample();
});

export const openImportJobs = createServerFn({ method: "GET" }).handler(async () => {
  const { openImportJobs } = await core();
  return openImportJobs();
});

export const supportAsk = createServerFn({ method: "POST" })
  .validator((input: { question: string; threadId?: string }) => ({
    question: String(input?.question || "").slice(0, 500),
    threadId: String(input?.threadId || "").slice(0, 80),
  }))
  .handler(async ({ data }) => {
    const { askSupport } = await core();
    return askSupport(data.question, data.threadId);
  });

export const supportFeedback = createServerFn({ method: "POST" })
  .validator((input: { threadId?: string; helpful?: string; comment?: string }) => ({
    threadId: String(input?.threadId || "").slice(0, 80),
    helpful: input?.helpful === "yes" ? "yes" as const : "no" as const,
    comment: String(input?.comment || "").slice(0, 400),
  }))
  .handler(async ({ data }) => {
    const { sessionCustomer } = await core();
    const { recordVeraFeedback } = await import("@/lib/vera.server");
    const me = await sessionCustomer();
    return recordVeraFeedback({ threadId: data.threadId, userId: me?.id || "", helpful: data.helpful, comment: data.comment });
  });

async function adminOnly() {
  const { adminContext } = await core();
  const admin = await adminContext();
  if (!admin) throw new Error("Only an admin can do that.");
  return admin;
}

export const profitReport = createServerFn({ method: "GET" }).handler(async () => {
  const { businessProfit } = await core();
  return businessProfit();
});

export const logProviders = createServerFn({ method: "GET" }).handler(async () => {
  await adminOnly();
  const { listLogProviders } = await import("@/lib/logs-import.server");
  return listLogProviders();
});

export const rakibPurchaseReport = createServerFn({ method: "GET" }).handler(async () => {
  await adminOnly();
  const { rakibPurchaseReport: report } = await import("@/lib/logs-import.server");
  return report();
});

export const recoverRakibPurchases = createServerFn({ method: "POST" })
  .validator(() => ({}))
  .handler(async () => {
    await adminOnly();
    const { recoverRakibNow } = await core();
    return recoverRakibNow();
  });

export const saveLogProvider = createServerFn({ method: "POST" })
  .validator((input: Record<string, unknown>) => input)
  .handler(async ({ data }) => {
    await adminOnly();
    const { saveLogProvider: save } = await import("@/lib/logs-import.server");
    return save({
      id: String(data.id || ""),
      name: String(data.name || ""),
      baseUrl: String(data.baseUrl || ""),
      apiKey: String(data.apiKey || ""),
      productsPath: String(data.productsPath || "/listings"),
      method: String(data.method || "GET"),
      authMethod: String(data.authMethod || "header"),
      apiKeyHeader: String(data.apiKeyHeader || "X-API-Key"),
      extraHeaders: String(data.extraHeaders || "{}"),
      queryJson: String(data.queryJson || "{}"),
      bodyJson: String(data.bodyJson || "{}"),
      paginationJson: String(data.paginationJson || "{}"),
      fieldMap: String(data.fieldMap || "{}"),
      enabled: data.enabled !== false,
      currency: String(data.currency || "USD"),
      usdRate: Number(data.usdRate) || 0,
    });
  });

export const removeLogProvider = createServerFn({ method: "POST" })
  .validator((input: { id?: string }) => ({ id: String(input?.id || "") }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { deleteLogProvider } = await import("@/lib/logs-import.server");
    return deleteLogProvider(data.id);
  });

export const testLogProvider = createServerFn({ method: "POST" })
  .validator((input: { id?: string }) => ({ id: String(input?.id || "") }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { testLogProvider: test } = await import("@/lib/logs-import.server");
    return test(data.id);
  });

export const previewLogProvider = createServerFn({ method: "POST" })
  .validator((input: { id?: string }) => ({ id: String(input?.id || "") }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { previewLogProvider: preview } = await import("@/lib/logs-import.server");
    return preview(data.id);
  });

export const runLogImport = createServerFn({ method: "POST" })
  .validator((input: { id?: string; resume?: boolean }) => ({ id: String(input?.id || ""), resume: !!input?.resume }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { importLogProvider } = await import("@/lib/logs-import.server");
    return importLogProvider(data.id, data.resume);
  });

export const refreshLogos = createServerFn({ method: "POST" })
  .validator((input: { id?: string }) => ({ id: String(input?.id || "") }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { refreshLogLogos } = await import("@/lib/logs-import.server");
    return refreshLogLogos(data.id);
  });

export const saveProductLogo = createServerFn({ method: "POST" })
  .validator((input: { id?: string; imageUrl?: string }) => ({ id: String(input?.id || ""), imageUrl: String(input?.imageUrl || "").slice(0, 400) }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { setProductImage } = await import("@/lib/product-rows.server");
    const saved = await setProductImage(data.id, data.imageUrl);
    return saved ? { error: null as string | null } : { error: "Enter a product and an https logo URL from the provider." };
  });

export const logoManager = createServerFn({ method: "GET" }).handler(async () => {
  await adminOnly();
  const { logoDesk } = await import("@/lib/logo-discover.server");
  return logoDesk();
});

export const scanCategoryLogos = createServerFn({ method: "POST" }).handler(async () => {
  await adminOnly();
  const { scanAccsZone } = await import("@/lib/logo-discover.server");
  return scanAccsZone();
});

export const importCategoryLogos = createServerFn({ method: "POST" })
  .validator((input: { categories?: string[]; allHigh?: boolean; replace?: boolean }) => ({
    categories: Array.isArray(input?.categories) ? input.categories.map((name) => String(name || "").slice(0, 80)).slice(0, 500) : [],
    allHigh: !!input?.allHigh,
    replace: !!input?.replace,
  }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { importCategoryLogos: run } = await import("@/lib/logo-discover.server");
    return run(data);
  });

export const saveManualCategoryLogo = createServerFn({ method: "POST" })
  .validator((input: { category?: string; imageUrl?: string; replace?: boolean }) => ({
    category: String(input?.category || "").slice(0, 80),
    imageUrl: String(input?.imageUrl || "").slice(0, 500),
    replace: !!input?.replace,
  }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { saveManualLogo } = await import("@/lib/logo-discover.server");
    return saveManualLogo(data);
  });

export const refreshCategoryLogos = createServerFn({ method: "POST" }).handler(async () => {
  await adminOnly();
  const { refreshCategoryLogos: run } = await import("@/lib/logo-discover.server");
  return run();
});

export const myReferrals = createServerFn({ method: "GET" }).handler(async () => {
  const { sessionCustomer } = await core();
  const me = await sessionCustomer();
  if (!me) return { error: "Sign in first." };
  const { referralSummary } = await import("@/lib/referral.server");
  return { error: null, summary: await referralSummary(me.id, me.referralCode || "") };
});

export const moveReferral = createServerFn({ method: "POST" })
  .validator((input: { amount?: number }) => ({ amount: Number(input?.amount) || 0 }))
  .handler(async ({ data }) => {
    const { sessionCustomer } = await core();
    const me = await sessionCustomer();
    if (!me) return { error: "Sign in first.", balance: 0 };
    const { transferReferral } = await import("@/lib/referral.server");
    return transferReferral(me.id, data.amount);
  });

export const referralDesk = createServerFn({ method: "GET" }).handler(async () => {
  await adminOnly();
  const { referralAdmin } = await import("@/lib/referral.server");
  return referralAdmin();
});

export const listAirtimeOffers = createServerFn({ method: "GET" }).handler(async () => {
  const { listPublicAirtime } = await core();
  return listPublicAirtime();
});

export const listAirtimeAdmin = createServerFn({ method: "GET" }).handler(async () => {
  const { listAdminAirtime } = await core();
  return listAdminAirtime();
});

export const saveAirtimeNetwork = createServerFn({ method: "POST" })
  .validator((input: { id?: string; name?: string; imageUrl?: string; enabled?: boolean; minAmount?: number; maxAmount?: number; profitNaira?: number | null }) => ({
    id: String(input?.id || "").slice(0, 40),
    name: String(input?.name || "").slice(0, 40),
    imageUrl: String(input?.imageUrl || "").slice(0, 400),
    enabled: !!input?.enabled,
    minAmount: Math.round(Number(input?.minAmount) || 0),
    maxAmount: Math.round(Number(input?.maxAmount) || 0),
    profitNaira: input?.profitNaira == null || Number.isNaN(Number(input.profitNaira)) ? null : Math.round(Number(input.profitNaira)),
  }))
  .handler(async ({ data }) => {
    const { saveAdminAirtimeNetwork } = await core();
    return saveAdminAirtimeNetwork(data);
  });

export const saveAirtimeRoute = createServerFn({ method: "POST" })
  .validator((input: Record<string, unknown>) => {
    let extra: Record<string, string> = {};
    try {
      const parsed = JSON.parse(String(input?.extraJson || "{}")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        extra = Object.fromEntries(Object.entries(parsed).slice(0, 8).map(([key, value]) => [String(key).slice(0, 40), String(value ?? "").slice(0, 40)]));
      }
    } catch {
      extra = {};
    }
    return {
      id: String(input?.id || "").slice(0, 40),
      networkId: String(input?.networkId || "").slice(0, 40),
      providerId: String(input?.providerId || "").slice(0, 80),
      providerNetworkId: String(input?.providerNetworkId || "").slice(0, 40),
      purchasePath: String(input?.purchasePath || "").slice(0, 200),
      authHeader: String(input?.authHeader || "Authorization").slice(0, 40),
      authPrefix: String(input?.authPrefix || "").slice(0, 20),
      networkField: String(input?.networkField || "network").slice(0, 40),
      phoneField: String(input?.phoneField || "phone").slice(0, 40),
      amountField: String(input?.amountField || "amount").slice(0, 40),
      refField: String(input?.refField || "ref").slice(0, 40),
      extra,
      enabled: !!input?.enabled,
    };
  })
  .handler(async ({ data }) => {
    const { saveAdminAirtimeRoute } = await core();
    return saveAdminAirtimeRoute(data);
  });

export const deleteAirtimeRoute = createServerFn({ method: "POST" })
  .validator((input: { id?: string }) => ({ id: String(input?.id || "").slice(0, 40) }))
  .handler(async ({ data }) => {
    const { removeAdminAirtimeRoute } = await core();
    return removeAdminAirtimeRoute(data.id);
  });

export const deleteAirtimeNetwork = createServerFn({ method: "POST" })
  .validator((input: { id?: string }) => ({ id: String(input?.id || "").slice(0, 40) }))
  .handler(async ({ data }) => {
    const { removeAdminAirtimeNetwork } = await core();
    return removeAdminAirtimeNetwork(data.id);
  });

export const publicSiteImages = createServerFn({ method: "GET" }).handler(async () => {
  const { listSiteImages } = await import("@/lib/site-images.server");
  const rows = await listSiteImages();
  return rows.map((row) => ({ id: row.id, alt: row.alt, desktop: row.desktop, mobile: row.mobile }));
});

export const siteImageDesk = createServerFn({ method: "GET" }).handler(async () => {
  await adminOnly();
  const { listSiteImages } = await import("@/lib/site-images.server");
  return listSiteImages();
});

export const saveSiteImage = createServerFn({ method: "POST" })
  .validator((input: { slot?: string; variant?: string; base64?: string; alt?: string }) => {
    const base64 = String(input?.base64 || "");
    if (base64.length > 2_100_000) throw new Error("That image is over 1.5 MB.");
    return {
      slot: String(input?.slot || "").slice(0, 20),
      variant: String(input?.variant || "").slice(0, 10),
      base64,
      alt: String(input?.alt || "").slice(0, 160),
    };
  })
  .handler(async ({ data }) => {
    await adminOnly();
    const { saveSiteImage: save } = await import("@/lib/site-images.server");
    return save(data);
  });

export const deleteSiteImage = createServerFn({ method: "POST" })
  .validator((input: { slot?: string; variant?: string }) => ({
    slot: String(input?.slot || "").slice(0, 20),
    variant: String(input?.variant || "").slice(0, 10),
  }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { deleteSiteImage: remove } = await import("@/lib/site-images.server");
    return remove(data.slot, data.variant);
  });

export const restoreSiteImage = createServerFn({ method: "POST" })
  .validator((input: { slot?: string; variant?: string }) => ({
    slot: String(input?.slot || "").slice(0, 20),
    variant: String(input?.variant || "").slice(0, 10),
  }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { restoreSiteImage: restore } = await import("@/lib/site-images.server");
    return restore(data.slot, data.variant);
  });

export const rentDesk = createServerFn({ method: "GET" }).handler(async () => {
  await adminOnly();
  const { rentLinkStatus } = await core();
  const { rentDesk: desk } = await import("@/lib/rent.server");
  return { link: await rentLinkStatus(), ...(await desk()) };
});

export const importRentCountries = createServerFn({ method: "POST" }).handler(async () => {
  await adminOnly();
  const { importRentCountries: run } = await import("@/lib/rent.server");
  return run();
});

export const saveRentPricing = createServerFn({ method: "POST" })
  .validator((input: { usdNgn?: number; marginPerUsd?: number; marginEnabled?: boolean }) => ({
    usdNgn: Number(input?.usdNgn) || 0,
    marginPerUsd: Number(input?.marginPerUsd) || 0,
    marginEnabled: !!input?.marginEnabled,
  }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { saveRentPricing: save } = await import("@/lib/rent.server");
    return save(data);
  });

export const saveRentLabel = createServerFn({ method: "POST" })
  .validator((input: { service?: string; label?: string }) => ({
    service: String(input?.service || "").slice(0, 80),
    label: String(input?.label || "").slice(0, 80),
  }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { saveRentLabel: save } = await import("@/lib/rent.server");
    return save(data.service, data.label);
  });

export const searchRentCatalogue = createServerFn({ method: "POST" })
  .validator((input: { query?: string }) => ({ query: String(input?.query || "").slice(0, 40) }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { searchRentCatalogue: search } = await import("@/lib/rent.server");
    return search(data.query);
  });

export const rentVariantRows = createServerFn({ method: "POST" })
  .validator((input: { country?: string; service?: string }) => ({
    country: String(input?.country || "").slice(0, 80),
    service: String(input?.service || "").slice(0, 80),
  }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { rentVariantRows: rows, readRentPricing } = await import("@/lib/rent.server");
    const { pickRentVariant, rentCharge } = await import("@/lib/rent");
    const [variants, pricing] = await Promise.all([rows(data.country, data.service), readRentPricing()]);
    const chosen = pickRentVariant(variants);
    return {
      variants: variants.map((row) => ({ ...row, price: rentCharge(row.priceUsd, pricing) })),
      chosenId: chosen?.id || "",
    };
  });

export const importRentServices = createServerFn({ method: "POST" })
  .validator((input: { country?: string }) => ({ country: String(input?.country || "").slice(0, 80) }))
  .handler(async ({ data }) => {
    await adminOnly();
    const { importRentServices: run } = await import("@/lib/rent.server");
    return run(data.country);
  });

export const listRentCountries = createServerFn({ method: "GET" }).handler(async () => {
  const { sessionCustomer } = await core();
  const me = await sessionCustomer();
  if (!me) return { error: "Sign in first.", countries: [] as { slug: string; name: string; iso: string }[] };
  const { rentCountries } = await import("@/lib/rent.server");
  return { error: null as string | null, countries: await rentCountries() };
});

export const listRentOperators = createServerFn({ method: "POST" })
  .validator((input: { country?: string; key?: string }) => ({
    country: String(input?.country || "").slice(0, 80),
    key: String(input?.key || "").slice(0, 120),
  }))
  .handler(async ({ data }) => {
    const { quoteRentOperators } = await core();
    return quoteRentOperators(data.country, data.key);
  });

export const listRentServices = createServerFn({ method: "POST" })
  .validator((input: { country?: string }) => ({ country: String(input?.country || "").slice(0, 80) }))
  .handler(async ({ data }) => {
    const { quoteRentServices } = await core();
    return quoteRentServices(data.country);
  });

export const buyRentNumber = createServerFn({ method: "POST" })
  .validator((input: { offerId?: string; idempotencyKey?: string }) => ({
    offerId: String(input?.offerId || "").slice(0, 180),
    idempotencyKey: String(input?.idempotencyKey || "").slice(0, 80),
  }))
  .handler(async ({ data }) => {
    const { buyRentNumber: buy } = await core();
    return buy(data.offerId, data.idempotencyKey);
  });

export const cancelUsaNumber = createServerFn({ method: "POST" })
  .validator((input: { orderId?: string }) => ({ orderId: String(input?.orderId || "").slice(0, 80) }))
  .handler(async ({ data }) => {
    const { cancelUsaNumber: cancel } = await core();
    return cancel(data.orderId);
  });

export const cancelServer1Number = createServerFn({ method: "POST" })
  .validator((input: { orderId?: string }) => ({ orderId: String(input?.orderId || "").slice(0, 80) }))
  .handler(async ({ data }) => {
    const { cancelServer1Number: cancel } = await core();
    return cancel(data.orderId);
  });

export const cancelRentNumber = createServerFn({ method: "POST" })
  .validator((input: { orderId?: string }) => ({ orderId: String(input?.orderId || "").slice(0, 80) }))
  .handler(async ({ data }) => {
    const { cancelRentNumber: cancel } = await core();
    return cancel(data.orderId);
  });

export const finishRentNumber = createServerFn({ method: "POST" })
  .validator((input: { orderId?: string }) => ({ orderId: String(input?.orderId || "").slice(0, 80) }))
  .handler(async ({ data }) => {
    const { finishRentNumber: finish } = await core();
    return finish(data.orderId);
  });

export const submitComplaint = createServerFn({ method: "POST" })
  .validator((input: { subject?: string; category?: string; body?: string; orderRef?: string; screenshot?: string; clientKey?: string }) => ({
    subject: String(input?.subject || "").slice(0, 160),
    category: String(input?.category || "").slice(0, 40),
    body: String(input?.body || "").slice(0, 4500),
    orderRef: String(input?.orderRef || "").slice(0, 80),
    screenshot: String(input?.screenshot || "").slice(0, 500_000),
    clientKey: String(input?.clientKey || "").slice(0, 80),
  }))
  .handler(async ({ data }) => {
    const { submitComplaintForSession } = await import("@/lib/complaints.server");
    return submitComplaintForSession(data);
  });

export const listMyComplaints = createServerFn({ method: "GET" }).handler(async () => {
  const { listMyComplaintsForSession } = await import("@/lib/complaints.server");
  return listMyComplaintsForSession();
});

export const readComplaint = createServerFn({ method: "POST" })
  .validator((input: { id?: string }) => ({ id: String(input?.id || "").slice(0, 48) }))
  .handler(async ({ data }) => {
    const { readComplaintForSession } = await import("@/lib/complaints.server");
    return readComplaintForSession(data.id);
  });

function replyFields(input: { id?: string; body?: string; image?: string; audio?: string; durationMs?: number; clientKey?: string } | null | undefined) {
  const image = String(input?.image || "");
  const audio = String(input?.audio || "");
  return {
    id: String(input?.id || "").slice(0, 48),
    body: String(input?.body || "").slice(0, 4500),
    image: image.length > 1_800_000 ? "too-large" : image,
    audio: audio.length > 1_800_000 ? "too-large" : audio,
    durationMs: Math.max(0, Math.min(120_000, Math.round(Number(input?.durationMs) || 0))),
    clientKey: String(input?.clientKey || "").slice(0, 80),
  };
}

export const readComplaintFile = createServerFn({ method: "POST" })
  .validator((input: { id?: string }) => ({ id: String(input?.id || "").slice(0, 48) }))
  .handler(async ({ data }) => {
    const { readComplaintFileForSession } = await import("@/lib/complaints.server");
    return readComplaintFileForSession(data.id);
  });

export const replyComplaint = createServerFn({ method: "POST" })
  .validator((input: { id?: string; body?: string; image?: string; audio?: string; durationMs?: number; clientKey?: string }) => replyFields(input))
  .handler(async ({ data }) => {
    const { replyComplaintForSession } = await import("@/lib/complaints.server");
    return replyComplaintForSession(data.id, data.body, data);
  });

export const adminComplaintDesk = createServerFn({ method: "POST" })
  .validator((input: { q?: string; status?: string; category?: string; sort?: string; page?: number; unread?: boolean | string }) => ({
    q: String(input?.q || "").slice(0, 80),
    status: String(input?.status || "").slice(0, 40),
    category: String(input?.category || "").slice(0, 40),
    sort: input?.sort === "oldest" ? "oldest" : "newest",
    page: Math.max(1, Math.min(200, Math.round(Number(input?.page) || 1))),
    unread: input?.unread === true || input?.unread === "1",
  }))
  .handler(async ({ data }) => {
    const { adminComplaintDeskForSession } = await import("@/lib/complaints.server");
    return adminComplaintDeskForSession(data);
  });

export const replyAdminComplaint = createServerFn({ method: "POST" })
  .validator((input: { id?: string; body?: string; status?: string; image?: string; audio?: string; durationMs?: number; clientKey?: string }) => ({
    ...replyFields(input),
    status: input?.status === "resolved" ? "resolved" : "awaiting_customer",
  }))
  .handler(async ({ data }) => {
    const { replyAdminComplaintForSession } = await import("@/lib/complaints.server");
    return replyAdminComplaintForSession(data.id, data.body, data.status, data);
  });

export const noteAdminComplaint = createServerFn({ method: "POST" })
  .validator((input: { id?: string; body?: string }) => ({
    id: String(input?.id || "").slice(0, 48),
    body: String(input?.body || "").slice(0, 4500),
  }))
  .handler(async ({ data }) => {
    const { noteAdminComplaintForSession } = await import("@/lib/complaints.server");
    return noteAdminComplaintForSession(data.id, data.body);
  });

export const setComplaintStatus = createServerFn({ method: "POST" })
  .validator((input: { id?: string; status?: string }) => ({
    id: String(input?.id || "").slice(0, 48),
    status: String(input?.status || "").slice(0, 40),
  }))
  .handler(async ({ data }) => {
    const { setComplaintStatusForSession } = await import("@/lib/complaints.server");
    return setComplaintStatusForSession(data.id, data.status);
  });

