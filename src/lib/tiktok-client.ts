import { useEffect } from "react";
import { pixelApiRetry, pixelClaim, pixelFinish, pixelNote } from "@/lib/shop-fns";
import {
  contentParams,
  isOperationalCategory,
  searchParams,
  tiktokPixelId,
  type TikTokContent,
} from "@/lib/tiktok";

export type TikTokRuntime = {
  pixelId: string;
  configured: boolean;
  stubInstalled: boolean;
  scriptLoaded: boolean;
  scriptError: string;
  lastPage: string;
  lastPageAt: string;
  lastDispatch: { name: string; eventId: string; at: string } | null;
  lastError: string;
  events: string[];
};

type Ttq = {
  track?: (event: string, props?: object, options?: { event_id?: string }) => void;
  page?: () => void;
  load?: (id: string) => void;
  _i?: Record<string, unknown>;
  push: (entry: unknown) => number;
  methods?: string[];
  setAndDefer?: (target: Ttq, name: string) => void;
  instance?: (id: string) => Ttq;
};

declare global {
  interface Window {
    TiktokAnalyticsObject?: string;
    ttq?: Ttq;
    __verilogsTikTok?: TikTokRuntime;
    __vlTikTokBase?: string;
  }
}

const inflight = new Set<string>();
const recent = new Map<string, number>();
let lastPage = "";
let installing = false;

function runtime(pixelId = tiktokPixelId()): TikTokRuntime {
  const blank: TikTokRuntime = {
    pixelId,
    configured: !!pixelId,
    stubInstalled: false,
    scriptLoaded: false,
    scriptError: "",
    lastPage: "",
    lastPageAt: "",
    lastDispatch: null,
    lastError: pixelId ? "" : "Pixel ID is not configured",
    events: [],
  };
  if (typeof window === "undefined") return blank;
  window.__verilogsTikTok = { ...blank, ...window.__verilogsTikTok, pixelId, configured: !!pixelId };
  return window.__verilogsTikTok;
}

export function tiktokRuntime(): TikTokRuntime | null {
  if (typeof window === "undefined") return null;
  return window.__verilogsTikTok || runtime();
}

function remember(key: string) {
  try { localStorage.setItem(`ttq:${key}`, "sent"); } catch { /* private mode */ }
}

function remembered(key: string) {
  try { return localStorage.getItem(`ttq:${key}`) === "sent"; } catch { return false; }
}

function sessionOnce(key: string) {
  try {
    if (sessionStorage.getItem(key)) return false;
    sessionStorage.setItem(key, "1");
    return true;
  } catch {
    return true;
  }
}

function tooSoon(key: string, ms = 2000) {
  const now = Date.now();
  const prev = recent.get(key) || 0;
  if (now - prev < ms) return true;
  recent.set(key, now);
  return false;
}

function watchTikTokScript(pixelId: string) {
  const node = document.querySelector(`script[src*="sdkid=${pixelId}"]`);
  if (!(node instanceof HTMLScriptElement)) return;
  const ok = () => {
    const live = runtime(pixelId);
    live.stubInstalled = true;
    live.scriptLoaded = true;
    live.scriptError = "";
  };
  const bad = () => {
    const live = runtime(pixelId);
    live.scriptLoaded = false;
    live.scriptError = "events.js failed to load";
  };
  node.addEventListener("load", ok);
  node.addEventListener("error", bad);
}

