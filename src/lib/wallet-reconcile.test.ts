import assert from "node:assert/strict";
import test from "node:test";
import { classifyWallet, jsonCacheMayFollowSql, possibleUnmigratedCredit, unexplainedJsonCredits } from "./wallet-reconcile.ts";

test("a Paystack JSON credit is explained by the ledger reference once", () => {
  const ledger = [{ amount: 5000, note: "Paystack · vl_one", ref: "paystack:vl_one" }];
  const txns = [
    { amount: 5000, note: "Paystack · vl_one" },
    { amount: 5000, note: "Paystack · vl_one" },
  ];
  assert.equal(unexplainedJsonCredits(txns, ledger), 5000);
});

test("an unrelated manual JSON credit is not treated as already in the ledger", () => {
  const ledger = [{ amount: 5000, note: "Paystack · vl_paid", ref: "paystack:vl_paid" }];
  const txns = [
    { amount: 5000, note: "Paystack · vl_paid" },
    { amount: 3000, note: "Opening balance" },
  ];
  assert.equal(unexplainedJsonCredits(txns, ledger), 3000);
  const snapshot = { jsonBalance: 8000, sqlBalance: 5000, ledgerSum: 5000, jsonTxnSum: 8000, unexplainedJsonCredit: 3000 };
  assert.equal(classifyWallet(snapshot), "json_credit_not_in_ledger");
  assert.equal(possibleUnmigratedCredit(snapshot), 3000);
  assert.equal(jsonCacheMayFollowSql(classifyWallet(snapshot)), false);
});

test("a higher JSON figure with no missing credit is a stale copy", () => {
  const snapshot = { jsonBalance: 8000, sqlBalance: 5000, ledgerSum: 5000, jsonTxnSum: 5000, unexplainedJsonCredit: 0 };
  assert.equal(classifyWallet(snapshot), "cache_stale_json_ahead");
  assert.equal(possibleUnmigratedCredit(snapshot), 0);
  assert.equal(jsonCacheMayFollowSql("cache_stale_json_ahead"), true);
});

test("a lower JSON figure is not missing money when the ledger matches SQL", () => {
  const snapshot = { jsonBalance: 2000, sqlBalance: 5000, ledgerSum: 5000, jsonTxnSum: 5000, unexplainedJsonCredit: 0 };
  assert.equal(classifyWallet(snapshot), "cache_stale_json_behind");
  assert.equal(possibleUnmigratedCredit(snapshot), 0);
});

test("a SQL balance that disagrees with its ledger is unknown, not a credit", () => {
  const snapshot = { jsonBalance: 8000, sqlBalance: 5000, ledgerSum: 4000, jsonTxnSum: 8000, unexplainedJsonCredit: 3000 };
  assert.equal(classifyWallet(snapshot), "ledger_mismatch");
  assert.equal(possibleUnmigratedCredit(snapshot), null);
  assert.equal(jsonCacheMayFollowSql("ledger_mismatch"), false);
});

test("JSON with no SQL row is unseeded and is not added to another balance", () => {
  const snapshot = { jsonBalance: 1500, sqlBalance: null, ledgerSum: 0, jsonTxnSum: 1500, unexplainedJsonCredit: 1500 };
  assert.equal(classifyWallet(snapshot), "unseeded_json");
  assert.equal(possibleUnmigratedCredit(snapshot), 1500);
});
