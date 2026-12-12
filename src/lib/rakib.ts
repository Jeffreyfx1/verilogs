import { publicImage, safeDescription } from "@/lib/logs-map";

/** Host check only. Paths stay on the saved API base, which is https://rakibsocials.com/api/v1. */
export function isRakibHost(hostname: string) {
  const host = hostname.trim().toLowerCase();
  return host === "rakibsocials.com" || host === "www.rakibsocials.com";
}

export function isRakibBase(base: string) {
  try {
    return isRakibHost(new URL(base).hostname);
  } catch {
    return false;
  }
}

const SMM_NAME = /\b(followers|likes|views|subscribers|comments|reactions|shares)\b/i;
const TEXTPLUS = /\btext\s*plus\b|\bnextplus\b/i;
const VPN = /\bvpn\b/i;
const OTHER_SERVICE = /\b(talkatone|google voice|gvoice|instagram|facebook|tiktok|snapchat|telegram)\b/i;
const LIST_KEYS = ["products", "data", "results", "items", "categories"];
const ID_KEYS = ["id", "product_id"];
const NAME_KEYS = ["name", "title"];
const PRICE_KEYS = ["price", "unit_price"];
const STOCK_KEYS = ["stock", "available_stock", "quantity", "qty"];
const IMAGE_KEYS = ["image", "image_url", "logo", "logo_url", "icon", "thumbnail", "thumb", "picture", "photo"];

export type RakibKind = "vpn" | "textplus";

export type RakibListing = {
  externalId: string;
  name: string;
  description: string;
  imageUrl: string;
  supplierCategory: string;
  kind: RakibKind;
  price: number;
  stock: number;
};

export type RakibPage = {
  lastPage: number;
  done: boolean;
};

export type RakibRead =
  | { ok: true; rows: RakibListing[]; ids: string[]; skipped: number; failed: number; logos: number; missingLogos: number; page: RakibPage; empty: boolean }
  | { ok: false; keys: string[] };

type CategoryInfo = { name: string; imageUrl: string };

function textOf(value: unknown) {
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  return "";
}

function recordOf(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function firstText(record: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = textOf(record[key]);
    if (value) return value;
  }
  return "";
}

function keyList(value: unknown) {
  const record = recordOf(value);
  return record ? Object.keys(record).filter((key) => /^[A-Za-z0-9_]{1,40}$/.test(key)).slice(0, 12) : [];
}

function extractList(payload: unknown): { ok: true; rows: unknown[]; box: Record<string, unknown> | null } | { ok: false; keys: string[] } {
  if (Array.isArray(payload)) return { ok: true, rows: payload, box: null };
  const record = recordOf(payload);
  if (!record) return { ok: false, keys: [] };
  for (const key of LIST_KEYS) {
    if (Array.isArray(record[key])) return { ok: true, rows: record[key] as unknown[], box: record };
  }
  const nested = recordOf(record.data);
  if (nested) {
    for (const key of LIST_KEYS) {
      if (Array.isArray(nested[key])) return { ok: true, rows: nested[key] as unknown[], box: record };
    }
  }
  return { ok: false, keys: keyList(record) };
}

function pageOf(payload: unknown): RakibPage {
  const record = recordOf(payload);
  const nested = record ? recordOf(record.data) : null;
  const boxes = [record, nested, record ? recordOf(record.meta) : null, record ? recordOf(record.pagination) : null].filter(Boolean) as Record<string, unknown>[];
  let lastPage = 0;
  for (const box of boxes) {
    for (const key of ["last_page", "total_pages", "pages"]) {
      const value = Number(box[key]);
      if (Number.isFinite(value) && value > 0) lastPage = Math.max(lastPage, Math.round(value));
    }
  }
  let done = false;
  for (const box of [record, nested].filter(Boolean) as Record<string, unknown>[]) {
    if (!("next" in box)) continue;
    const next = box.next;
    if (next == null || next === false || next === "") done = true;
  }
  return { lastPage, done };
}

