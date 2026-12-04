import assert from "node:assert/strict";
import test from "node:test";
import { getSql } from "@/lib/db";
import { contentParams, purchaseTrackingDecision } from "@/lib/tiktok";
import {
  TIKTOK_EVENT_TRACK_URL,
  buildEventsApiBody,
  classifyTikTokAuth,
  describeAccessToken,
  hashExternalId,
  postTikTokEvent,
  readAccessToken,
  readTikTokApiResult,
  serverEventRetryEligible,
} from "@/lib/tiktok-events.server";
import { emitServerEvent, reportSettledPaystack, retryEligibleServerEvents } from "@/lib/tiktok-log.server";

const TOKEN = "testtokenABC12345";

function purchaseProps(orderId = "ord-live", value = 3385) {
  return contentParams({ id: "wa-1", name: "WhatsApp", category: "usa", value, quantity: 1, orderId });
}

test("Events API payload matches the browser Purchase id and keeps naira", () => {
  const eventId = "purchase:ord-live";
  const externalId = hashExternalId("customer-secret-id");
  const body = buildEventsApiBody({
    pixelId: "DC7C2RJC77UEMI1PSVN0",
    event: "Purchase",
    eventId,
    eventTime: 1_700_000_000,
    props: purchaseProps(),
    pageUrl: "https://veri-logs.com/purchase-result/ord-live",
    externalId,
  }) as { event_source: string; event_source_id: string; data: Array<Record<string, unknown>> };
  assert.equal(body.event_source, "web");
  assert.equal(body.event_source_id, "DC7C2RJC77UEMI1PSVN0");
  const event = body.data[0];
  assert.equal(event.event, "Purchase");
  assert.equal(event.event_id, eventId);
  assert.equal(event.event_time, 1_700_000_000);
  const properties = event.properties as { currency: string; value: number; order_id: string; contents: Array<{ content_id: string; price: number }> };
  assert.equal(properties.currency, "NGN");
  assert.equal(properties.value, 3385);
  assert.equal(properties.order_id, "ord-live");
  assert.equal(properties.contents[0].content_id, "wa-1");
  assert.equal(properties.contents[0].price, 3385);
  const user = event.user as Record<string, string>;
  assert.equal(user.external_id, externalId);
  assert.equal(user.external_id.includes("customer-secret-id"), false);
  assert.equal("email" in user, false);
  assert.equal("phone" in user, false);
  assert.equal(JSON.stringify(body).includes(TOKEN), false);
});

test("wallet funding is a WalletDeposit, not a Purchase", () => {
  const body = buildEventsApiBody({
    pixelId: "DC7C2RJC77UEMI1PSVN0",
    event: "WalletDeposit",
    eventId: "wallet:ref-1",
    eventTime: 1_700_000_100,
    props: contentParams({ id: "wallet", name: "Wallet top up", category: "wallet", value: 5000, quantity: 1 }),
    pageUrl: "https://veri-logs.com/dashboard/wallet",
    externalId: hashExternalId("user-1"),
  }) as { data: Array<{ event: string; event_id: string; properties: { currency: string; value: number; order_id?: string } }> };
  assert.equal(body.data[0].event, "WalletDeposit");
  assert.equal(body.data[0].event_id, "wallet:ref-1");
  assert.equal(body.data[0].properties.currency, "NGN");
  assert.equal(body.data[0].properties.value, 5000);
  assert.equal(body.data[0].properties.order_id, undefined);
  assert.equal(body.data[0].event_id.startsWith("purchase:"), false);
});