function installTikTok() {
  if (typeof window === "undefined" || installing) return;
  const pixelId = tiktokPixelId();
  const state = runtime(pixelId);
  if (!pixelId) return;
  if (window.ttq?._i?.[pixelId]) {
    state.stubInstalled = true;
    watchTikTokScript(pixelId);
    return;
  }
  if (document.getElementById("verilogs-tiktok-pixel")) {
    state.stubInstalled = true;
    return;
  }
  installing = true;
  const w = window;
  const t = "ttq";
  w.TiktokAnalyticsObject = t;
  const ttq = (w.ttq = w.ttq || ([] as unknown as Ttq));
  ttq.methods = ["page", "track", "identify", "instances", "debug", "on", "off", "once", "ready", "alias", "group", "enableCookie", "disableCookie", "holdConsent", "revokeConsent", "grantConsent"];
  ttq.setAndDefer = (target, name) => {
    (target as unknown as Record<string, (...args: unknown[]) => void>)[name] = function deferred(this: Ttq, ...args: unknown[]) {
      target.push([name, ...args]);
    };
  };
  for (const name of ttq.methods) ttq.setAndDefer?.(ttq, name);
  ttq.instance = (id) => {
    const existing = ((ttq._i?.[id] as Ttq | undefined) || ([] as unknown as Ttq));
    for (const name of ttq.methods || []) ttq.setAndDefer?.(existing, name);
    return existing;
  };
  ttq.load = (id) => {
    const src = "https://analytics.tiktok.com/i18n/pixel/events.js";
    ttq._i = ttq._i || {};
    const bucket = [] as unknown as { _u?: string };
    ttq._i[id] = bucket;
    bucket._u = src;
    const timed = ttq as Ttq & { _t?: Record<string, number>; _o?: Record<string, object> };
    timed._t = timed._t || {};
    timed._t[id] = Date.now();
    timed._o = timed._o || {};
    timed._o[id] = {};
    const script = document.createElement("script");
    script.type = "text/javascript";
    script.async = true;
    script.src = `${src}?sdkid=${id}&lib=${t}`;
    script.onload = () => {
      const live = runtime(id);
      live.scriptLoaded = true;
      live.scriptError = "";
    };
    script.onerror = () => {
      const live = runtime(id);
      live.scriptLoaded = false;
      live.scriptError = "events.js failed to load";
    };
    const first = document.getElementsByTagName("script")[0];
    if (first?.parentNode) first.parentNode.insertBefore(script, first);
    else document.head.appendChild(script);
  };
  ttq.load(pixelId);
  state.stubInstalled = true;
  installing = false;
  const marker = document.createElement("meta");
  marker.id = "verilogs-tiktok-pixel";
  marker.name = "verilogs-tiktok";
  marker.content = pixelId;
  document.head.appendChild(marker);
}

function noteDispatch(name: string, eventId: string) {
  const state = runtime();
  state.lastDispatch = { name, eventId, at: new Date().toISOString() };
  if (!state.events.includes(name)) state.events = [...state.events, name];
  state.lastError = "";
}

function dispatch(name: string, props: object, eventId: string) {
  installTikTok();
  const state = runtime();
  if (!state.configured || !window.ttq?.track) {
    state.lastError = state.configured ? "ttq.track is not available" : "Pixel ID is not configured";
    return false;
  }
  window.ttq.track(name, props, { event_id: eventId });
  noteDispatch(name, eventId);
  return true;
}

function pagePath() {
  if (typeof window === "undefined") return "";
  return window.location.pathname.slice(0, 120);
}

function logSoft(eventName: string, contentId: string, value: number, query = "") {
  void pixelNote({ data: { eventName, path: pagePath(), contentId, value, query } }).catch(() => undefined);
}

export function tiktokPage(path: string) {
  const clean = String(path || "").split("?")[0];
  if (!clean || clean === lastPage) return;
  installTikTok();
  const state = runtime();
  const baseAlreadyPaged = !lastPage && window.__vlTikTokBase === state.pixelId;
  lastPage = clean;
  if (!state.configured || !window.ttq?.page) {
    state.lastError = state.configured ? "ttq.page is not available" : "Pixel ID is not configured";
    return;
  }
  if (!baseAlreadyPaged) window.ttq.page();
  state.lastPage = clean;
  state.lastPageAt = new Date().toISOString();
  if (!state.events.includes("PageView")) state.events = [...state.events, "PageView"];
}

