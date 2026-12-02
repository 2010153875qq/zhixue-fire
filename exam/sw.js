/* 旧的 /exam/ 缓存不再拦截页面，避免把人留在过期练习页。 */
self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(
  caches.keys()
    .then(keys => Promise.all(keys.filter(key => key.startsWith("fire-exam-")).map(key => caches.delete(key))))
    .then(() => self.clients.claim())
));