test("TikTok acceptance requires code 0, and transport errors can retry", async () => {
  assert.equal(readTikTokApiResult(200, JSON.stringify({ code: 0, message: "OK" })).accepted, true);
  assert.equal(readTikTokApiResult(200, JSON.stringify({ code: 40001, message: "bad" })).accepted, false);
  assert.equal(readTikTokApiResult(500, "{}").accepted, false);

  let calls = 0;
  const missing = await postTikTokEvent({
    body: { event_source: "web" },
    token: "",
    fetchImpl: async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(missing.accepted, false);
  assert.equal(missing.code, "unconfigured");
  assert.equal(calls, 0);

  const rejected = await postTikTokEvent({
    body: { event_source: "web", event_source_id: "DC7C2RJC77UEMI1PSVN0" },
    token: TOKEN,
    fetchImpl: async (_url, init) => {
      calls += 1;
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("Access-Token"), TOKEN);
      assert.equal(String(init?.body).includes(TOKEN), false);
      assert.equal(String(_url), TIKTOK_EVENT_TRACK_URL);
      return new Response(JSON.stringify({ code: 40001, message: `bad ${TOKEN}` }), { status: 200 });
    },
  });
  assert.equal(rejected.accepted, false);
  assert.equal(rejected.attempts, 1);
  assert.equal(rejected.detail.includes(TOKEN), false);

  calls = 0;
  const recovered = await postTikTokEvent({
    body: {},
    token: TOKEN,
    sleep: async () => undefined,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        const error = new Error("aborted");
        error.name = "AbortError";
        throw error;
      }
      return new Response(JSON.stringify({ code: 0, message: "OK" }), { status: 200 });
    },
  });
  assert.equal(recovered.accepted, true);
  assert.equal(recovered.attempts, 2);
  assert.equal(calls, 2);
});

test("server Purchase is sent once, and a duplicate callback does not send again", async () => {
  const prevToken = process.env.TIKTOK_ACCESS_TOKEN;
  const prevFetch = globalThis.fetch;
  const eventId = "purchase:ttqapi-order";
  let calls = 0;
  process.env.TIKTOK_ACCESS_TOKEN = TOKEN;
  globalThis.fetch = (async (_url, init) => {
    calls += 1;
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Access-Token"), TOKEN);
    const body = JSON.parse(String(init?.body)) as { data: Array<{ event: string; event_id: string; properties: { currency: string; value: number } }> };
    assert.equal(body.data[0].event, "Purchase");
    assert.equal(body.data[0].event_id, eventId);
    assert.equal(body.data[0].properties.currency, "NGN");
    assert.equal(body.data[0].properties.value, 3385);
    assert.equal(String(init?.body).includes(TOKEN), false);
    assert.equal(String(init?.body).includes("customer-secret-id"), false);
    return new Response(JSON.stringify({ code: 0, message: "OK" }), { status: 200 });
  }) as typeof fetch;
  const sql = await getSql();
  try {
    const first = await emitServerEvent({
      eventName: "Purchase",
      eventId,
      props: purchaseProps("ttqapi-order"),
      userId: "customer-secret-id",
      pageUrl: "https://veri-logs.com/purchase-result/ttqapi-order",
      contentId: "wa-1",
      value: 3385,
      detail: "purchase",
      sleep: async () => undefined,
    });
    assert.equal(first.inserted, true);
    assert.equal(first.accepted, true);
    const second = await emitServerEvent({
      eventName: "Purchase",
      eventId,
      props: purchaseProps("ttqapi-order"),
      userId: "customer-secret-id",
      pageUrl: "https://veri-logs.com/purchase-result/ttqapi-order",
      contentId: "wa-1",
      value: 3385,
      detail: "purchase",
      sleep: async () => undefined,
    });
    assert.equal(second.inserted, false);
    assert.equal(second.accepted, false);
    assert.equal(calls, 1);
    const stored = await sql.query<{ api_status: string; api_code: string; api_detail: string }>(
      "select api_status, api_code, api_detail from shop_pixel_events where event_id = $1",
      [eventId],
    );
    assert.equal(stored[0].api_status, "accepted");
    assert.equal(stored[0].api_code, "0");
    assert.equal(stored[0].api_detail.includes(TOKEN), false);
  } finally {
    await sql.query("delete from shop_pixel_events where event_id = $1 or event_id like $2", [eventId, "dup:purchase:ttqapi-order%"]);
    if (prevToken == null) delete process.env.TIKTOK_ACCESS_TOKEN;
    else process.env.TIKTOK_ACCESS_TOKEN = prevToken;
    globalThis.fetch = prevFetch;
  }
});

