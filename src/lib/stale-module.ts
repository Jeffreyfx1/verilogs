/** Safari's wording for a module whose URL returned HTML. Chrome uses the other phrases. */
const STALE_MODULE = /Importing a module script failed|Failed to fetch dynamically imported module|error loading dynamically imported module|is not a valid JavaScript MIME type|MIME type of ["']text\/html/i;

export function isStaleModuleError(message: string) {
  return STALE_MODULE.test(message);
}

export function staleModuleCopy(message: string) {
  return isStaleModuleError(message) ? "This page was still on the previous version. Reloading it." : message;
}

/** Keep a client report free of passwords, cookies and tokens. */
export function clientDiagnostic(input: { kind: string; path: string; detail: string }) {
  const detail = input.detail.replace(/\s+/g, " ").replace(/bearer\s+\S+/gi, "bearer").replace(/password[=:]\s*\S+/gi, "password").trim().slice(0, 180);
  const path = input.path.split("?")[0]?.slice(0, 120) || "/";
  const kind = input.kind.replace(/[^a-z-]/gi, "").slice(0, 40) || "client";
  if (/password|cookie|token|authorization|secret/i.test(detail) && !/mime|module|javascript/i.test(detail)) {
    return { kind, path, detail: "redacted" };
  }
  return { kind, path, detail };
}
