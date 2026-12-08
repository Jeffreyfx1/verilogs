/** Labels shared by the complaint pages. No database and no secrets. */

export const COMPLAINT_CATEGORIES = ["Order", "Wallet", "Number", "Payment", "Account", "Other"] as const;

export const COMPLAINT_STATUSES = ["new", "under_review", "awaiting_customer", "resolved"] as const;

export type ComplaintCategory = (typeof COMPLAINT_CATEGORIES)[number];
export type ComplaintStatus = (typeof COMPLAINT_STATUSES)[number];

export function isComplaintStatus(value: string): value is ComplaintStatus {
  return (COMPLAINT_STATUSES as readonly string[]).includes(value);
}

export function customerStatusLabel(status: string) {
  if (status === "new") return "New";
  if (status === "under_review") return "Awaiting admin";
  if (status === "awaiting_customer") return "Awaiting you";
  if (status === "resolved") return "Resolved";
  return "Pending";
}

export function adminStatusLabel(status: string) {
  if (status === "new") return "New";
  if (status === "under_review") return "Awaiting admin";
  if (status === "awaiting_customer") return "Awaiting customer";
  if (status === "resolved") return "Resolved";
  return status;
}

export function statusTone(status: string) {
  if (status === "resolved") return "bg-emerald-50 text-emerald-800";
  if (status === "awaiting_customer") return "bg-sky-50 text-sky-900";
  if (status === "under_review") return "bg-[#E5F2F8] text-[#174C70]";
  return "bg-amber-50 text-amber-900";
}

const PUBLIC_EVENT_NOTES = new Set(["Reply sent", "Customer sent a follow-up", "Status changed", "Reopened"]);

/** Customers only receive the fixed public status labels. Any other event note stays on the admin view. */
export function customerEventNote(note: string, admin: boolean) {
  const text = String(note || "");
  if (admin) return text;
  return PUBLIC_EVENT_NOTES.has(text) ? text : "";
}

export type ComplaintRow = {
  id: string;
  reference: string;
  userId: string;
  userName: string;
  userEmail: string;
  subject: string;
  category: string;
  body: string;
  orderRef: string;
  status: string;
  adminUnread: boolean;
  customerUnread: boolean;
  hasScreenshot: boolean;
  createdAt: string;
  updatedAt: string;
  lastReplyAt: string;
  adminReply: string;
};

export type ComplaintAttachment = {
  id: string;
  kind: "image" | "audio";
  mime: string;
  size: number;
  durationMs: number;
};

export type ComplaintMessage = {
  id: string;
  role: "customer" | "admin";
  body: string;
  internal: boolean;
  createdAt: string;
  attachments: ComplaintAttachment[];
};

export type ComplaintEvent = {
  id: string;
  fromStatus: string;
  toStatus: string;
  actorRole: string;
  note: string;
  createdAt: string;
};

export type ComplaintOrder = {
  id: string;
  title: string;
  status: string;
  amount: number;
  createdAt: string;
};

export type ComplaintDetail = {
  complaint: ComplaintRow;
  messages: ComplaintMessage[];
  events: ComplaintEvent[];
  order: ComplaintOrder | null;
  screenshot: string;
  phone: string;
};

export type ComplaintStats = {
  total: number;
  fresh: number;
  unread: number;
  pending: number;
  awaiting: number;
  resolved: number;
};

export type ComplaintListSearch = {
  q: string;
  status: string;
  category: string;
  sort: "newest" | "oldest";
  unread: "" | "1";
  page: number;
};

export function complaintListSearch(search: Record<string, unknown>): ComplaintListSearch {
  const statusRaw = typeof search.status === "string" ? search.status : "";
  const categoryRaw = typeof search.category === "string" ? search.category : "";
  const page = Math.round(Number(search.page) || 1);
  return {
    q: typeof search.q === "string" ? search.q.slice(0, 80) : "",
    status: isComplaintStatus(statusRaw) ? statusRaw : "",
    category: COMPLAINT_CATEGORIES.some((item) => item === categoryRaw) ? categoryRaw : "",
    sort: search.sort === "oldest" ? "oldest" : "newest",
    unread: search.unread === "1" || search.unread === 1 || search.unread === true ? "1" : "",
    page: Number.isFinite(page) ? Math.max(1, Math.min(200, page)) : 1,
  };
}
