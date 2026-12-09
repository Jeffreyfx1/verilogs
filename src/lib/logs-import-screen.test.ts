import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const loader = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "react-tsx-loader.mjs")).href;

function source(path: string) {
  return readFileSync(join(root, path), "utf8");
}

test("Logs Import is the only admin import section that mounts the logs providers", () => {
  const page = source("src/routes/admin/import.tsx");
  const cards = source("src/lib/import-source.ts");
  assert.match(cards, /title: "Logs import"/);
  assert.match(cards, /kind: "random"/);
  assert.match(page, /kind === "random" \? <LogsApiAdmin \/> : null/);
  assert.equal(page.split("<LogsApiAdmin").length, 2);
  const screen = source("src/components/logs-api-admin.tsx");
  assert.match(screen, /const \[logoUrl, setLogoUrl\] = useState\(""\)/);
  assert.match(screen, /value=\{logoUrl\}/);
  assert.match(screen, /VPN and TextPlus only/);
  assert.match(screen, /placeholder="AccsZone"/);
  assert.match(screen, /Fill RakibSocials/);
});

test("selecting Logs Import renders the provider form instead of throwing logoUrl", async () => {
  await register(loader);
  const React = await import("react");
  Object.assign(globalThis, { React });
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { LogsApiAdmin, LogsPreview } = await import("../components/logs-api-admin.tsx");
  const { logoSlot } = await import("./logs-map.ts");
  const open = renderToStaticMarkup(React.createElement(LogsApiAdmin));
  assert.match(open, /Logs API providers/);
  assert.match(open, /Manual logo override/);
  assert.match(open, /HTTPS logo URL/);
  assert.match(open, /Save logo/);
  assert.match(open, /Add provider/);
  assert.match(open, /AccsZone/);
  assert.match(open, /Fill RakibSocials/);
  assert.equal(open.includes("Can't find variable"), false);
  assert.equal(open.includes("Something went wrong"), false);
  assert.equal(open.includes("logoUrl"), false);

  const accs = "https://accszone.com/uploads/accs.png";
  const rakib = "https://rakibsocials.com/uploads/vpn.png";
  const preview = renderToStaticMarkup(React.createElement(LogsPreview, {
    rows: [
      { name: "Facebook aged", description: "AccsZone listing", imageUrl: accs, category: "Facebook", subcategory: "Accounts", price: 4 },
      { name: "Proton 30 Days", description: "VPN listing", imageUrl: rakib, category: "VPN", subcategory: "", price: 2500 },
      { name: "No artwork", description: "", imageUrl: "", category: "", subcategory: "", price: 1 },
      { name: "Broken artwork", description: "", imageUrl: "http://cdn.example.com/plain.png", category: "VPN", subcategory: "", price: 2 },
    ],
  }));
  assert.match(preview, new RegExp(`src="${accs}"`));
  assert.match(preview, new RegExp(`src="${rakib}"`));
  assert.match(preview, /Facebook aged/);
  assert.match(preview, /Proton 30 Days/);
  assert.equal(preview.split("No logo").length - 1, 2);
  const empty = renderToStaticMarkup(React.createElement(LogsPreview, { rows: [] }));
  assert.equal(empty, "");
  assert.equal(logoSlot(accs, accs), "");
});
