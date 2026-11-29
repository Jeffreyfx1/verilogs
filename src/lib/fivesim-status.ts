export function mapFiveSimStatus(status: string, hasSms = false): "waiting" | "received" | "completed" | "refunded" | "unknown" {
  const value = status.trim().toUpperCase();
  if (value === "FINISHED") return "completed";
  if (value === "CANCELED" || value === "CANCELLED" || value === "TIMEOUT" || value === "EXPIRED" || value === "BANNED") return "refunded";
  if (value === "RECEIVED") return hasSms ? "received" : "waiting";
  if (value === "PENDING" || !value) return "waiting";
  return "unknown";
}

/** Cancel is allowed only while FiveSim has not delivered an SMS. */
export function fiveSimCancelDecision(status: string, hasSms = false): "cancel" | "already_done" | "already_canceled" | "unknown" {
  if (!status.trim()) return "unknown";
  const next = mapFiveSimStatus(status, hasSms);
  if (next === "completed" || next === "received") return "already_done";
  if (next === "refunded") return "already_canceled";
  if (next === "waiting") return "cancel";
  return "unknown";
}

/** A close is refundable only after FiveSim names a terminal failure. FINISHED is never refunded. */
export function fiveSimRefundDecision(localStatus: string, providerStatus: string): "refund_expired" | "refund_cancelled" | "complete" | "keep" | "ambiguous" | "skip" {
  if (localStatus === "refunded") return "skip";
  if (localStatus === "completed") return "complete";
  const value = providerStatus.trim().toUpperCase();
  if (value === "FINISHED") return "complete";
  if (value === "TIMEOUT" || value === "EXPIRED") return "refund_expired";
  if (value === "CANCELED" || value === "CANCELLED" || value === "BANNED") return "refund_cancelled";
  if (value === "PENDING" || value === "RECEIVED") return "keep";
  return "ambiguous";
}