test("a rejected TikTok response is not stored as delivered", async () => {
  const prevToken = process.env.TIKTOK_ACCESS_TOKEN;
  const eventId = "purchase:ttqapi-fail";
  process.env.TIKTOK_ACCESS_TOKEN = TOKEN;
  const sql = await getSql();
  try {
    const result = await emitServerEvent({
      eventName: "Purchase",
      eventId,
      props: purchaseProps("ttqapi-fail"),
      userId: "customer-secret-id",
      pageUrl: "https://veri-logs.com/purchase-result/ttqapi-fail",
      contentId: "wa-1",
      value: 3385,
      detail: "purchase",
      sleep: async () => undefined,
      fetchImpl: async () => new Response(JSON.stringify({ code: 40001, message: `rejected ${TOKEN}` }), { status: 200 }),
    });
    assert.equal(result.accepted, false);
    const stored = await sql.query<{ api_status: string; api_detail: string }>(
      "select api_status, api_detail from shop_pixel_events where event_id = $1",
      [eventId],
    );
    assert.equal(stored[0].api_status, "error");
    assert.equal(stored[0].api_detail.includes(TOKEN), false);
  } finally {
    await sql.query("delete from shop_pixel_events where event_id = $1", [eventId]);
    if (prevToken == null) delete process.env.TIKTOK_ACCESS_TOKEN;
    else process.env.TIKTOK_ACCESS_TOKEN = prevToken;
  }
});

test("missing access token does not call TikTok", async () => {
  const prevToken = process.env.TIKTOK_ACCESS_TOKEN;
  delete process.env.TIKTOK_ACCESS_TOKEN;
  const eventId = "wallet:ttqapi-notoken";
  let calls = 0;
  const sql = await getSql();
  try {
    const result = await emitServerEvent({
      eventName: "WalletDeposit",
      eventId,
      props: contentParams({ id: "wallet", name: "Wallet top up", category: "wallet", value: 2000, quantity: 1 }),
      userId: "customer-secret-id",
      pageUrl: "https://veri-logs.com/dashboard/wallet",
      contentId: "wallet",
      value: 2000,
      detail: "wallet",
      fetchImpl: async () => {
        calls += 1;
        return new Response("{}", { status: 200 });
      },
    });
    assert.equal(result.accepted, false);
    assert.equal(result.reason, "unconfigured");
    assert.equal(calls, 0);
    const stored = await sql.query<{ api_status: string }>("select api_status from shop_pixel_events where event_id = $1", [eventId]);
    assert.equal(stored[0].api_status, "unconfigured");
  } finally {
    await sql.query("delete from shop_pixel_events where event_id = $1", [eventId]);
    if (prevToken == null) delete process.env.TIKTOK_ACCESS_TOKEN;
    else process.env.TIKTOK_ACCESS_TOKEN = prevToken;
  }
});