export function rakibImage(value: unknown): string {
  const direct = textOf(value);
  if (direct) {
    if (direct.startsWith("/")) {
      if (!/^\/(assets|static|uploads|media|images)\//i.test(direct)) return "";
      return publicImage(`https://rakibsocials.com${direct.split("?")[0]}`);
    }
    return publicImage(direct);
  }
  const record = recordOf(value);
  if (!record) return "";
  for (const key of ["url", "src", "href", ...IMAGE_KEYS]) {
    const nested = rakibImage(record[key]);
    if (nested) return nested;
  }
  return "";
}

function imageOn(record: Record<string, unknown>) {
  for (const key of IMAGE_KEYS) {
    const image = rakibImage(record[key]);
    if (image) return image;
  }
  return "";
}

function namedBox(value: unknown): { id: string; name: string; imageUrl: string } | null {
  const text = textOf(value);
  if (text) return { id: "", name: text.slice(0, 80), imageUrl: "" };
  const record = recordOf(value);
  if (!record) return null;
  return {
    id: firstText(record, ID_KEYS).slice(0, 40),
    name: firstText(record, NAME_KEYS).slice(0, 80),
    imageUrl: imageOn(record),
  };
}

/**
 * VPN and TextPlus only.
 * A category named VPN or TextPlus qualifies its own products.
 * A product name can qualify on its own. A description that only says
 * "connect a VPN first" does not make Talkatone, Google Voice, or a social account eligible.
 * Follower, like, and view products are never eligible.
 */
export function rakibKind(input: { category?: string; subcategory?: string; name?: string }): RakibKind | "" {
  const category = `${input.category || ""} ${input.subcategory || ""}`.trim();
  const name = String(input.name || "").trim();
  if (!name && !category) return "";
  if (SMM_NAME.test(name)) return "";
  const categoryText = TEXTPLUS.test(category);
  const nameText = TEXTPLUS.test(name);
  if (categoryText || nameText) {
    if (categoryText && !nameText && OTHER_SERVICE.test(name)) return "";
    return "textplus";
  }
  const categoryVpn = VPN.test(category);
  const nameVpn = VPN.test(name) && !OTHER_SERVICE.test(name);
  if (categoryVpn || nameVpn) {
    if (categoryVpn && !VPN.test(name) && OTHER_SERVICE.test(name)) return "";
    return "vpn";
  }
  return "";
}

export function readRakibCategories(payload: unknown): { ok: true; categories: Map<string, CategoryInfo> } | { ok: false; keys: string[] } {
  const listed = extractList(payload);
  if (!listed.ok) return listed;
  const categories = new Map<string, CategoryInfo>();
  for (const row of listed.rows) {
    const record = recordOf(row);
    if (!record) continue;
    const id = firstText(record, ID_KEYS);
    const name = firstText(record, NAME_KEYS);
    if (!id || !name) continue;
    categories.set(id, { name: name.slice(0, 80), imageUrl: imageOn(record) });
  }
  return { ok: true, categories };
}

function stockOf(record: Record<string, unknown>) {
  for (const key of STOCK_KEYS) {
    if (record[key] == null || record[key] === "") continue;
    const value = Number(textOf(record[key]).replace(/[^0-9.-]/g, ""));
    if (Number.isFinite(value)) return Math.max(0, Math.round(value));
  }
  if (typeof record.in_stock === "boolean") return record.in_stock ? 1 : 0;
  return 0;
}

function priceOf(record: Record<string, unknown>) {
  for (const key of PRICE_KEYS) {
    if (record[key] == null || record[key] === "") continue;
    const value = Number(textOf(record[key]).replace(/[^0-9.]/g, ""));
    if (Number.isFinite(value)) return value;
  }
  return Number.NaN;
}

export function readRakibProducts(payload: unknown, categories: Map<string, CategoryInfo>): RakibRead {
  const listed = extractList(payload);
  if (!listed.ok) return { ok: false, keys: listed.keys };
  const page = pageOf(payload);
  let skipped = 0;
  let failed = 0;
  const ids: string[] = [];
  const rows: RakibListing[] = [];
  for (const row of listed.rows) {
    const record = recordOf(row);
    if (!record) {
      failed += 1;
      continue;
    }
    const externalId = firstText(record, ID_KEYS).slice(0, 80);
    const name = firstText(record, NAME_KEYS).slice(0, 180);
    const price = priceOf(record);
    if (!externalId || !name || !Number.isFinite(price) || price <= 0) {
      failed += 1;
      continue;
    }
    ids.push(externalId);
    const categoryBox = namedBox(record.category);
    const subBox = namedBox(record.subcategory);
    const categoryId = firstText(record, ["category_id"]) || categoryBox?.id || "";
    const known = categoryId ? categories.get(categoryId) : undefined;
    const supplierCategory = (known?.name || categoryBox?.name || firstText(record, ["category_name"])).slice(0, 80);
    const subcategory = (subBox?.name || "").slice(0, 80);
    const kind = rakibKind({ category: supplierCategory, subcategory, name });
    if (!kind) {
      skipped += 1;
      continue;
    }
    const ownImage = imageOn(record) || categoryBox?.imageUrl || subBox?.imageUrl || "";
    const imageUrl = ownImage || (known?.imageUrl || "");
    rows.push({
      externalId,
      name,
      description: safeDescription(textOf(record.description) || textOf(record.details)),
      imageUrl,
      supplierCategory: supplierCategory || (kind === "vpn" ? "VPN" : "TextPlus"),
      kind,
      price,
      stock: stockOf(record),
    });
  }
  const logos = rows.filter((row) => row.imageUrl).length;
  return {
    ok: true,
    rows,
    ids,
    skipped,
    failed,
    logos,
    missingLogos: rows.length - logos,
    page,
    empty: listed.rows.length === 0,
  };
}

/** Documented POST /buy body. The product field is the numeric product id. Quantity is sent once. */
export function rakibBuyBody(productId: string, quantity: number) {
  const id = Number(String(productId || "").trim());
  if (!Number.isInteger(id) || id < 1) return null;
  const units = Number.isInteger(quantity) && quantity >= 1 && quantity <= 20 ? quantity : 1;
  return { product: id, quantity: units };
}

export const RAKIB_REFUSED = "The supplier did not complete the order. The wallet was not charged.";
/** Shown when the supplier wallet cannot pay. The word balance is kept off the customer sentence. */
export const RAKIB_UNAVAILABLE = "This product is temporarily unavailable. The wallet was not charged.";
export const RAKIB_MISSING = "This product is no longer available. The wallet was not charged.";
export const RAKIB_STOCK = "This product is out of stock. The wallet was not charged.";
export const RAKIB_BUSY = "The supplier is busy right now. The wallet was not charged. You can try again.";
/** Unconfirmed result. Must not contain the words that pin the browser's purchase key. */
export const RAKIB_UNCONFIRMED = "The supplier did not confirm the order. The wallet was not charged. This attempt was not sent again. You can start a new purchase.";
export const RAKIB_PENDING = "The supplier returned an order without the account details. The wallet was not charged. This attempt was not sent again. You can start a new purchase.";
export const RAKIB_RETRY = "This attempt was not confirmed and was not sent again. The wallet was not charged. Start a new purchase.";
/** Saved credentials exist, but the wallet write did not finish. Must not invite another buy. */
export const RAKIB_WALLET_HELD = "The purchase was saved, but the wallet update did not finish. It was not sent again and will not be charged twice. Check Orders shortly.";
/** The wallet debit is already recorded. The order still has to be shown. Must not invite another buy. */
export const RAKIB_ORDER_HELD = "The purchase was saved and the wallet debit is recorded. It was not sent again. Check Orders shortly.";
/** The supplier accepted the buy, but the database did not keep it. Pins the same attempt. */
export const RAKIB_UNSAVED = "The purchase could not be saved. It is in reconciliation, it was not sent again, and the wallet was not charged.";

/** Same phrase the shop uses to keep one in-flight checkout on the same key. Rakib uncertain results must not match it. */
export function pinsPurchaseKey(error: string) {
  return /already processing|reconciliation|reconciled/i.test(error);
}

const NESTED_BOX = ["data", "order", "result", "payload"];

/** Order id and keys may sit on the buy body, under data/order/result, or on each item of a list. */
function boxesOf(payload: unknown) {
  const out: Record<string, unknown>[] = [];
  const visit = (value: unknown, depth: number) => {
    if (depth > 4) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const record = recordOf(value);
    if (!record) return;
    out.push(record);
    for (const key of NESTED_BOX) visit(record[key], depth + 1);
  };
  visit(payload, 0);
  return out;
}

function hasKeys(box: Record<string, unknown>) {
  const keys = box.keys;
  if (keys == null || keys === "") return false;
  if (Array.isArray(keys) && keys.length === 0) return false;
  return true;
}

function buyBox(payload: unknown) {
  const boxes = boxesOf(payload);
  return boxes.find((box) => orderIdOf(box)) || boxes.find((box) => hasKeys(box)) || boxes[0] || null;
}

function orderIdOf(box: Record<string, unknown> | null) {
  if (!box) return "";
  const id = firstText(box, ["order_id", "orderId"]);
  return /^\d+$/.test(id) && Number(id) >= 1 ? id : "";
}

function providerChargeOf(box: Record<string, unknown> | null) {
  if (!box) return 0;
  const raw = textOf(box.charge).replace(/,/g, "");
  const amount = Number(raw.replace(/[^0-9.]/g, ""));
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.round(amount);
}

function quantityOf(box: Record<string, unknown> | null) {
  if (!box) return 0;
  const units = Number(textOf(box.quantity));
  return Number.isInteger(units) && units >= 1 ? units : 0;
}

export type RakibBuy =
  | { ok: true; orderId: string; delivery: string; providerCharge: number; quantity: number }
  | { ok: false; uncertain: boolean; error: string; orderId: string; delivery: string };

export type RakibAttempt = { status: string; createdAt: string; providerOrderId?: string };

/**
 * Other attempts never block a new idempotency key.
 * An in-flight lock applies only to the same key, and that check lives on that row.
 */
export function rakibAttemptDecision(_otherAttempts: RakibAttempt[], _now = Date.now()): "send" {
  return "send";
}

function providerRefused(payload: unknown) {
  const record = recordOf(payload);
  const nested = record ? recordOf(record.data) : null;
  for (const box of [record, nested]) {
    if (!box) continue;
    if (textOf(box.error) || textOf(box.detail)) return true;
  }
  return false;
}

/** Same {error, detail} envelope as the live 401. 402, 404, 409 and 429 are the statuses this API's clients receive for balance, a missing product, stock and rate limit. */
export function rakibRefusal(status: number, payload: unknown): "auth" | "low_balance" | "not_found" | "out_of_stock" | "busy" | "rejected" | "unconfirmed" {
  if (status === 0 || status === 408 || status === 504 || status >= 500) return "unconfirmed";
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "low_balance";
  if (status === 404) return "not_found";
  if (status === 409) return "out_of_stock";
  if (status === 429) return "busy";
  const record = recordOf(payload);
  const nested = record ? recordOf(record.data) : null;
  const boxes = [record, nested].filter((box): box is Record<string, unknown> => Boolean(box));
  const text = boxes.map((box) => `${textOf(box.error)} ${textOf(box.detail)}`).join(" ");
  if ((status === 200 || status === 201) && providerRefused(payload)) {
    if (/balance|funds|wallet/i.test(text)) return "low_balance";
    if (/out of stock|sold out|no stock/i.test(text)) return "out_of_stock";
    if (/not found|unknown product|invalid product/i.test(text)) return "not_found";
    return "rejected";
  }
  if (status === 200 || status === 201) return "unconfirmed";
  return "rejected";
}

function customerRefusal(kind: ReturnType<typeof rakibRefusal>) {
  if (kind === "low_balance") return RAKIB_UNAVAILABLE;
  if (kind === "not_found") return RAKIB_MISSING;
  if (kind === "out_of_stock") return RAKIB_STOCK;
  if (kind === "busy") return RAKIB_BUSY;
  if (kind === "auth") return "This product cannot be bought right now. The wallet was not charged.";
  if (kind === "unconfirmed") return RAKIB_UNCONFIRMED;
  return RAKIB_REFUSED;
}

/** POST /buy. Success is an order id plus the keys in that same response. A key payload without an order id is kept and not bought again. */
export function interpretRakibBuy(status: number, payload: unknown): RakibBuy {
  if (status === 0 || status === 408 || status === 504 || status >= 500) return { ok: false, uncertain: true, error: RAKIB_UNCONFIRMED, orderId: "", delivery: "" };
  const box = buyBox(payload);
  const orderId = orderIdOf(box);
  const delivery = readRakibDelivery(payload);
  if ((status === 200 || status === 201) && orderId && delivery) {
    return { ok: true, orderId, delivery, providerCharge: providerChargeOf(box), quantity: quantityOf(box) };
  }
  if ((status === 200 || status === 201) && (orderId || delivery)) return { ok: false, uncertain: true, error: RAKIB_UNCONFIRMED, orderId, delivery };
  const kind = rakibRefusal(status, payload);
  if (kind === "unconfirmed") return { ok: false, uncertain: true, error: RAKIB_UNCONFIRMED, orderId: "", delivery: "" };
  return { ok: false, uncertain: false, error: customerRefusal(kind), orderId: "", delivery: "" };
}

function customerDeliveryLine(part: string) {
  const line = part.trim();
  if (!line) return "";
  if (/^[A-Za-z][^:]{0,40}\s:\s\S+$/.test(line) && line.split(/\s:\s/).length === 2) return line.slice(0, 500);
  return `Activation details : ${line}`.slice(0, 500);
}

const DELIVERY_SKIP = new Set(["charge", "order_id", "orderId", "product", "quantity", "currency", "status", "error", "detail", "message"]);

function appendDelivery(lines: string[], item: unknown, depth = 0) {
  if (depth > 5 || lines.length > 40) return;
  if (Array.isArray(item)) {
    for (const child of item) appendDelivery(lines, child, depth + 1);
    return;
  }
  if (typeof item === "string" || typeof item === "number") {
    for (const part of String(item).split(/\r?\n/)) {
      const line = customerDeliveryLine(part);
      if (line) lines.push(line);
    }
    return;
  }
  const record = recordOf(item);
  if (!record) return;
  if (record.keys != null && record.keys !== "" && !(Array.isArray(record.keys) && record.keys.length === 0)) {
    const before = lines.length;
    appendDelivery(lines, unwrapKeyText(record.keys), depth + 1);
    if (lines.length > before) return;
  }
  const nested: unknown[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (DELIVERY_SKIP.has(key)) continue;
    if (typeof value === "string" || typeof value === "number") {
      const text = String(value).trim();
      if (!text) continue;
      const rawLabel = key.replace(/[_-]+/g, " ").trim();
      const named = rawLabel.length <= 40 && /[a-z]/i.test(rawLabel) ? rawLabel.replace(/\b\w/g, (char) => char.toUpperCase()) : "";
      const generic = !named || /^(key|keys|content|value|text|data)$/i.test(named);
      const line = generic ? customerDeliveryLine(text) : customerDeliveryLine(`${named} : ${text}`);
      if (line) lines.push(line);
    } else if (value && typeof value === "object") nested.push(value);
  }
  for (const child of nested) appendDelivery(lines, child, depth + 1);
}

function unwrapKeyText(value: unknown) {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!text.startsWith("{") && !text.startsWith("[")) return value;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return value;
  }
}

