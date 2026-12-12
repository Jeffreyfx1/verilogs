/** A hashed script that comes back as HTML is what Safari reports as "'text/html' is not a valid JavaScript MIME type." */

const ASSET_EXT = /\.(?:js|mjs|css|map|wasm)$/i;

export function isAssetPath(pathname: string) {
  const path = pathname.split("?")[0] || "";
  return path.startsWith("/assets/") || path === "/sw.js" || ASSET_EXT.test(path);
}

export function assetContentType(pathname: string) {
  const path = pathname.split("?")[0] || "";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  if (path.endsWith(".wasm")) return "application/wasm";
  if (path.endsWith(".map")) return "application/json; charset=utf-8";
  return "text/javascript; charset=utf-8";
}

/** Replace an HTML document that was generated for a missing script or stylesheet. Real assets already have a script or style type. */
export function htmlServedForAsset(pathname: string, contentType: string | null) {
  if (!isAssetPath(pathname)) return false;
  return /text\/html/i.test(contentType || "");
}
