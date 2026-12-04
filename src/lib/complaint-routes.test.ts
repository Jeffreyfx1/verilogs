import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");

function source(path: string) {
  return readFileSync(join(root, path), "utf8");
}

test("complaint conversations render through an outlet instead of staying on the list", () => {
  const adminLayout = source("src/routes/admin/complaints.tsx");
  const customerLayout = source("src/routes/dashboard/complaints.tsx");
  for (const layout of [adminLayout, customerLayout]) {
    assert.match(layout, /<Outlet\s*\/>/);
    assert.equal(layout.includes("Open a complaint"), false);
    assert.equal(layout.includes("Submit a complaint"), false);
  }
  const adminList = source("src/routes/admin/complaints.index.tsx");
  const customerList = source("src/routes/dashboard/complaints.index.tsx");
  assert.match(adminList, /to="\/admin\/complaints\/\$id"/);
  assert.match(customerList, /to="\/dashboard\/complaints\/\$id"/);
  assert.match(source("src/routes/admin/complaints.$id.tsx"), /Back to complaints/);
  assert.match(source("src/routes/dashboard/complaints.$id.tsx"), /Back to complaints/);
  assert.match(source("src/routes/admin/complaints.$id.tsx"), /ComplaintComposer/);
  assert.match(source("src/routes/dashboard/complaints.$id.tsx"), /ComplaintComposer/);
});
