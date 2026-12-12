/** Missing hashed files must not fall through to the HTML app shell. */
import { assetContentType, htmlServedForAsset } from "../../src/lib/asset-miss.ts";

interface AssetEvent {
  url: URL;
  req: { method?: string };
}

export default async function assetMiss(event: AssetEvent, next: () => unknown | Promise<unknown>) {
  const method = String(event.req.method || "GET").toUpperCase();
  const path = event.url.pathname;
  const result = await next();
  if (!(result instanceof Response)) return result;
  if ((method === "GET" || method === "HEAD") && htmlServedForAsset(path, result.headers.get("content-type"))) {
    console.error(`asset miss path=${path.slice(0, 160)} status=${result.status} content-type=text/html replaced=1`);
    return new Response(method === "HEAD" ? null : "", {
      status: 404,
      headers: {
        "content-type": assetContentType(path),
        "cache-control": "no-store",
        "x-asset-miss": "1",
      },
    });
  }
  if (path === "/sw.js") {
    const headers = new Headers(result.headers);
    headers.set("cache-control", "no-cache");
    return new Response(result.body, { status: result.status, statusText: result.statusText, headers });
  }
  return result;
}
