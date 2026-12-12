import assert from "node:assert/strict";
import test from "node:test";
import { claimRevision, isSessionWrite, settleRevision } from "./session-flight.ts";

test("a login that overlapped a boot or tick is still adopted", () => {
  let rev = 0;
  const login = claimRevision(rev);
  rev = login.rev;
  const tick = claimRevision(rev);
  rev = tick.rev;
  const settled = settleRevision(rev, login.mine, isSessionWrite("login"));
  assert.equal(settled.adopt, true);
  assert.equal(settled.rev > tick.mine, true);
  const lateTick = settleRevision(settled.rev, tick.mine, false);
  assert.equal(lateTick.adopt, false);
  assert.equal(isSessionWrite("register"), true);
  assert.equal(isSessionWrite("completeGoogle"), true);
  assert.equal(isSessionWrite("buy"), false);
  assert.equal(isSessionWrite("tick"), false);
});

test("a purchase still waits its turn and does not discard a newer response", () => {
  let rev = 4;
  const buy = claimRevision(rev);
  rev = buy.rev;
  const alone = settleRevision(rev, buy.mine, false);
  assert.equal(alone.adopt, true);
  const newer = claimRevision(alone.rev);
  const stale = settleRevision(newer.rev, buy.mine, false);
  assert.equal(stale.adopt, false);
});
