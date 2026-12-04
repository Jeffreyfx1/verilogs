/** Compare the legacy JSON wallet with the SQL wallet. Does not move money. */

export type WalletClassification =
  | "match"
  | "cache_stale_json_behind"
  | "cache_stale_json_ahead"
  | "json_credit_not_in_ledger"
  | "ledger_mismatch"
  | "unseeded_json"
  | "seeded_from_json";

export type LedgerRow = { amount: number; note: string; ref: string };
export type JsonTxn = { amount: number; note: string };

export type WalletSnapshot = {
  jsonBalance: number;
  sqlBalance: number | null;
  ledgerSum: number;
  jsonTxnSum: number;
  unexplainedJsonCredit: number;
};

/** Positive JSON wallet rows that no ledger row already explains. Each ledger row is used once. */
export function unexplainedJsonCredits(txns: JsonTxn[], ledger: LedgerRow[]) {
  const used = new Set<number>();
  let unexplained = 0;
  for (const txn of txns) {
    const amount = Math.round(Number(txn.amount) || 0);
    if (amount === 0) continue;
    if (amount < 0) continue;
    const pay = /^Paystack · (\S+)/.exec(String(txn.note || ""));
    const note = String(txn.note || "");
    const idx = ledger.findIndex((row, index) => {
      if (used.has(index)) return false;
      if (Math.round(Number(row.amount) || 0) !== amount) return false;
      if (pay && row.ref === `paystack:${pay[1]}`) return true;
      if (note && row.note === note) return true;
      return false;
    });
    if (idx < 0) unexplained += amount;
    else used.add(idx);
  }
  return unexplained;
}

export function classifyWallet(input: WalletSnapshot): WalletClassification {
  const json = Math.round(Number(input.jsonBalance) || 0);
  const ledger = Math.round(Number(input.ledgerSum) || 0);
  const unexplained = Math.max(0, Math.round(Number(input.unexplainedJsonCredit) || 0));
  if (input.sqlBalance === null) return json === 0 && ledger === 0 ? "match" : "unseeded_json";
  const sql = Math.round(Number(input.sqlBalance) || 0);
  if (sql !== ledger) return "ledger_mismatch";
  if (json === sql) return "match";
  if (unexplained > 0 && json > sql) return "json_credit_not_in_ledger";
  return json < sql ? "cache_stale_json_behind" : "cache_stale_json_ahead";
}

/** Naira that might exist only in the legacy JSON wallet. Null when the SQL ledger itself does not balance, so the gap is unknown. */
export function possibleUnmigratedCredit(input: WalletSnapshot): number | null {
  if (input.sqlBalance === null) return Math.max(0, Math.round(Number(input.jsonBalance) || 0));
  if (Math.round(Number(input.sqlBalance) || 0) !== Math.round(Number(input.ledgerSum) || 0)) return null;
  const className = classifyWallet(input);
  if (className !== "json_credit_not_in_ledger" && className !== "unseeded_json") return 0;
  const gap = Math.max(0, Math.round(Number(input.jsonBalance) || 0) - Math.round(Number(input.sqlBalance) || 0));
  return Math.min(gap, Math.max(0, Math.round(Number(input.unexplainedJsonCredit) || 0)));
}

/** The JSON document may copy the SQL figure only when the ledger already explains SQL and no JSON credit is missing. */
export function jsonCacheMayFollowSql(classification: WalletClassification) {
  return classification === "cache_stale_json_behind" || classification === "cache_stale_json_ahead";
}
