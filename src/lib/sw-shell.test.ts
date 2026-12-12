import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");

test("the shell worker never substitutes the cached document for a script", () => {
  assert.match(source, /verilogs-shell-v3/);
  assert.match(source, /destination === "script"/);
  assert.match(source, /isAsset\(url\)/);
  assert.equal(source.includes("caches.match(req)"), false);
  assert.equal(source.includes("verilogs-shell-v2"), false);
  const fetchAt = source.indexOf('addEventListener("fetch"');
  const assetAt = source.indexOf("isAsset(url)", fetchAt);
  const respondAt = source.indexOf("respondWith", fetchAt);
  assert.equal(assetAt > fetchAt && assetAt < respondAt, true);
});
