import assert from "node:assert/strict";
import test from "node:test";
import type { Product, Provider } from "./catalog.ts";
import { pinsPurchaseKey } from "./rakib.ts";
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

test("RakibSocials purchases use one POST /buy and read the returned keys", async () => {
  const calls: { url: string; method: string; auth: string; type: string; body: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = String(init?.method || "GET");
    const headers = new Headers(init?.headers);
    calls.push({ url, method, auth: String(headers.get("Authorization") || ""), type: String(headers.get("Content-Type") || ""), body: String(init?.body || "") });
    if (method === "POST" && url.endsWith("/buy")) {
      return new Response(JSON.stringify({
        order_id: 77213,
        product: "Proton VPN 30 Days",
        quantity: 2,
        charge: "7000.00",
        keys: ["proton-license", "Email : ada@mail.com"],
      }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  try {
    const placed = await placeOnProvider({
      product: { ...product, category: "vpn", name: "Proton VPN 30 Days", externalId: "128" },
      provider: { ...provider, id: "prov_rakib", name: "RakibSocials", baseUrl: "https://rakibsocials.com/api/v1", currency: "NGN" },
      apiKey: "rakib-secret",
      phone: "",
      amount: 2,
      clientReference: "once-rakib",
    });
    assert.equal(placed.ok, true);
    if (placed.ok) {
      assert.equal(placed.delivery, "Activation details : proton-license\nEmail : ada@mail.com");
      assert.equal(placed.providerRef, "77213");
      assert.equal(placed.cost, 7000);
      assert.equal(String(placed.delivery).includes("7000"), false);
      assert.equal(String(placed.delivery).includes("rakib"), false);
    }
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://rakibsocials.com/api/v1/buy");
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].auth, "Bearer rakib-secret");
    assert.equal(calls[0].type, "application/json");
    assert.equal(calls[0].body, JSON.stringify({ product: 128, quantity: 2 }));
    assert.equal(calls[0].body.includes("client_reference"), false);
    assert.equal(calls[0].body.includes("product_id"), false);
    assert.equal(calls[0].body.includes("rakib-secret"), false);
    assert.equal(calls.some((call) => call.method === "GET" || call.url.includes("/orders") || call.url.includes("/balance") || call.url.includes("accszone.com")), false);
  } finally {
    globalThis.fetch = original;
  }
});

test("a RakibSocials refusal does not charge and is not fetched again", async () => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(`${init?.method || "GET"} ${String(input)}`);
    return new Response(JSON.stringify({ message: "The product is out of stock." }), { status: 422 });
  }) as typeof fetch;
  try {
    const placed = await placeOnProvider({
      product,
      provider: { ...provider, name: "RakibSocials", baseUrl: "https://rakibsocials.com/api/v1", currency: "NGN" },
      apiKey: "rakib-secret",
      phone: "",
      amount: 2,
      clientReference: "once-rakib",
    });
    assert.equal(placed.ok, false);
    if (!placed.ok) {
      assert.equal(placed.uncertain, false);
      assert.equal(placed.httpStatus, 422);
      assert.match(placed.error, /wallet was not charged/i);
      assert.equal(placed.error.includes("out of stock"), false);
      assert.equal(placed.error.includes("rakib-secret"), false);
      assert.match(placed.trace || "", /POST \/buy product 8841 qty 2 status 422 rejected/);
      assert.equal((placed.trace || "").includes("rakib-secret"), false);
    }
    assert.deepEqual(calls, ["POST https://rakibsocials.com/api/v1/buy"]);
  } finally {
    globalThis.fetch = original;
  }
});