/** Keys from POST /buy. Strings, numbers, and objects use only fields the provider returned. Charge, product name and order id are not customer delivery. */
export function readRakibDelivery(payload: unknown) {
  const lines: string[] = [];
  for (const box of boxesOf(payload)) {
    if (!hasKeys(box)) continue;
    appendDelivery(lines, unwrapKeyText(box.keys));
  }
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const line of lines) {
    if (seen.has(line)) continue;
    seen.add(line);
    unique.push(line);
  }
  return unique.join("\n").slice(0, 4000);
}

function safeTrace(value: string) {
  const text = value.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!text || /password|api[_-]?key|token|bearer|secret|authorization/i.test(text)) return "";
  return text;
}

/** Admin-only shape of a buy response. Field names and the provider's short error code, never key material. */
export function summarizeRakibFailure(status: number, payload: unknown) {
  const record = recordOf(payload);
  const names = record ? Object.keys(record).filter((key) => /^[A-Za-z0-9_]{1,40}$/.test(key)).slice(0, 12) : [];
  const error = safeTrace(record ? textOf(record.error) : "");
  const detail = safeTrace(record ? textOf(record.detail) : "");
  const parts = [`fields ${names.join(",") || "none"}`];
  if (error) parts.push(`code ${error}`);
  if (detail && detail !== error) parts.push(detail);
  void status;
  return parts.join(" · ").slice(0, 180);
}

