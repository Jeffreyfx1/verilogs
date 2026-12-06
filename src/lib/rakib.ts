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
const DELIVERY_KEYS = ["accounts", "account", "delivery", "credentials", "credential"];
const ORDER_KEYS = ["order_id", "orderId", "reference", "order"];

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

export function rakibBuyBody(productId: string, quantity: number, clientReference: string) {
  const id = /^\d+$/.test(productId) ? Number(productId) : productId.slice(0, 80);
  const units = Number.isInteger(quantity) && quantity >= 1 && quantity <= 20 ? quantity : 1;
  const body: Record<string, string | number> = { product_id: id, quantity: units };
  const ref = clientReference.trim().slice(0, 80);
  if (ref) body.client_reference = ref;
  return body;
}

function deliveryText(value: unknown, depth = 0): string {
  if (depth > 2) return "";
  if (Array.isArray(value)) return value.map((item) => deliveryText(item, depth + 1)).filter(Boolean).join("\n").slice(0, 4000);
  const text = textOf(value);
  if (text) return text.slice(0, 4000);
  const record = recordOf(value);
  if (!record) return "";
  return Object.entries(record)
    .map(([key, item]) => {
      const part = textOf(item);
      if (!part || !/^[A-Za-z0-9_]{1,40}$/.test(key)) return "";
      return `${key}: ${part}`;
    })
    .filter(Boolean)
    .join(" | ")
    .slice(0, 4000);
}

function deliveryFrom(record: Record<string, unknown> | null) {
  if (!record) return "";
  for (const key of DELIVERY_KEYS) {
    const text = deliveryText(record[key]);
    if (text) return text;
  }
  return "";
}

/** Success requires delivery text the supplier actually returned. A 200 with no delivery is uncertain and must not be charged or retried. */
export function interpretRakibBuy(status: number, payload: unknown):
  | { ok: true; delivery: string; orderId: string }
  | { ok: false; uncertain: boolean; error: string } {
  const refused = "The supplier did not complete the order. The wallet was not charged.";
  const uncertain = "The supplier did not confirm the order. The wallet was not charged. It is held for reconciliation and was not refunded, because nothing was taken.";
  if (status === 0 || status === 408 || status === 504) return { ok: false, uncertain: true, error: uncertain };
  const record = recordOf(payload);
  const nested = record ? recordOf(record.data) : null;
  const delivery = deliveryFrom(nested) || deliveryFrom(record);
  const failedFlag = record?.success === false || record?.ok === false || (typeof record?.error === "string" && record.error);
  if (status < 200 || status >= 300 || failedFlag) {
    if (status >= 500) return { ok: false, uncertain: true, error: uncertain };
    return { ok: false, uncertain: false, error: refused };
  }
  if (!delivery) return { ok: false, uncertain: true, error: uncertain };
  const orderId = (nested && firstText(nested, ORDER_KEYS)) || (record && firstText(record, ORDER_KEYS)) || "";
  return { ok: true, delivery, orderId: orderId.slice(0, 80) };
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
