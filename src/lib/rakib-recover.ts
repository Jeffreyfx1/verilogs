export const HELD_MARKER = "\nheld-fulfilment\n";

export type RakibHoldRow = {
  status: string;
  detail: string;
  providerOrderId: string;
  amount: number;
};

export type RakibHoldKind = "restore" | "missing" | "uncertain" | "ignore";

/** Credential text saved from the original buy response. Never invents a line. */
export function heldFulfilment(detail: string) {
  const at = String(detail || "").indexOf(HELD_MARKER);
  if (at < 0) return "";
  return detail.slice(at + HELD_MARKER.length).trim().slice(0, 8000);
}

function credentialRef(value: string) {
  const ref = value.trim();
  if (!ref || /^\d+$/.test(ref)) return "";
  if (ref.length < 8 || ref.length > 4000) return "";
  if (!/[\n:]/.test(ref) && /bearer|api[_-]?key|\btoken\b|authorization|secret/i.test(ref)) return "";
  return ref;
}

export function jsonHoldMeta(detail: string) {
  const text = String(detail || "").trim();
  if (!text.startsWith("{")) return { category: "", code: "" };
  for (const candidate of [text, text.split("\n")[0]]) {
    try {
      const parsed = JSON.parse(candidate) as { category?: unknown; code?: unknown };
      return { category: String(parsed.category || ""), code: String(parsed.code || "") };
    } catch {
      /* The control marker sits on the next line. */
    }
  }
  return { category: "", code: "" };
}

function rakibText(detail: string) {
  return /rakib-pending|held-fulfilment|^rakib product |POST \/buy |Supplier accepted the order/im.test(detail || "");
}

/** Delivery already stored on the attempt. A numeric supplier order id is not delivery. */
export function savedRakibDelivery(row: { detail: string; providerOrderId: string }) {
  const held = heldFulfilment(row.detail);
  if (held) return held;
  const meta = jsonHoldMeta(row.detail);
  if (meta.category && meta.category !== "logs" && meta.category !== "vpn") return "";
  const identified = rakibText(row.detail) || meta.category === "logs" || meta.category === "vpn";
  if (!identified) return "";
  return credentialRef(row.providerOrderId || "") || credentialRef(meta.code);
}

export function rakibHoldKind(row: RakibHoldRow): RakibHoldKind {
  if (row.status !== "needs_review" && row.status !== "needs_reconcile" && row.status !== "started" && row.status !== "completed") return "ignore";
  const meta = jsonHoldMeta(row.detail || "");
  if (meta.category && meta.category !== "logs" && meta.category !== "vpn") return "ignore";
  const rakib = rakibText(row.detail || "") || meta.category === "logs" || meta.category === "vpn";
  const delivery = savedRakibDelivery(row);
  if (!rakib && !delivery) return "ignore";
  if (delivery) return "restore";
  if (/^\d+$/.test((row.providerOrderId || "").trim()) && rakib) return "missing";
  if (rakib) return "uncertain";
  return "ignore";
}

/** Wallet reconcile must not charge these rows before the saved delivery is attached. SMM and airtime JSON still reconcile. */
export function deferWalletReconcile(detail: string, providerOrderId: string) {
  return rakibHoldKind({ status: "needs_reconcile", detail, providerOrderId, amount: 1 }) !== "ignore";
}

/** Keep recovery markers out of the credential text. */
export function noteRakibDetail(detail: string, marker: string) {
  if (!marker || detail.includes(marker)) return detail.slice(0, 12000);
  const at = detail.indexOf(HELD_MARKER);
  const line = `\n${marker}`;
  const next = at < 0 ? `${detail}${line}` : `${detail.slice(0, at).trimEnd()}${line}${detail.slice(at)}`;
  return next.slice(0, 12000);
}