export function trackViewContent(input: { id: string; name: string; category: string; value?: number }) {
  if (!isOperationalCategory(input.category)) return;
  const props = contentParams(input);
  if (!props.content_id) return;
  const key = `ttq:view:${props.content_category}:${props.content_id}`;
  if (!sessionOnce(key)) return;
  const eventId = `view:${props.content_id}:${Date.now().toString(36)}`;
  if (dispatch("ViewContent", props, eventId)) logSoft("ViewContent", props.content_id, props.value || 0);
}

export function trackSearch(area: string, query: string) {
  const params = searchParams(query);
  if (!params || !area) return;
  const key = `ttq:search:${area}:${params.search_string}`;
  if (!sessionOnce(key)) return;
  const eventId = `search:${area}:${Date.now().toString(36)}`;
  if (dispatch("Search", params, eventId)) logSoft("Search", params.search_string, 0, params.search_string);
}

export function trackCheckout(input: { id: string; name: string; category: string; value?: number; quantity?: number }) {
  if (input.category !== "wallet" && !isOperationalCategory(input.category)) return;
  const props = contentParams(input);
  if (!props.content_id) return;
  if (tooSoon(`checkout:${props.content_id}:${props.value || 0}`)) return;
  const eventId = `checkout:${props.content_id}:${Date.now().toString(36)}`;
  if (dispatch("InitiateCheckout", props, eventId)) logSoft("InitiateCheckout", props.content_id, props.value || 0);
}

export function trackRegistration() {
  if (!sessionOnce("ttq:soft:CompleteRegistration")) return;
  const eventId = `register:${Date.now().toString(36)}`;
  if (dispatch("CompleteRegistration", { content_name: "Verilogs account" }, eventId)) logSoft("CompleteRegistration", "account", 0);
}

const TERMINAL = new Set(["refunded", "cancelled", "expired", "failed", "retired", "no value", "missing order", "missing reference"]);

async function trackConfirmed(kind: "purchase" | "wallet", id: string) {
  const eventKey = `${kind === "wallet" ? "wallet" : "purchase"}:${id}`;
  if (!id) return;
  if (remembered(eventKey)) {
    if (sessionOnce(`ttq:api-retry:${eventKey}`)) void pixelApiRetry({ data: { kind, id } }).catch(() => undefined);
    return;
  }
  if (inflight.has(eventKey)) return;
  inflight.add(eventKey);
  try {
    const res = await pixelClaim({ data: { kind, id } });
    if (!res.fire || !res.props || !res.eventId) {
      if (res.duplicate || TERMINAL.has(res.reason)) remember(eventKey);
      return;
    }
    const sent = dispatch(res.eventName, res.props, res.eventId);
    if (!sent) {
      await pixelFinish({ data: { eventId: res.eventId, status: "error" } }).catch(() => undefined);
      return;
    }
    remember(eventKey);
    await pixelFinish({ data: { eventId: res.eventId, status: "sent" } }).catch(() => undefined);
  } catch (err) {
    runtime().lastError = err instanceof Error ? err.message : "Tracking request failed";
    await pixelFinish({ data: { eventId: eventKey, status: "error" } }).catch(() => undefined);
  } finally {
    inflight.delete(eventKey);
  }
}

export function trackPurchase(orderId: string) {
  void trackConfirmed("purchase", orderId);
}

export function trackWalletDeposit(reference: string) {
  void trackConfirmed("wallet", reference);
}

export function useViewContent(input: { id: string; name: string; category: string; value?: number } | null) {
  const id = input?.id || "";
  const name = input?.name || "";
  const category = input?.category || "";
  const value = input?.value || 0;
  useEffect(() => {
    if (!id) return;
    trackViewContent({ id, name, category, value: value > 0 ? value : undefined });
  }, [id, name, category, value]);
}

export function useCatalogueSearch(area: string, query: string) {
  useEffect(() => {
    if (!area || query.trim().length < 2) return;
    const handle = window.setTimeout(() => trackSearch(area, query), 500);
    return () => window.clearTimeout(handle);
  }, [area, query]);
}

export type { TikTokContent };
