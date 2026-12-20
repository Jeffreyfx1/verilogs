/** The Render account key wins. A stored provider key is used only when that env var is empty. */
export function getatextRequestKey(stored = "") {
  const env = String(process.env.GETATEXT_API_KEY || "").trim();
  return (env || String(stored || "").trim()).slice(0, 300);
}
