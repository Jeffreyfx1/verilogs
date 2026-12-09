import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const stubs = new Map([
  ["sonner", `export const toast = { error() {}, success() {} };`],
  ["@/components/ui", `
    const createElement = (...args) => globalThis.React.createElement(...args);
    export function Field({ label, hint, children }) {
      return createElement("label", null, createElement("span", null, label), children, hint ? createElement("span", null, hint) : null);
    }
    export function Button({ children, onClick, type = "button" }) {
      return createElement("button", { type, onClick }, children);
    }
    export const inputClass = "input";
  `],
  ["@/lib/shop-fns", `
    const ok = async () => ({ error: null, rows: [], missing: 0, categories: [], updated: 0, removed: 0, imported: 0, ok: true, count: 0, detail: "" });
    export const logProviders = async () => [];
    export const rakibPurchaseReport = async () => [];
    export const previewLogProvider = ok;
    export const refreshLogos = ok;
    export const removeLogProvider = ok;
    export const runLogImport = ok;
    export const saveLogProvider = ok;
    export const saveProductLogo = ok;
    export const testLogProvider = ok;
  `],
]);

export async function resolve(specifier, context, nextResolve) {
  const source = stubs.get(specifier);
  if (source) return { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true };
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (!url.endsWith(".tsx")) return nextLoad(url, context);
  const source = readFileSync(fileURLToPath(url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: fileURLToPath(url),
  }).outputText;
  return { format: "module", source: output, shortCircuit: true };
}
