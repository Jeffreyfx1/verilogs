const CACHE = "verilogs-shell-v3";

function isAsset(url) {
  return url.pathname.startsWith("/assets/") || url.pathname === "/sw.js" || /\.(js|mjs|css|map|wasm|json|png|svg|webp|jpe?g|gif|ico|woff2?)$/i.test(url.pathname);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(["/", "/favicon.svg", "/icon-180.png", "/icon-192.png", "/icon-512.png"]).catch(() => undefined)).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/__grok") || url.pathname.startsWith("/api") || url.pathname.startsWith("/_server")) return;
  // A failed script must not be replaced with the cached HTML document. That is the MIME-type crash.
  if (isAsset(url) || req.destination === "script" || req.destination === "style" || req.destination === "worker") return;
  if (req.mode !== "navigate") return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && (res.headers.get("content-type") || "").includes("text/html")) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put("/", copy)).catch(() => undefined);
        }
        return res;
      })
      .catch(() => caches.match("/").then((hit) => hit || Response.error())),
  );
});