/** Sanitized admin line for one POST /buy. No credentials and no delivered keys. */
export function rakibFailureTrace(input: { status: number; payload: unknown; productId: number; quantity: number; ms: number; json: boolean }) {
  const reason = rakibRefusal(input.status, input.payload);
  const summary = summarizeRakibFailure(input.status, input.payload);
  const ms = Number.isFinite(input.ms) && input.ms >= 0 ? Math.round(input.ms) : 0;
  return `POST /buy product ${input.productId} qty ${input.quantity} status ${input.status} ${reason} ${ms}ms ${input.json ? "json" : "not-json"} ${summary}`
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 320);
}

export function readRakibBalance(payload: unknown): { amount: number; currency: string } | null {
  const record = recordOf(payload);
  if (!record) return null;
  const nested = recordOf(record.data);
  const boxes = [record, nested].filter(Boolean) as Record<string, unknown>[];
  for (const box of boxes) {
    for (const key of ["balance", "wallet", "amount"]) {
      if (box[key] == null || box[key] === "") continue;
      const amount = Number(textOf(box[key]).replace(/[^0-9.]/g, ""));
      if (!Number.isFinite(amount)) continue;
      const currency = textOf(box.currency || box.currency_code).toUpperCase().slice(0, 8);
      return { amount, currency };
    }
  }
  return null;
}

export function supplierCanAfford(balance: { amount: number; currency: string } | null, cost: number, currency: "NGN" | "USD") {
  if (!balance) return true;
  if (balance.currency && balance.currency !== currency) return true;
  return balance.amount + 1e-9 >= cost;
}
