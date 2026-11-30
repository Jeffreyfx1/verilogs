import assert from "node:assert/strict";
import test from "node:test";
import { readGetaTextAreaStock, readGetaTextPrices, resolveGetaTextStock } from "./import-source.ts";

test("live GetaText prices-info requires Auth and the public site still lists WhatsApp", async () => {
  const denied = await fetch("https://getatext.com/api/v1/prices-info", { headers: { Accept: "application/json" } });
  const deniedBody = await denied.text();
  assert.equal(denied.status, 403);
  assert.match(deniedBody, /Auth/i);
  const home = await fetch("https://getatext.com/", { headers: { Accept: "text/html" } });
  assert.equal(home.status, 200);
  const html = await home.text();
  const whatsapp = html.match(/data-name="WhatsApp"[^>]*data-price="([^"]+)"/);
  assert.ok(whatsapp, "GetaText public homepage did not list WhatsApp");
  assert.match(whatsapp?.[1] || "", /^\$\d+(?:\.\d+)?$/);
  const key = String(process.env.GETATEXT_API_KEY || "").trim();
  if (!key) {
    console.log(`live GetaText WhatsApp public price ${whatsapp?.[1]}; authenticated prices-info was not called because GETATEXT_API_KEY is unset`);
    return;
  }
  const listed = await fetch("https://getatext.com/api/v1/prices-info", { headers: { Auth: key, Accept: "application/json" } });
  assert.equal(listed.status, 200);
  const payload = await listed.json();
  const read = readGetaTextPrices(payload);
  assert.equal(read?.recognized, true);
  const row = read?.rows.find((item) => String(item.service).toLowerCase() === "whatsapp");
  assert.ok(row, "authenticated prices-info did not include whatsapp");
  assert.equal(row?.service, "whatsapp");
  assert.ok(Number(row?.cost) > 0);
  const stock = await fetch("https://getatext.com/api/v1/prices-info-stock", {
    method: "POST",
    headers: { Auth: key, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ service: "whatsapp" }),
  });
  if (stock.status === 503) {
    assert.ok(Number(row?.count) > 0 || row?.count === 0 || row?.count === -1);
    return;
  }
  assert.equal(stock.status, 200);
  const area = readGetaTextAreaStock(await stock.json());
  assert.ok(area);
  const resolved = resolveGetaTextStock(Number(row?.count), area?.count ?? null);
  if (area && area.count > 0) assert.ok(resolved > 0);
  console.log(`live GetaText whatsapp cost ${row?.cost} catalogue stock ${row?.count} area stock ${area?.count} resolved ${resolved}`);
});
