const CACHE_NAME = "gigbook-pages-probe-shell-v6";
const scope = new URL(self.registration.scope);
const shell = ["index.html", "app.js", "reconciliation.js", "manifest.webmanifest"].map(
  (file) => new URL(file, scope).href,
);

self.addEventListener("install", (event) => {
  const requests = shell.map((asset) => new Request(asset, { cache: "reload" }));
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(requests)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== scope.origin) return;

  url.search = "";
  const asset = url.href === scope.href ? shell[0] : url.href;
  if (!shell.includes(asset)) return;

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(asset);
      return cached || fetch(asset);
    }),
  );
});
