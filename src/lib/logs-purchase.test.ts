import assert from "node:assert/strict";
import test from "node:test";
import type { Product, Provider } from "./catalog.ts";
import { placeOnProvider } from "./fulfill.server.ts";

const product = {
  id: "prd",
  providerId: "prov_logs",
  externalId: "8841",
  category: "logs",
  name: "TikTok account",
  service: "TikTok",
  country: "",
  network: "TikTok",
  price: 1980,
  cost: 1.2,
  stock: 222,
  operator: "",
  rate: 0,
  rates: "",
  enabled: true,
  validity: "",
  variable: false,
  description: "",
} satisfies Product;

const provider = {
  id: "prov_logs",
  name: "AccsZone",
  baseUrl: "https://accszone.com",
  hasKey: true,
  servesNumbers: false,
  enabled: true,
  currency: "USD",
  usdRate: 1600,
  markup: 1,
  operatorMarkups: {},
  operatorPrices: {},
  createdAt: "2026-01-01T00:00:00.000Z",
  lastSync: null,
} satisfies Provider;

test("a logs purchase is not sent when no key is saved", async () => {
  let called = false;
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    called = true;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    const placed = await placeOnProvider({ product, provider, apiKey: "", phone: "", amount: 1 });
    assert.equal(placed.ok, false);
    if (!placed.ok) assert.match(placed.error, /no key saved/);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = original;
  }
});

test("logs and vpn on AccsZone use the saved key and one purchase call", async () => {
  const calls: { url: string; key: string; body: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      key: String(new Headers(init?.headers).get("X-API-Key") || ""),
      body: String(init?.body || ""),
    });
    return new Response(JSON.stringify({ data: { accounts: ["user:pass"], order_id: "az-1" } }), { status: 200 });
  }) as typeof fetch;
  try {
    const logs = await placeOnProvider({ product, provider, apiKey: "secret-key", phone: "", amount: 1, clientReference: "once" });
    const vpn = await placeOnProvider({ product: { ...product, category: "vpn" }, provider, apiKey: "secret-key", phone: "", amount: 1, clientReference: "once" });
    assert.equal(logs.ok, true);
    assert.equal(vpn.ok, true);
    if (logs.ok) assert.equal(logs.delivery, "user:pass");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "https://accszone.com/api/v1/purchase");
    assert.equal(calls[0].key, "secret-key");
    assert.match(calls[0].body, /"ad_id":8841/);
    assert.match(calls[1].body, /"quantity":1/);
  } finally {
    globalThis.fetch = original;
  }
});

test("RakibSocials buy uses its own endpoint and does not charge on failure", async () => {
  const calls: { url: string; method: string; auth: string; body: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: String(init?.method || "GET"), auth: String(new Headers(init?.headers).get("Authorization") || ""), body: String(init?.body || "") });
    if (url.endsWith("/balance")) return new Response(JSON.stringify({ balance: "5000", currency: "NGN" }), { status: 200 });
    return new Response(JSON.stringify({ error: "insufficient stock" }), { status: 409 });
  }) as typeof fetch;
  try {
    const placed = await placeOnProvider({
      product,
      provider: { ...provider, id: "prov_rakib", name: "RakibSocials", baseUrl: "https://rakibsocials.com/api/v1", currency: "NGN" },
      apiKey: "rakib-secret",
      phone: "",
      amount: 1,
      clientReference: "once-rakib",
    });
    assert.equal(placed.ok, false);
    if (!placed.ok) {
      assert.match(placed.error, /wallet was not charged/i);
      assert.equal(placed.error.includes("rakib-secret"), false);
      assert.equal(placed.error.includes("rakibsocials"), false);
      assert.equal(placed.error.includes("insufficient stock"), false);
    }
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "https://rakibsocials.com/api/v1/balance");
    assert.equal(calls[1].url, "https://rakibsocials.com/api/v1/buy");
    assert.equal(calls[1].method, "POST");
    assert.equal(calls[1].auth, "Bearer rakib-secret");
    assert.match(calls[1].body, /"product_id":8841/);
    assert.match(calls[1].body, /"client_reference":"once-rakib"/);
    assert.equal(calls.some((call) => call.url.includes("accszone.com")), false);
  } finally {
    globalThis.fetch = original;
  }
});

test("a low RakibSocials balance does not send a second order", async () => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ balance: 10, currency: "NGN" }), { status: 200 });
  }) as typeof fetch;
  try {
    const placed = await placeOnProvider({
      product: { ...product, cost: 1400 },
      provider: { ...provider, name: "RakibSocials", baseUrl: "https://rakibsocials.com/api/v1", currency: "NGN" },
      apiKey: "rakib-secret",
      phone: "",
      amount: 1,
      clientReference: "once-rakib",
    });
    assert.equal(placed.ok, false);
    assert.deepEqual(calls, ["https://rakibsocials.com/api/v1/balance"]);
  } finally {
    globalThis.fetch = original;
  }
});

test("a RakibSocials timeout is uncertain and does not look like success", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/balance")) return new Response(JSON.stringify({ balance: 9000, currency: "NGN" }), { status: 200 });
    throw new DOMException("The operation was aborted", "TimeoutError");
  }) as typeof fetch;
  try {
    const placed = await placeOnProvider({
      product,
      provider: { ...provider, name: "RakibSocials", baseUrl: "https://rakibsocials.com/api/v1", currency: "NGN" },
      apiKey: "rakib-secret",
      phone: "",
      amount: 1,
      clientReference: "once-rakib",
    });
    assert.equal(placed.ok, false);
    if (!placed.ok) {
      assert.equal(placed.uncertain, true);
      assert.match(placed.error, /reconciliation/i);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("an AccsZone timeout is uncertain and a response without delivery is not success", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new DOMException("The operation was aborted", "TimeoutError");
  }) as typeof fetch;
  try {
    const timedOut = await placeOnProvider({ product, provider, apiKey: "secret-key", phone: "", amount: 1, clientReference: "once" });
    assert.equal(timedOut.ok, false);
    if (!timedOut.ok) {
      assert.equal(timedOut.uncertain, true);
      assert.match(timedOut.error, /reconciliation/i);
      assert.equal(timedOut.error.includes("accszone"), false);
      assert.equal(timedOut.error.includes("secret-key"), false);
    }
  } finally {
    globalThis.fetch = original;
  }

  globalThis.fetch = (async () => new Response(JSON.stringify({ data: { accounts: [], order_id: "az-empty" } }), { status: 200 })) as typeof fetch;
  try {
    const empty = await placeOnProvider({ product, provider, apiKey: "secret-key", phone: "", amount: 1, clientReference: "once" });
    assert.equal(empty.ok, false);
    if (!empty.ok) {
      assert.equal(empty.uncertain, true);
      assert.equal(empty.error.includes("az-empty"), false);
    }
  } finally {
    globalThis.fetch = original;
  }
});
