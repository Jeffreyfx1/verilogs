import assert from "node:assert/strict";
import test from "node:test";
import { fiveSimCancelDecision, fiveSimRefundDecision, mapFiveSimStatus } from "./fivesim-status.ts";

test("FiveSim RECEIVED without an SMS is still waiting", () => {
  assert.equal(mapFiveSimStatus("PENDING"), "waiting");
  assert.equal(mapFiveSimStatus("RECEIVED"), "waiting");
  assert.equal(mapFiveSimStatus("RECEIVED", true), "received");
  assert.equal(mapFiveSimStatus("FINISHED"), "completed");
  assert.equal(mapFiveSimStatus("CANCELED"), "refunded");
  assert.equal(mapFiveSimStatus("TIMEOUT"), "refunded");
  assert.equal(mapFiveSimStatus("EXPIRED"), "refunded");
  assert.equal(mapFiveSimStatus("BANNED"), "refunded");
  assert.equal(mapFiveSimStatus("NOPE"), "unknown");
});

test("cancel is allowed until an SMS arrives", () => {
  assert.equal(fiveSimCancelDecision("FINISHED"), "already_done");
  assert.equal(fiveSimCancelDecision("RECEIVED"), "cancel");
  assert.equal(fiveSimCancelDecision("RECEIVED", true), "already_done");
  assert.equal(fiveSimCancelDecision("PENDING"), "cancel");
  assert.equal(fiveSimCancelDecision(""), "unknown");
  assert.equal(fiveSimCancelDecision("CANCELED"), "already_canceled");
  assert.equal(fiveSimCancelDecision("TIMEOUT"), "already_canceled");
});

test("a completed FiveSim order is never refunded and an unknown status is not a refund", () => {
  assert.equal(fiveSimRefundDecision("completed", "TIMEOUT"), "complete");
  assert.equal(fiveSimRefundDecision("waiting", "FINISHED"), "complete");
  assert.equal(fiveSimRefundDecision("waiting", "TIMEOUT"), "refund_expired");
  assert.equal(fiveSimRefundDecision("waiting", "EXPIRED"), "refund_expired");
  assert.equal(fiveSimRefundDecision("waiting", "CANCELED"), "refund_cancelled");
  assert.equal(fiveSimRefundDecision("waiting", "PENDING"), "keep");
  assert.equal(fiveSimRefundDecision("waiting", ""), "ambiguous");
  assert.equal(fiveSimRefundDecision("waiting", "NOPE"), "ambiguous");
  assert.equal(fiveSimRefundDecision("refunded", "TIMEOUT"), "skip");
});
