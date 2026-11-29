import assert from "node:assert/strict";
import test from "node:test";
import { SUPPORT_CHAT, supportChatUrl } from "./support-link.ts";

test("customer support opens the Telegram chat and skips the old placeholder", () => {
  assert.equal(SUPPORT_CHAT, "https://t.me/Verilogs3254");
  assert.equal(supportChatUrl(""), SUPPORT_CHAT);
  assert.equal(supportChatUrl("https://t.me/verilogs"), SUPPORT_CHAT);
  assert.equal(supportChatUrl("https://t.me/Verilogs3254"), "https://t.me/Verilogs3254");
  assert.equal(supportChatUrl("https://t.me/CustomDesk"), "https://t.me/CustomDesk");
  assert.equal(supportChatUrl("https://evil.example/t.me/Verilogs3254"), SUPPORT_CHAT);
});
