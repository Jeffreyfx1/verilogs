export const SUPPORT_CHAT = "https://t.me/Verilogs3254";

/** Navbar support opens the Telegram chat. The old placeholder channel is not that chat. */
export function supportChatUrl(configured?: string) {
  const value = String(configured || "").trim();
  if (/^https:\/\/t\.me\/verilogs\/?$/i.test(value)) return SUPPORT_CHAT;
  if (/^https:\/\/t\.me\/[A-Za-z0-9_]{3,}\/?$/i.test(value)) return value;
  return SUPPORT_CHAT;
}
