// Service Worker: приложение запускается мгновенно и устанавливается как программа.
// Стратегия для своих файлов: «сначала кэш, и тут же обновляем из сети» — новая версия подхватывается при следующем запуске.
// Запросы к Firebase и Google (другие домены) не перехватываем.
const CACHE = "km-web-2";
const ASSETS = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "css/app.css",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/favicon-32.png",
  "js/app.js", "js/main.js", "js/config.js", "js/fb.js", "js/bus.js", "js/util.js", "js/users.js", "js/auth.js",
  "js/auth-view.js", "js/chats.js", "js/groups.js", "js/filecache.js", "js/files.js", "js/sound.js", "js/calls.js",
  "js/gcalls.js", "js/ui.js", "js/conversation.js", "js/dialogs.js", "js/callui.js", "js/notify.js",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true });
      const network = fetch(req)
        .then((resp) => {
          if (resp && resp.ok) cache.put(req, resp.clone());
          return resp;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
