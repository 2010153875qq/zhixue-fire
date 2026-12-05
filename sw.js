const CACHE = "zhixue-fire-20261205-3";
const ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./assets/app.css",
  "./assets/app.js",
  "./assets/logic.js",
  "./assets/mascot.svg",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/icon-maskable-512.png",
  "./assets/apple-touch-icon.png",
  "./data/bank.json"
];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

function isAppNavigation(url) {
  return url.origin === self.location.origin && (url.pathname === "/" || url.pathname.endsWith("/zhixue-fire/") || url.pathname.endsWith("/zhixue-fire/index.html") || url.pathname.endsWith("/index.html") && url.pathname.includes("zhixue-fire"));
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;
  if (path.includes("/exam/") || path.includes("/study/") || path.includes("/liuzhipeng/") || path.includes("/videos/")) return;
  const tracked = ASSETS.some(asset => path.endsWith(asset.replace("./", "/")) || path.endsWith(asset.slice(1)));
  const navigation = request.mode === "navigate" && (path.endsWith("/zhixue-fire/") || path.endsWith("/zhixue-fire/index.html") || path === "/");
  if (!tracked && !navigation) return;
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response && response.ok) {
        const cache = await caches.open(CACHE);
        cache.put(request, response.clone());
      }
      return response;
    } catch (error) {
      const cached = await caches.match(request) || (navigation ? await caches.match("./index.html") : null);
      if (cached) return cached;
      throw error;
    }
  })());
});
