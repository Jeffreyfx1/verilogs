import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("shop session calls keep the TanStack server cookie import", () => {
  const src = readFileSync(new URL("./shop-core.server.ts", import.meta.url), "utf8");
  assert.match(src, /import\s*\{[^}]*\bgetCookie\b[^}]*\}\s*from\s*"@tanstack\/react-start\/server"/);
  assert.match(src, /\bsetCookie\b/);
  assert.match(src, /\bdeleteCookie\b/);
  assert.match(src, /\bgetRequestUrl\b/);
  assert.match(src, /readFlutterwaveEnv/);
  assert.match(src, /session=skipped/);
  assert.match(src, /The catalogue is public/);
});
