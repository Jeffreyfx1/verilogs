import assert from "node:assert/strict";
import test from "node:test";
import { authLogLine, sessionCookieOptions, sessionCookieSecure } from "./session-cookie.ts";

const now = Date.parse("2026-12-12T12:00:00.000Z");

test("a remembered session sets both Max-Age and Expires and a session cookie sets neither", () => {
  const remembered = sessionCookieOptions(true, true, now);
  assert.equal(remembered.httpOnly, true);
  assert.equal(remembered.path, "/");
  assert.equal(remembered.sameSite, "lax");
  assert.equal(remembered.secure, true);
  assert.equal(remembered.maxAge, 60 * 60 * 24 * 30);
  assert.equal(remembered.expires?.toISOString(), "2027-01-11T12:00:00.000Z");
  const session = sessionCookieOptions(false, true, now);
  assert.equal("maxAge" in session, false);
  assert.equal("expires" in session, false);
  assert.equal(session.secure, true);
});

test("secure follows an https app url and ignores surrounding space and case", () => {
  assert.equal(sessionCookieSecure("https://veri-logs.com"), true);
  assert.equal(sessionCookieSecure("  HTTPS://veri-logs.com "), true);
  assert.equal(sessionCookieSecure("http://veri-logs.com"), false);
  assert.equal(sessionCookieSecure(""), false);
});

test("the login log line has no address, password or token", () => {
  const line = authLogLine({ result: "rejected", reason: "ada@example.com password=hunter2", cookie: "unset", secure: true, remember: true });
  assert.equal(line, "auth event=login result=rejected reason=rejected cookie=unset secure=1 remember=1");
  assert.equal(line.includes("ada@"), false);
  assert.equal(line.includes("hunter2"), false);
  const ok = authLogLine({ result: "ok", reason: "ok", cookie: "set", secure: true, remember: false });
  assert.equal(ok, "auth event=login result=ok reason=ok cookie=set secure=1 remember=0");
});
