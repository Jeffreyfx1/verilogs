import assert from "node:assert/strict";
import test from "node:test";
import { clientDiagnostic, isStaleModuleError, staleModuleCopy } from "./stale-module.ts";

test("Safari's MIME sentence and Chrome's dynamic import failure are the same stale module", () => {
  const safari = "'text/html' is not a valid JavaScript MIME type.";
  assert.equal(isStaleModuleError(safari), true);
  assert.equal(staleModuleCopy(safari), "This page was still on the previous version. Reloading it.");
  assert.equal(isStaleModuleError("Failed to fetch dynamically imported module: https://veri-logs.com/assets/numbers-old.js"), true);
  assert.equal(isStaleModuleError("Importing a module script failed."), true);
  assert.equal(isStaleModuleError("Only an admin can do that."), false);
  assert.equal(staleModuleCopy("Only an admin can do that."), "Only an admin can do that.");
});

test("a client report drops the query string and never keeps a password or token", () => {
  const mime = clientDiagnostic({
    kind: "stale-module",
    path: "/dashboard/numbers?service=whatsapp",
    detail: "'text/html' is not a valid JavaScript MIME type.",
  });
  assert.equal(mime.path, "/dashboard/numbers");
  assert.match(mime.detail, /MIME type/);
  const secret = clientDiagnostic({
    kind: "route-error",
    path: "/login?token=abc",
    detail: "password=hunter2 bearer sk-live cookie=vl_session",
  });
  assert.equal(secret.path, "/login");
  assert.equal(secret.detail, "redacted");
  assert.equal(secret.detail.includes("hunter2"), false);
});