test("a RakibSocials buy with an order id but no keys is held and not ordered again", async () => {
  let posts = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const method = String(init?.method || "GET");
    if (method === "POST") {
      posts += 1;
      return new Response(JSON.stringify({ order_id: 90, product: "Proton VPN", quantity: 1, charge: "1500.00", keys: [] }), { status: 200 });
    }
    return new Response("{}", { status: 500 });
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
    assert.equal(posts, 1);
    assert.equal(placed.ok, false);
    if (!placed.ok) {
      assert.equal(placed.uncertain, true);
      assert.equal(placed.hold, "rakib");
      assert.equal(placed.providerRef, "90");
      assert.equal(pinsPurchaseKey(placed.error), false);
      assert.match(placed.error, /not charged/i);
      assert.match(placed.error, /new purchase/i);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("a RakibSocials timeout or rejected credential is not a second purchase", async () => {
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls += 1;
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
    assert.equal(calls, 1);
    assert.equal(placed.ok, false);
    if (!placed.ok) {
      assert.equal(placed.uncertain, true);
      assert.equal(placed.providerRef || "", "");
      assert.equal(pinsPurchaseKey(placed.error), false);
      assert.match(placed.error, /not charged/i);
      assert.equal(placed.error.includes("rakib-secret"), false);
    }
  } finally {
    globalThis.fetch = original;
  }
  calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ message: "bad key" }), { status: 401 });
  }) as typeof fetch;
  try {
    const denied = await placeOnProvider({
      product,
      provider: { ...provider, name: "RakibSocials", baseUrl: "https://rakibsocials.com/api/v1", currency: "NGN" },
      apiKey: "rakib-secret",
      phone: "",
      amount: 1,
    });
    assert.equal(calls, 1);
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.uncertain, false);
      assert.match(denied.error, /not charged/i);
      assert.equal(denied.error.includes("rakib-secret"), false);
    }
    const skipped = await placeOnProvider({
      product: { ...product, externalId: "proton" },
      provider: { ...provider, name: "RakibSocials", baseUrl: "https://rakibsocials.com/api/v1", currency: "NGN" },
      apiKey: "rakib-secret",
      phone: "",
      amount: 1,
    });
    assert.equal(calls, 1);
    assert.equal(skipped.ok, false);
  } finally {
    globalThis.fetch = original;
  }
});

test("a RakibSocials HTTP 200 error is a refusal and is not bought again", async () => {
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: "insufficient balance", detail: "Low balance" }), { status: 200 });
  }) as typeof fetch;
  try {
    const placed = await placeOnProvider({
      product,
      provider: { ...provider, name: "RakibSocials", baseUrl: "https://rakibsocials.com/api/v1", currency: "NGN" },
      apiKey: "rakib-secret",
      phone: "",
      amount: 1,
    });
    assert.equal(calls, 1);
    assert.equal(placed.ok, false);
    if (!placed.ok) {
      assert.equal(placed.uncertain, false);
      assert.equal(placed.heldDelivery || "", "");
      assert.match(placed.error, /wallet was not charged/i);
      assert.equal(placed.error.includes("balance"), false);
      assert.equal(placed.error.includes("rakib-secret"), false);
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

test("a rejected Rakib purchase does not stop the next purchase", async () => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(String(init?.body || ""));
    if (calls.length === 1) return new Response(JSON.stringify({ error: "out of stock", detail: "none left" }), { status: 422 });
    return new Response(JSON.stringify({
      order_id: 77214,
      product: "PIA VPN 7 DAYS",
      quantity: 1,
      charge: "1500.00",
      keys: ["Email : ada@mail.com", "Password : secret"],
    }), { status: 201 });
  }) as typeof fetch;
  try {
    const refused = await placeOnProvider({
      product: { ...product, category: "vpn", externalId: "128", name: "PIA VPN 7 DAYS" },
      provider: { ...provider, name: "RakibSocials", baseUrl: "https://rakibsocials.com/api/v1", currency: "NGN" },
      apiKey: "rakib-secret",
      phone: "",
      amount: 1,
    });
    assert.equal(refused.ok, false);
    if (!refused.ok) {
      assert.equal(refused.uncertain, false);
      assert.equal(pinsPurchaseKey(refused.error), false);
    }
    const bought = await placeOnProvider({
      product: { ...product, category: "vpn", externalId: "128", name: "PIA VPN 7 DAYS" },
      provider: { ...provider, name: "RakibSocials", baseUrl: "https://rakibsocials.com/api/v1", currency: "NGN" },
      apiKey: "rakib-secret",
      phone: "",
      amount: 1,
    });
    assert.equal(bought.ok, true);
    if (bought.ok) {
      assert.equal(bought.providerRef, "77214");
      assert.match(String(bought.delivery), /Email : ada@mail.com/);
    }
    assert.equal(calls.length, 2);
    assert.equal(calls[0], JSON.stringify({ product: 128, quantity: 1 }));
    assert.equal(calls[1], calls[0]);
  } finally {
    globalThis.fetch = original;
  }
});

