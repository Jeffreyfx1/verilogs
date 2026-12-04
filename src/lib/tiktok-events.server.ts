/** TikTok Events API 2.0. Server-only. The access token never leaves this module's request header. */
import { createHash } from "node:crypto";
import { tiktokPixelId, type TikTokContent } from "@/lib/tiktok";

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

const TOKEN_ENV = "TIKTOK_ACCESS_TOKEN";
const UNUSED_TOKEN_KEYS = [
  "VITE_TIKTOK_ACCESS_TOKEN",
  "TIKTOK_TOKEN",
  "TIKTOK_API_TOKEN",
  "TIKTOK_EVENTS_ACCESS_TOKEN",
  "TIKTOK_PIXEL_TOKEN",
  "TT_ACCESS_TOKEN",
];
const AUTH_FAIL_CODES = new Set(["40100", "40102", "40104", "40105", "40106", "401"]);
const RETRY_CODES = new Set([...AUTH_FAIL_CODES, "timeout", "network", "429", "500", "502", "503", "504", "unconfigured"]);

/** Quotes, a Bearer prefix, or a copied "Access-Token:" label are not part of the token. */
export function normalizeAccessToken(raw: string) {
  let token = String(raw ?? "").replace(/^\uFEFF/, "").trim();
  if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) {
    token = token.slice(1, -1).trim();
  }
  token = token.replace(/^(?:bearer|access-token)\s*[:=]?\s+/i, "").trim();
  if (!token || token.length < 8 || token.length > 500) return "";
  if (/[\s]/.test(token)) return "";
  return token;
}

export function readAccessToken(env: NodeJS.ProcessEnv = process.env) {
  return normalizeAccessToken(String(env[TOKEN_ENV] ?? ""));
}

export function describeAccessToken(env: NodeJS.ProcessEnv = process.env) {
  const raw = String(env[TOKEN_ENV] ?? "");
  const token = normalizeAccessToken(raw);
  const notes: string[] = [];
  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  const quoted = (trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"));
  const unquoted = quoted ? trimmed.slice(1, -1).trim() : trimmed;
  if (!token) {
    if (!trimmed) notes.push("TIKTOK_ACCESS_TOKEN is not set on the server.");
    else if (/[\s]/.test(unquoted.replace(/^(?:bearer|access-token)\s*[:=]?\s+/i, "").trim())) notes.push("TIKTOK_ACCESS_TOKEN contains spaces or line breaks, so it was not sent.");
    else notes.push("TIKTOK_ACCESS_TOKEN is not usable, so it was not sent.");
  } else {
    if (quoted) notes.push("Surrounding quotes were removed before the request.");
    if (/^(?:bearer|access-token)\b/i.test(unquoted)) notes.push("A Bearer or Access-Token prefix was removed. TikTok expects the raw token.");
  }
  const unused = UNUSED_TOKEN_KEYS.filter((key) => String(env[key] ?? "").trim());
  if (unused.length) {
    notes.push(`Ignored ${unused.join(", ")}. The server reads only TIKTOK_ACCESS_TOKEN.`);
    if (unused.includes("VITE_TIKTOK_ACCESS_TOKEN")) notes.push("Remove VITE_TIKTOK_ACCESS_TOKEN so the token is not shipped to the browser.");
  }
  return { configured: !!token, note: notes.join(" "), source: TOKEN_ENV };
}

export function readTestEventCode(env: NodeJS.ProcessEnv = process.env) {
  let code = String(env["TIKTOK_TEST_EVENT_CODE"] ?? "").trim();
  if ((code.startsWith('"') && code.endsWith('"')) || (code.startsWith("'") && code.endsWith("'"))) code = code.slice(1, -1).trim();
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

export function classifyTikTokAuth(input: { code: string; detail: string; configured: boolean }) {
  if (!input.configured) {
    return { state: "not_configured" as const, code: "", detail: "TIKTOK_ACCESS_TOKEN is not set on the server." };
  }
  const code = String(input.code || "");
  const detail = String(input.detail || "");
  if (code === "timeout" || code === "network" || /^5\d\d$/.test(code)) {
    return { state: "unreachable" as const, code, detail: "TikTok could not be reached. Nothing was marked accepted." };
  }
  if (AUTH_FAIL_CODES.has(code) || /incorrect or has been revoked|invalid or incorrect access token|access token has expired|access token is empty|access token is invalid/i.test(detail)) {
    return {
      state: "failed" as const,
      code: code || "40105",
      detail: "TikTok rejected this access token. It is incorrect or has been revoked. In Events Manager open pixel DC7C2RJC77UEMI1PSVN0, generate a new access token, and set TIKTOK_ACCESS_TOKEN on Render with no quotes and no Bearer prefix. Then restart the service.",
    };
  }
  if (/pixel/i.test(detail) && /invalid|mismatch|permission|denied|not exist/i.test(detail)) {
    return {
      state: "failed" as const,
      code,
      detail: "TikTok rejected pixel DC7C2RJC77UEMI1PSVN0 for this token. Generate the token from that pixel.",
    };
  }
  if (code === "0" || code.startsWith("400") || /missing|required|length must|empty/i.test(detail)) {
    return { state: "verified" as const, code: code || "0", detail: "TikTok accepted this token for the pixel. No purchase was sent." };
  }
  return { state: "failed" as const, code, detail: detail.slice(0, 160) || "TikTok did not confirm this token." };
}

/** Auth and transport failures were never accepted. A validation rejection is not retried. */
export function serverEventRetryEligible(row: { eventId: string; eventName: string; apiStatus: string; apiCode: string }) {
  if (row.eventName !== "Purchase" && row.eventName !== "WalletDeposit") return false;
  if (row.eventName === "Purchase" && !row.eventId.startsWith("purchase:")) return false;
  if (row.eventName === "WalletDeposit" && !row.eventId.startsWith("wallet:")) return false;
  if (row.eventId.startsWith("dup:")) return false;
  if (row.apiStatus === "unconfigured") return true;
  if (row.apiStatus !== "error") return false;
  return RETRY_CODES.has(row.apiCode);
}

/** Empty data list. TikTok can authenticate the pixel token without recording a Purchase. */
export async function probeTikTokAccess(input?: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv; pixelId?: string }) {
  const env = input?.env || process.env;
  const described = describeAccessToken(env);
  if (!described.configured) {
    return { state: "not_configured" as const, code: "", detail: described.note || "TIKTOK_ACCESS_TOKEN is not set on the server.", configured: false };
  }
  const pixelId = input?.pixelId || tiktokPixelId();
  if (!pixelId) return { state: "failed" as const, code: "pixel", detail: "Pixel ID is not configured.", configured: true };
  const result = await postTikTokEvent({
    body: { event_source: "web", event_source_id: pixelId, data: [] },
    token: readAccessToken(env),
    fetchImpl: input?.fetchImpl,
    attempts: 1,
  });
  const classified = classifyTikTokAuth({ code: result.code, detail: result.detail, configured: true });
  return { ...classified, configured: true };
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