test("settled Paystack callbacks send one Purchase or one wallet event and skip refunds", async () => {
  const prevToken = process.env.TIKTOK_ACCESS_TOKEN;
  const prevFetch = globalThis.fetch;
  const token = "ttqsettle";
  process.env.TIKTOK_ACCESS_TOKEN = TOKEN;
  const sql = await getSql();
  const before = await sql.query<{ doc: string }>("select doc from shop_state where id = 'main'");
  const orders = [
    { id: `${token}-buy`, userId: `${token}-user`, productId: "wa-1", category: "logs", title: "Gmail", amount: 1800, status: "completed", phone: "", code: "", server: "", network: "", detail: "" },
    { id: `${token}-back`, userId: `${token}-user`, productId: "wa-2", category: "logs", title: "Refunded", amount: 900, status: "refunded", phone: "", code: "", server: "", network: "", detail: "" },
  ];
  const doc = JSON.stringify({ users: [{ id: `${token}-user`, role: "customer" }], orders, txns: [] });
  const seen: string[] = [];
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { data: Array<{ event: string; event_id: string; properties: { value: number; currency: string } }> };
    seen.push(`${body.data[0].event}:${body.data[0].event_id}:${body.data[0].properties.value}:${body.data[0].properties.currency}`);
    assert.equal(String(init?.body).includes(TOKEN), false);
    return new Response(JSON.stringify({ code: 0, message: "OK" }), { status: 200 });
  }) as typeof fetch;
  try {
    await sql.query("insert into shop_state (id, doc) values ('main', $1) on conflict (id) do update set doc = $1", [doc]);
    await sql.query(
      `insert into shop_deposits (reference, user_id, credit, status, product_id) values
       ($1, $2, 5000, 'credited', ''),
       ($3, $2, 10000, 'credited', 'wa-1'),
       ($4, $2, 900, 'credited', 'wa-2'),
       ($5, $2, 4000, 'pending', '')`,
      [`${token}-wallet`, `${token}-user`, `${token}-buy`, `${token}-refund`, `${token}-wait`],
    );
    await sql.query(
      "insert into shop_idempotency (key, user_id, product_id, status, order_id) values ($1, $2, 'wa-1', 'completed', $3), ($4, $2, 'wa-2', 'completed', $5)",
      [`paystack:${token}-buy`, `${token}-user`, `${token}-buy`, `paystack:${token}-refund`, `${token}-back`],
    );

    assert.equal(purchaseTrackingDecision({ orderId: `${token}-back`, category: "logs", amount: 900, status: "refunded", phase: "unknown" }).fire, false);
    const refunded = await reportSettledPaystack(`${token}-refund`);
    assert.equal(refunded.sent, false);
    assert.equal(refunded.reason, "refunded");

    const pending = await reportSettledPaystack(`${token}-wait`);
    assert.equal(pending.sent, false);
    assert.equal(pending.reason, "unverified");

    const purchase = await reportSettledPaystack(`${token}-buy`);
    assert.equal(purchase.sent, true);
    assert.equal(purchase.accepted, true);
    const purchaseAgain = await reportSettledPaystack(`${token}-buy`);
    assert.equal(purchaseAgain.duplicate, true);
    assert.equal(purchaseAgain.accepted, false);

    const wallet = await reportSettledPaystack(`${token}-wallet`);
    assert.equal(wallet.sent, true);
    assert.equal(wallet.accepted, true);
    await reportSettledPaystack(`${token}-wallet`);

    assert.deepEqual(seen, [
      `Purchase:purchase:${token}-buy:1800:NGN`,
      `WalletDeposit:wallet:${token}-wallet:5000:NGN`,
    ]);
  } finally {
    await sql.query("delete from shop_pixel_events where event_id like $1 or event_id like $2", [`purchase:${token}%`, `wallet:${token}%`]);
    await sql.query("delete from shop_pixel_events where event_id like $1", [`dup:%${token}%`]);
    await sql.query("delete from shop_deposits where reference like $1", [`${token}%`]);
    await sql.query("delete from shop_idempotency where key like $1", [`paystack:${token}%`]);
    if (before[0]) await sql.query("update shop_state set doc = $1 where id = 'main'", [before[0].doc]);
    else await sql.query("delete from shop_state where id = 'main'");
    if (prevToken == null) delete process.env.TIKTOK_ACCESS_TOKEN;
    else process.env.TIKTOK_ACCESS_TOKEN = prevToken;
    globalThis.fetch = prevFetch;
  }
});

test("quoted and Bearer token values are unwrapped and never described", () => {
  const secret = "supersecretTOKEN99";
  assert.equal(readAccessToken({ TIKTOK_ACCESS_TOKEN: `  "Bearer ${secret}"  ` }), secret);
  assert.equal(readAccessToken({ TIKTOK_ACCESS_TOKEN: `Access-Token: ${secret}` }), secret);
  assert.equal(readAccessToken({ TIKTOK_ACCESS_TOKEN: "abc defghij" }), "");
  const described = describeAccessToken({ TIKTOK_ACCESS_TOKEN: `"Bearer ${secret}"`, VITE_TIKTOK_ACCESS_TOKEN: secret });
  assert.equal(described.configured, true);
  assert.equal(described.source, "TIKTOK_ACCESS_TOKEN");
  assert.equal(JSON.stringify(described).includes(secret), false);
  assert.match(described.note, /quotes/);
  assert.match(described.note, /Bearer/);
  assert.match(described.note, /VITE_TIKTOK_ACCESS_TOKEN/);
  const missing = describeAccessToken({ VITE_TIKTOK_ACCESS_TOKEN: secret });
  assert.equal(missing.configured, false);
  assert.equal(JSON.stringify(missing).includes(secret), false);
});

