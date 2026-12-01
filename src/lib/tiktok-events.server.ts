/** TikTok Events API 2.0. Server-only. The access token never leaves this module's request header. */
import { createHash } from "node:crypto";
import type { TikTokContent } from "@/lib/tiktok";

export const TIKTOK_EVENT_TRACK_URL = "https://business-api.tiktok.com/open_api/v1.3/event/track/";

export type ServerEventName = "Purchase" | "WalletDeposit";

export type ServerEventInput = {
  pixelId: string;
  event: ServerEventName;
  eventId: string;
  eventTime: number;
  props: TikTokContent;
  pageUrl: string;
  externalId: string;
  ip?: string;
  userAgent?: string;
  testEventCode?: string;
};

export function hashExternalId(userId: string) {
  const raw = String(userId || "").trim();
  if (!raw) return "";
  return createHash("sha256").update(raw).digest("hex");
}

export function readAccessToken(env: NodeJS.ProcessEnv = process.env) {
  const token = String(env.TIKTOK_ACCESS_TOKEN || "").trim();
  if (token.length < 8 || token.length > 500) return "";
  if (/[\r\n\s]/.test(token)) return "";
  return token;
}

export function readTestEventCode(env: NodeJS.ProcessEnv = process.env) {
  const code = String(env.TIKTOK_TEST_EVENT_CODE || "").trim();
  return /^[A-Za-z0-9_-]{4,64}$/.test(code) ? code : "";
}

export function redactSecret(text: string, secret: string) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!secret || secret.length < 8) return clean.slice(0, 160);
  return clean.split(secret).join("[redacted]").slice(0, 160);
}

export function buildEventsApiBody(input: ServerEventInput) {
  const value = Math.round(Number(input.props.value) || 0);
  const quantity = Math.max(1, Math.round(Number(input.props.quantity) || 1));
  const properties: Record<string, unknown> = {
    currency: "NGN",
    value,
    content_type: "product",
    description: input.props.description || input.props.content_name,
    contents: [{
      price: value,
      quantity,
      content_id: input.props.content_id,
      content_name: input.props.content_name,
      content_category: input.props.content_category,
    }],
  };
  if (input.props.order_id) properties.order_id = input.props.order_id;
  const user: Record<string, string> = {};
  if (input.externalId) user.external_id = input.externalId;
  if (input.ip) user.ip = input.ip;
  if (input.userAgent) user.user_agent = input.userAgent;
  const eventTime = Math.floor(Number(input.eventTime) || 0);
  const body: Record<string, unknown> = {
    event_source: "web",
    event_source_id: input.pixelId,
    data: [{
      event: input.event,
      event_time: eventTime,
      event_id: input.eventId,
      user,
      properties,
      page: { url: input.pageUrl },
    }],
  };
  if (input.testEventCode) body.test_event_code = input.testEventCode;
  return body;
}

export function readTikTokApiResult(httpStatus: number, raw: string) {
  let parsed: { code?: unknown; message?: unknown } | null = null;
  try {
    parsed = JSON.parse(raw) as { code?: unknown; message?: unknown };
  } catch {
    parsed = null;
  }
  const code = parsed && parsed.code != null && parsed.code !== "" ? String(parsed.code) : "";
  const message = parsed && typeof parsed.message === "string" ? parsed.message : "";
  const accepted = httpStatus >= 200 && httpStatus < 300 && code === "0";
  const detail = (accepted ? "accepted" : message || (httpStatus ? `HTTP ${httpStatus}` : "no response")).slice(0, 160);
  return { accepted, code: (code || (httpStatus ? String(httpStatus) : "network")).slice(0, 40), detail };
}

export function retryableTikTokFailure(httpStatus: number) {
  return httpStatus === 0 || httpStatus === 429 || httpStatus >= 500;
}

export async function postTikTokEvent(input: {
  body: unknown;
  token: string;
  fetchImpl?: typeof fetch;
  attempts?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}) {
  if (!input.token) return { accepted: false, code: "unconfigured", detail: "Events API token is not set", attempts: 0 };
  const fetchImpl = input.fetchImpl || fetch;
  const attempts = Math.max(1, Math.min(3, input.attempts ?? 3));
  const timeoutMs = input.timeoutMs ?? 5000;
  const pause = input.sleep || ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let last = { accepted: false, code: "error", detail: "not sent", attempts: 0 };
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(TIKTOK_EVENT_TRACK_URL, {
        method: "POST",
        headers: { "Access-Token": input.token, "Content-Type": "application/json" },
        body: JSON.stringify(input.body),
        signal: controller.signal,
      });
      const raw = await res.text();
      const read = readTikTokApiResult(res.status, raw);
      last = { ...read, detail: redactSecret(read.detail, input.token), attempts: attempt };
      if (last.accepted || !retryableTikTokFailure(res.status) || attempt === attempts) return last;
    } catch (err) {
      const aborted = err instanceof Error && err.name === "AbortError";
      last = {
        accepted: false,
        code: aborted ? "timeout" : "network",
        detail: aborted ? "TikTok timed out" : "TikTok request failed",
        attempts: attempt,
      };
      if (attempt === attempts) return last;
    } finally {
      clearTimeout(timer);
    }
    await pause(attempt === 1 ? 250 : 750);
  }
  return last;
}
