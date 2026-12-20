import assert from "node:assert/strict";
import test from "node:test";
import { getatextRequestKey } from "./getatext-key.ts";

test("GetaText uses the Render account key and does not invent one", () => {
  const previous = process.env.GETATEXT_API_KEY;
  delete process.env.GETATEXT_API_KEY;
  try {
    assert.equal(getatextRequestKey("stored-key"), "stored-key");
    assert.equal(getatextRequestKey(""), "");
    process.env.GETATEXT_API_KEY = " new-account ";
    assert.equal(getatextRequestKey("stored-key"), "new-account");
    assert.equal(getatextRequestKey(""), "new-account");
  } finally {
    if (previous == null) delete process.env.GETATEXT_API_KEY;
    else process.env.GETATEXT_API_KEY = previous;
  }
});
