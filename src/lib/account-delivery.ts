/** Labels for a delivered Logs or VPN account. Labels come from the listing format or from names the provider already returned. */

import { FACEBOOK_INFO_HEADING, FACEBOOK_INFO_NOTE, isFacebookAccount, parseFacebookAccounts } from "@/lib/facebook-account";

export type AccountField = { label: string; value: string };
export type AccountGuide = { heading: string; note: string; links: string[] };
export type AccountGap = { label: string; reason: "absent" | "unlabelled" };
export type ParsedAccount = { fields: AccountField[]; layout?: "facebook"; guide?: AccountGuide; gaps?: AccountGap[] };

const SINK = /cookie|url|link|token|session|extra|raw|2fa|recovery/i;

export function formatLabels(text: string): string[] {
  const flat = String(text || "").replace(/`/g, " ");
  const marked = flat.match(/account\s*format\s*[:\-–]?\s*([^\n]+)/i) || flat.match(/(?:^|\n|\.)\s*format\s*[:\-–]\s*([^\n]+)/i);
  if (marked) {
    const labels = labelsFrom(marked[1]);
    if (labels.length >= 2) return labels;
  }
  for (const line of flat.split(/\n/)) {
    if (!/\s:\s/.test(line) || line.includes("@") || line.length > 240) continue;
    const labels = labelsFrom(line.trim());
    if (labels.length >= 2) return labels;
  }
  return [];
}

export function parseAccountDelivery(raw: string, hint = ""): ParsedAccount[] {
  const text = String(raw || "").trim();
  if (!text) return [];
  if (isFacebookAccount(hint)) {
    const facebook = parseFacebookAccounts(text, hint);
    if (facebook.length) return facebook;
    return [{ fields: [], layout: "facebook", guide: { heading: FACEBOOK_INFO_HEADING, note: FACEBOOK_INFO_NOTE, links: [] }, gaps: [] }];
  }
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const parsed = fromJson(JSON.parse(text));
      if (parsed.length) return parsed;
    } catch {
      /* The stored text is not JSON. */
    }
  }
  const labels = formatLabels(hint);
  return groupAccounts(text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => fieldsForLine(line, labels)));
}

/** Customer and history views keep labelled fields. A credential line that cannot be split is shown whole, not dropped and not broken into invented fields. */
export function customerAccounts(accounts: ParsedAccount[]): ParsedAccount[] {
  return accounts.flatMap((account) => {
    const fields = account.fields.flatMap((field) => {
      if (!field.value) return [];
      if (field.label !== "Additional Information") return [field];
      if (technicalDelivery(field.value)) return [];
      return [{ label: "Account details", value: field.value }];
    });
    const gaps = account.gaps || [];
    if (!fields.length && !gaps.length) return [];
    return [{ ...account, fields }];
  });
}

function technicalDelivery(value: string) {
  const text = value.trim();
  if (!text) return true;
  if (text.startsWith("{") || text.startsWith("[") || text.startsWith("<")) return true;
  return /<!doctype|<html|stack trace/i.test(text);
}

/** Listing lines the parser needs. Quantity JSON stays. Admin notes and the rest of the listing do not. */
export function deliveryFormatHint(detail: string) {
  const text = String(detail || "");
  const trimmed = text.trim();
  if (!trimmed) return "";
  let quantity = "";
  let body = text;
  if (trimmed.startsWith("{")) {
    const newline = trimmed.indexOf("\n");
    const first = newline === -1 ? trimmed : trimmed.slice(0, newline);
    try {
      const parsed = JSON.parse(first) as { quantity?: unknown };
      const qty = Math.round(Number(parsed?.quantity) || 0);
      if (qty > 0) quantity = JSON.stringify({ quantity: qty });
      if (newline === -1) return quantity;
      body = trimmed.slice(newline + 1);
    } catch {
      body = text;
    }
  }
  const kept: string[] = [];
  let capture = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/\binternal\s+note\b|\badmin\s+note\b/i.test(line)) {
      capture = false;
      continue;
    }
    if (/\bstep\s+\d+\b|\bkey features\b|\bimportant notes\b/i.test(line)) {
      capture = false;
      continue;
    }
    if (/account\s*format/i.test(line) || /^format\s*[:\-–]/i.test(line)) {
      capture = true;
      kept.push(line);
      continue;
    }
    if (capture && /^or$/i.test(line)) {
      kept.push("OR");
      continue;
    }
    if (capture && formatLine(line)) {
      kept.push(line);
      continue;
    }
    if (capture) capture = false;
  }
  const format = kept.join("\n");
  return [quantity, format].filter(Boolean).join("\n");
}

export function hideSupplier(value: string, supplier = "") {
  let text = String(value || "");
  const names = [supplier, "AccsZone"].map((name) => name.trim()).filter((name) => name.length > 2);
  for (const name of names) text = text.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig"), "");
  return text.replace(/\s{2,}/g, " ").replace(/\s+([|·])/g, " $1").trim();
}

function groupAccounts(accounts: ParsedAccount[]) {
  const out: ParsedAccount[] = [];
  let bucket: AccountField[] | null = null;
  const flush = () => {
    if (bucket?.length) out.push({ fields: bucket });
    bucket = null;
  };
  for (const account of accounts) {
    const only = account.fields.length === 1 ? account.fields[0] : null;
    if (account.layout || !only || only.label === "Additional Information") {
      flush();
      out.push(account);
      continue;
    }
    if (!bucket) bucket = [only];
    else if (bucket.some((field) => field.label.toLowerCase() === only.label.toLowerCase())) {
      out.push({ fields: bucket });
      bucket = [only];
    } else bucket.push(only);
  }
  flush();
  return out;
}

function formatLine(line: string) {
  if (line.length > 240 || line.includes("@") || /^https?:/i.test(line)) return false;
  const parts = line.split(/\s:\s|:/).map((part) => part.trim()).filter(Boolean);
  return parts.length >= 2 && parts.every((part) => /[a-z]/i.test(part) && !part.includes("@") && part.length <= 40);
}

function labelsFrom(chunk: string) {
  const source = chunk.trim();
  const pieces = /\s:\s/.test(source) && !/^format\b/i.test(source)
    ? source.split(/\s:\s/)
    : source.replace(/^format\s*[:\-–]\s*/i, "").split(/\s:\s|:/);
  const labels: string[] = [];
  for (const piece of pieces) {
    const cut = piece.split(/[.\n]/)[0].replace(/^format\s*[:\-–]?\s*/i, "").trim();
    if (!labelName(cut)) break;
    labels.push(cut.replace(/\s+/g, " "));
  }
  return labels;
}

function labelName(label: string) {
  return label.length > 0 && label.length <= 40 && /[a-z]/i.test(label) && !label.includes("@") && !/^https?:/i.test(label) && label.split(/\s+/).length <= 6;
}

function fieldsForLine(line: string, labels: string[]): ParsedAccount {
  const named = labeledLine(line);
  if (named) return { fields: named };
  if (!labels.length || !line.includes(":")) return { fields: [{ label: "Additional Information", value: line }] };
  const parts = splitValues(line);
  if (parts.length === labels.length) return { fields: zip(labels, parts) };
  if (parts.length > labels.length && SINK.test(labels[labels.length - 1] || "")) {
    const head = parts.slice(0, labels.length - 1);
    const tail = parts.slice(labels.length - 1).join(":");
    return { fields: zip(labels, [...head, tail]) };
  }
  return { fields: [{ label: "Additional Information", value: line }] };
}

function zip(labels: string[], values: string[]) {
  return labels.map((label, index) => ({ label, value: values[index] || "" })).filter((field) => field.value);
}

function splitValues(line: string) {
  const raw = line.split(":");
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const current = raw[i] || "";
    const next = raw[i + 1] || "";
    if (/^\s*https?$/i.test(current) && next.trim().startsWith("//")) {
      out.push(`${current.trim()}:${next.trim()}`);
      i += 1;
    } else out.push(current.trim());
  }
  return out.filter((part, index) => part || index < out.length);
}

function labeledLine(line: string): AccountField[] | null {
  if (!/\s:\s|:/.test(line) || (line.match(/:/g) || []).length > 8) return null;
  const parts = line.split(/\s:\s/).map((part) => part.trim());
  if (parts.length < 2 || parts.length > 2) return null;
  const [label, value] = parts;
  if (!label || !value || !labelName(label) || label.includes("@")) return null;
  if (/^https?:\/\//i.test(label)) return null;
  return [{ label, value }];
}

function fromJson(value: unknown): ParsedAccount[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => {
      if (typeof item === "string") return fieldsForLine(item, []);
      return fromJson(item);
    });
  }
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.accounts)) return fromJson(record.accounts);
  const fields = Object.entries(record)
    .filter(([, item]) => item != null && (typeof item === "string" || typeof item === "number" || typeof item === "boolean"))
    .map(([key, item]) => ({ label: key.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim(), value: String(item).trim() }))
    .filter((field) => field.label && field.value);
  return fields.length ? [{ fields }] : [];
}