test("40105 is an authentication failure and is not treated as delivered", async () => {
  assert.equal(classifyTikTokAuth({ code: "40105", detail: "Access token is incorrect or has been revoked.", configured: true }).state, "failed");
  assert.equal(classifyTikTokAuth({ code: "40002", detail: "data: Length must be between 1 and 1000.", configured: true }).state, "verified");
  assert.equal(classifyTikTokAuth({ code: "40000", detail: "pixel_code is invalid", configured: true }).state, "failed");
  assert.equal(classifyTikTokAuth({ code: "timeout", detail: "TikTok timed out", configured: true }).state, "unreachable");
  assert.equal(classifyTikTokAuth({ code: "", detail: "", configured: false }).state, "not_configured");
  assert.equal(serverEventRetryEligible({ eventId: "purchase:a", eventName: "Purchase", apiStatus: "error", apiCode: "40105" }), true);
  assert.equal(serverEventRetryEligible({ eventId: "wallet:a", eventName: "WalletDeposit", apiStatus: "unconfigured", apiCode: "unconfigured" }), true);
  assert.equal(serverEventRetryEligible({ eventId: "purchase:a", eventName: "Purchase", apiStatus: "accepted", apiCode: "0" }), false);
  assert.equal(serverEventRetryEligible({ eventId: "purchase:a", eventName: "Purchase", apiStatus: "error", apiCode: "40002" }), false);
  assert.equal(serverEventRetryEligible({ eventId: "view:a", eventName: "ViewContent", apiStatus: "error", apiCode: "40105" }), false);
  let calls = 0;
  const rejected = await postTikTokEvent({
    body: { event_source: "web", data: [] },
    token: TOKEN,
    sleep: async () => undefined,
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({ code: 40105, message: `Access token is incorrect or has been revoked. ${TOKEN}` }), { status: 401 });
    },
  });
  assert.equal(rejected.accepted, false);
  assert.equal(rejected.attempts, 1);
  assert.equal(rejected.code, "40105");
  assert.equal(rejected.detail.includes(TOKEN), false);
  assert.equal(calls, 1);
  assert.equal(readTikTokApiResult(200, JSON.stringify({ code: 40105, message: "Access token is incorrect or has been revoked." })).accepted, false);
});

