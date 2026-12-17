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
  const pub = src.slice(src.indexOf("export async function publicIntegrationStatus"), src.indexOf("export async function adminIntegrationStatus"));
  assert.equal(pub.includes("flutterwaveReason"), false);
  assert.equal(pub.includes("FLW_SECRET"), false);
  assert.match(pub, /customerCanFund/);
  const admin = src.slice(src.indexOf("export async function adminIntegrationStatus"), src.indexOf("function packFiveSim"));
  assert.match(admin, /role !== "admin"/);
  assert.match(admin, /Only an admin can view connection details/);
  const wallet = readFileSync(new URL("../routes/dashboard/wallet.tsx", import.meta.url), "utf8");
  assert.equal(wallet.includes("not connected"), false);
  assert.equal(wallet.includes("FLW_"), false);
  assert.match(wallet, /Wallet funding is temporarily unavailable/);
});
