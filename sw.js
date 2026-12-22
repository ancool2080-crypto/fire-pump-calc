/* =====================================================================
 * sw.js  —  Service Worker
 * ---------------------------------------------------------------------
 * 方針
 *   完全オフライン動作が必須要件のため、全アセットを install 時に
 *   precache し、fetch は cache-first で応答する。
 *   計算はすべてローカルで完結しており、外部APIへの通信は一切行わない。
 *
 *   アセットを追加・変更したときは CACHE_VERSION を必ず上げること。
 * ===================================================================== */

const CACHE_VERSION = "fire-pump-calc-v10";

const PRECACHE = [
  "./",
  "./index.html",
  "./manifest.json",
  "./css/style.css",
  "./js/app.js",
  "./js/ui.js",
  "./js/calc.js",
  "./js/config.js",
  "./js/store.js",
  "./js/products.js",
  "./js/troubleshoot.js",
  "./js/standards.js",
  "./data/products.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    // 1件でも失敗すると install 全体が失敗するため個別に追加する
    await Promise.all(PRECACHE.map(async (url) => {
      try {
        await cache.add(new Request(url, { cache: "reload" }));
      } catch (e) {
        console.warn("[sw] precache failed:", url, e);
      }
    }));
    await self.skipWaiting();
  })());
});

// 同じドメイン(github.io)の別アプリもキャッシュを共有しているため、消すのは「fire-pump-calc-」で始まる自分の古いものだけ
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter((k) => k.startsWith("fire-pump-calc-") && k !== CACHE_VERSION).map((k) => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;

  // GET 以外と別オリジンは素通し（このアプリは外部通信を行わない）
  if (req.method !== "GET") return;
  if (new URL(req.url).origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cached = await caches.match(req, { ignoreSearch: true });
    if (cached) return cached;

    try {
      const res = await fetch(req);
      // 取得できたものは次回のためにキャッシュしておく
      if (res && res.status === 200 && res.type === "basic") {
        const cache = await caches.open(CACHE_VERSION);
        cache.put(req, res.clone());
      }
      return res;
    } catch (e) {
      // オフラインかつ未キャッシュ：ナビゲーションなら index.html を返す
      if (req.mode === "navigate") {
        const fallback = await caches.match("./index.html");
        if (fallback) return fallback;
      }
      throw e;
    }
  })());
});