test("a rejected token does not retry Purchase rows, and a verified token retries the original id once", async () => {
  const prevToken = process.env.TIKTOK_ACCESS_TOKEN;
  const secret = "quotedtokenVALUE99";
  const orderId = "ttq40105-buy";
  const refundId = "ttq40105-back";
  const userId = "ttq40105-user";
  process.env.TIKTOK_ACCESS_TOKEN = `"Bearer ${secret}"`;
  const sql = await getSql();
  const before = await sql.query<{ doc: string }>("select doc from shop_state where id = 'main'");
  const doc = JSON.stringify({
    users: [{ id: userId, role: "customer" }],
    orders: [
      { id: orderId, userId, productId: "wa-1", category: "logs", title: "Gmail", amount: 1800, status: "completed", phone: "", code: "", server: "", network: "", detail: "" },
      { id: refundId, userId, productId: "wa-2", category: "logs", title: "Refunded", amount: 900, status: "refunded", phone: "", code: "", server: "", network: "", detail: "" },
    ],
    txns: [],
  });
  const purchases: string[] = [];
  let probes = 0;
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Access-Token"), secret);
    assert.equal(String(init?.body).includes(secret), false);
    assert.equal(String(init?.body).includes(userId), false);
    const body = JSON.parse(String(init?.body)) as { event_source_id?: string; data?: Array<{ event?: string; event_id?: string; properties?: { currency?: string; value?: number } }> };
    assert.equal(String(_url), TIKTOK_EVENT_TRACK_URL);
    if (!body.data?.length) {
      probes += 1;
      return new Response(JSON.stringify({ code: probes === 1 ? 40105 : 40002, message: probes === 1 ? "Access token is incorrect or has been revoked." : "data: Length must be between 1 and 1000." }), { status: 200 });
    }
    purchases.push(`${body.data[0].event}:${body.data[0].event_id}:${body.data[0].properties?.value}:${body.data[0].properties?.currency}`);
    return new Response(JSON.stringify({ code: 0, message: "OK" }), { status: 200 });
  }) as typeof fetch;
  try {
    await sql.query("insert into shop_state (id, doc) values ('main', $1) on conflict (id) do update set doc = $1", [doc]);
    await sql.query(
      `insert into shop_pixel_events (event_id, event_name, status, path, value_ngn, content_id, detail, api_status, api_code, api_detail) values
       ($1, 'Purchase', 'sent', '', 1800, 'wa-1', 'purchase', 'error', '40105', 'Access token is incorrect or has been revoked.'),
       ($2, 'Purchase', 'sent', '', 900, 'wa-2', 'purchase', 'error', '40105', 'Access token is incorrect or has been revoked.'),
       ($3, 'Purchase', 'sent', '', 500, 'wa-3', 'purchase', 'error', '40002', 'payload rejected')`,
      [`purchase:${orderId}`, `purchase:${refundId}`, "purchase:ttq40105-bad"],
    );
    const blocked = await retryEligibleServerEvents({ fetchImpl, sleep: async () => undefined });
    assert.equal(blocked.state, "failed");
    assert.equal(blocked.code, "40105");
    assert.equal(blocked.checked, 0);
    assert.equal(blocked.accepted, 0);
    assert.equal(purchases.length, 0);
    assert.equal(JSON.stringify(blocked).includes(secret), false);
    const held = await sql.query<{ api_status: string; api_code: string }>("select api_status, api_code from shop_pixel_events where event_id = $1", [`purchase:${orderId}`]);
    assert.equal(held[0].api_status, "error");
    assert.equal(held[0].api_code, "40105");

    const retried = await retryEligibleServerEvents({ fetchImpl, sleep: async () => undefined });
    assert.equal(retried.state, "verified");
    assert.equal(retried.error, null);
    assert.equal(retried.accepted, 1);
    assert.deepEqual(purchases, [`Purchase:purchase:${orderId}:1800:NGN`]);
    const stored = await sql.query<{ api_status: string; api_code: string; api_detail: string }>(
      "select api_status, api_code, api_detail from shop_pixel_events where event_id = $1",
      [`purchase:${orderId}`],
    );
    assert.equal(stored[0].api_status, "accepted");
    assert.equal(stored[0].api_code, "0");
    assert.equal(stored[0].api_detail.includes(secret), false);
    const refunded = await sql.query<{ api_status: string }>("select api_status from shop_pixel_events where event_id = $1", [`purchase:${refundId}`]);
    assert.equal(refunded[0].api_status, "skipped");
    const invalid = await sql.query<{ api_status: string; api_code: string }>("select api_status, api_code from shop_pixel_events where event_id = $1", ["purchase:ttq40105-bad"]);
    assert.equal(invalid[0].api_status, "error");
    assert.equal(invalid[0].api_code, "40002");

    const again = await retryEligibleServerEvents({ fetchImpl, sleep: async () => undefined });
    assert.equal(again.accepted, 0);
    assert.deepEqual(purchases, [`Purchase:purchase:${orderId}:1800:NGN`]);
  } finally {
    await sql.query("delete from shop_pixel_events where event_id like $1", ["purchase:ttq40105%"]);
    await sql.query("delete from shop_pixel_events where event_id like $1", ["dup:purchase:ttq40105%"]);
    if (before[0]) await sql.query("update shop_state set doc = $1 where id = 'main'", [before[0].doc]);
    else await sql.query("delete from shop_state where id = 'main'");
    if (prevToken == null) delete process.env.TIKTOK_ACCESS_TOKEN;
    else process.env.TIKTOK_ACCESS_TOKEN = prevToken;
  }
});
