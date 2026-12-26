const VERSION = '3';
const CACHE = `mqtt-client-v${VERSION}`;
const absolute = path => new URL(path, self.registration.scope).href;
const SHELL = absolute('./index.html');
const VERSIONED_SHELL = absolute(`./index.html?v=${VERSION}`);
const ASSETS = [
  './app-v3.css', './app-v3.js', './manifest.json', './icon.svg',
  './icon-192.png', './icon-512.png', '/scripts/mqtt/mqtt.js?v=5.18.1'
].map(absolute);
const shellVersion = async response => {
  const html = await response.clone().text();
  return Number(html.match(/name="mqtt-app-version" content="(\d+)"/)?.[1] || 0);
};

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const shell = await fetch(VERSIONED_SHELL, { cache: 'reload' });
    // Never activate a cache with a different release's HTML during CDN rollout.
    if (!shell.ok || await shellVersion(shell) !== Number(VERSION)) throw Error('App shell version mismatch');
    const cache = await caches.open(CACHE);
    await cache.addAll(ASSETS.map(url => new Request(url, { cache: 'reload' })));
    await cache.put(SHELL, shell);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('mqtt-client-') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (event.request.mode === 'navigate' && url.href.startsWith(self.registration.scope)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        // Prefer a fresh shell; old cached versions must never pin a user indefinitely.
        const response = await fetch(event.request, { cache: 'no-store' });
        if (response.ok) {
          const version = await shellVersion(response);
          if (version === Number(VERSION)) await cache.put(SHELL, response.clone());
          // Newer HTML can load its own versioned assets and register its new
          // worker. Keep this release's verified offline shell until then.
          if (version >= Number(VERSION)) return response;
        }
        // The CDN may temporarily return an older version of the page.
        // Fall back to the complete shell that was verified at install time.
        return await cache.match(SHELL) || response;
      } catch {
        return await cache.match(SHELL) || Response.error();
      }
    })());
  } else if (ASSETS.includes(url.href)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      return await cache.match(event.request) || fetch(event.request);
    })());
  }
});
