const MONTH = 60 * 60 * 24 * 30;
const AUTH_REASONS = new Set(["ok", "unknown", "google-only", "no-password", "bad-password", "session-failed"]);

/** Host-only session cookie. Expires is set with Max-Age because some mobile browsers ignore Max-Age alone. */
export function sessionCookieOptions(remember: boolean, secure: boolean, now = Date.now()) {
  const base = {
    httpOnly: true,
    path: "/",
    sameSite: "lax" as const,
    secure,
  };
  if (!remember) return base;
  return { ...base, maxAge: MONTH, expires: new Date(now + MONTH * 1000) };
}

export function sessionCookieSecure(appUrl: string) {
  return appUrl.trim().toLowerCase().startsWith("https://");
}

/** One line for the host log. Reasons are a fixed set so an email or token cannot land here. */
export function authLogLine(input: { result: "ok" | "rejected"; reason: string; cookie: "set" | "unset" | "failed"; secure: boolean; remember: boolean }) {
  const reason = AUTH_REASONS.has(input.reason) ? input.reason : "rejected";
  const cookie = input.cookie === "set" || input.cookie === "failed" ? input.cookie : "unset";
  return `auth event=login result=${input.result === "ok" ? "ok" : "rejected"} reason=${reason} cookie=${cookie} secure=${input.secure ? 1 : 0} remember=${input.remember ? 1 : 0}`;
}
