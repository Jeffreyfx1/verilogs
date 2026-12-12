import assert from "node:assert/strict";
import test from "node:test";
import { assetContentType, htmlServedForAsset, isAssetPath } from "./asset-miss.ts";
import assetMiss from "../../server/middleware/asset-miss.ts";

test("a missing script is an asset path and a document route is not", () => {
  assert.equal(isAssetPath("/assets/numbers-CYsG8zOO.js"), true);
  assert.equal(isAssetPath("/assets/numbers-CYsG8zOO.js?v=1"), true);
  assert.equal(isAssetPath("/sw.js"), true);
  assert.equal(isAssetPath("/dashboard/numbers"), false);
  assert.equal(isAssetPath("/login"), false);
  assert.equal(assetContentType("/assets/app.css"), "text/css; charset=utf-8");
  assert.equal(assetContentType("/assets/numbers-CYsG8zOO.js"), "text/javascript; charset=utf-8");
});

test("html for a script is the Safari MIME failure and a real script is not", () => {
  assert.equal(htmlServedForAsset("/assets/numbers-old.js", "text/html; charset=utf-8"), true);
  assert.equal(htmlServedForAsset("/assets/numbers-CYsG8zOO.js", "text/javascript"), false);
  assert.equal(htmlServedForAsset("/dashboard/numbers", "text/html"), false);
});

test("the asset middleware replaces an HTML shell for a missing chunk and leaves a real script", async () => {
  const html = new Response("<!doctype html><title>VeriLogs</title>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  const missed = await assetMiss({ url: new URL("https://veri-logs.com/assets/does-not-exist-abc123.js"), req: { method: "GET" } }, async () => html);
  assert.equal(missed.status, 404);
  assert.match(missed.headers.get("content-type") || "", /text\/javascript/i);
  assert.equal(missed.headers.get("x-asset-miss"), "1");
  assert.equal(missed.headers.get("cache-control"), "no-store");
  assert.equal(await missed.text(), "");

  const script = new Response("export {}", { status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=31536000, immutable" } });
  const kept = await assetMiss({ url: new URL("https://veri-logs.com/assets/numbers-CYsG8zOO.js"), req: { method: "GET" } }, async () => script);
  assert.equal(kept.status, 200);
  assert.match(kept.headers.get("content-type") || "", /text\/javascript/i);
  assert.equal(await kept.text(), "export {}");
});

test("the service worker file is not cached as a document and is not HTML", async () => {
  const worker = new Response("const CACHE = 'verilogs-shell-v3';", { status: 200, headers: { "content-type": "text/javascript", "cache-control": "public, max-age=3600" } });
  const served = await assetMiss({ url: new URL("https://veri-logs.com/sw.js"), req: { method: "GET" } }, async () => worker);
  assert.equal(served.headers.get("cache-control"), "no-cache");
  assert.match(served.headers.get("content-type") || "", /text\/javascript/i);
});
