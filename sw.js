/**
 * Delights Flow — Offline-First Silent Auto-Update Service Worker
 * - Same-origin App Shell (index.html, delights-theme.css, manifest.json, core.js, money.js, shop.js):
 *   Instant 0ms Cache-First response + atomic background diff check.
 *   Both initial installs and background updates commit ONLY when every shell asset
 *   downloads cleanly, preventing mixed old/new module versions on flaky connections.
 * - Other same-origin assets (e.g. Assets/*.png, shop.html): Network-First with RUNTIME_CACHE fallback.
 * - Static CDNs (Tailwind, Firebase SDK, Chart.js, Google Fonts): Strict Cache-First.
 * - Firebase Auth, Firestore & Google GIS APIs: Untouched (direct live network).
 */

const APP_CACHE = 'delights-flow-app';
const RUNTIME_CACHE = 'delights-flow-runtime';
const ACTIVE_CACHES = [APP_CACHE, RUNTIME_CACHE];

const SHELL_ASSETS = [
  './index.html',
  './delights-theme.css',
  './manifest.json',
  './core.js',
  './money.js',
  './shop.js'
];

const SHELL_URL_SET = new Set(
  SHELL_ASSETS.map((asset) => new URL(asset, self.location.href).href)
);

const SHELL_CHECK_COOLDOWN_MS = 10000;
const SHELL_CHECK_DELAY_MS = 500;
let lastShellCheckAt = 0;
let activeCheckPromise = null;

function isStaticCdn(url) {
  if (url.origin === 'https://www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) return true;
  if (url.origin === 'https://cdn.jsdelivr.net' && url.pathname.startsWith('/npm/chart.js@')) return true;
  if (url.origin === 'https://fonts.gstatic.com') return true;
  if (url.origin === 'https://cdn.tailwindcss.com') return true;
  if (url.origin === 'https://fonts.googleapis.com') return true;
  return false;
}

function normalizeShellUrl(rawUrl) {
  const url = new URL(rawUrl, self.location.href);
  if (url.pathname.endsWith('/')) {
    return new URL('./index.html', url.href).href;
  }
  return `${url.origin}${url.pathname}`;
}

async function toCacheable(res) {
  if (!res) return null;
  if (res.type === 'opaque') return res.clone();
  if (!res.ok) return null;
  if (!res.redirected) return res.clone();
  const buf = await res.clone().arrayBuffer();
  return new Response(buf, { status: res.status, statusText: res.statusText, headers: res.headers });
}

async function responsesDiffer(oldRes, newRes) {
  if (!oldRes) return true;
  const [a, b] = await Promise.all([oldRes.clone().arrayBuffer(), newRes.clone().arrayBuffer()]);
  if (a.byteLength !== b.byteLength) return true;
  const va = new Uint8Array(a);
  const vb = new Uint8Array(b);
  for (let i = 0; i < va.length; i++) {
    if (va[i] !== vb[i]) return true;
  }
  return false;
}

async function matchShell(req) {
  try {
    const cache = await caches.open(APP_CACHE);
    const normalized = normalizeShellUrl(req.url);
    if (SHELL_URL_SET.has(normalized)) {
      const hit = await cache.match(normalized);
      if (hit) return hit;
    }

    if (req.mode === 'navigate') {
      const indexUrl = new URL('./index.html', self.location.href).href;
      return await cache.match(indexUrl);
    }
  } catch {}
  return null;
}

async function notifyClientsUpdateReady() {
  try {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    list.forEach((client) => client.postMessage({ type: 'DF_UPDATE_READY' }));
  } catch {}
}

function scheduleShellCheck(delayMs = SHELL_CHECK_DELAY_MS, force = false) {
  const now = Date.now();
  if (activeCheckPromise) return activeCheckPromise;
  if (!force && now - lastShellCheckAt < SHELL_CHECK_COOLDOWN_MS) return Promise.resolve();
  lastShellCheckAt = now;

  activeCheckPromise = new Promise((resolve) => {
    setTimeout(async () => {
      try {
        const cache = await caches.open(APP_CACHE);
        let anyChanged = false;
        let allFetched = true;
        const freshEntries = [];

        await Promise.all(
          SHELL_ASSETS.map(async (asset) => {
            const resolved = new URL(asset, self.location.href).href;
            try {
              const res = await fetch(resolved, { cache: 'no-cache' });
              const clean = await toCacheable(res);
              if (!clean || res.type !== 'basic') {
                allFetched = false;
                return;
              }
              const prev = await cache.match(resolved);
              if (await responsesDiffer(prev, clean)) anyChanged = true;
              freshEntries.push([resolved, clean]);
            } catch {
              allFetched = false;
            }
          })
        );

        if (allFetched && anyChanged && freshEntries.length === SHELL_ASSETS.length) {
          await Promise.all(freshEntries.map(([url, res]) => cache.put(url, res)));
          await notifyClientsUpdateReady();
        }
      } catch {}
      activeCheckPromise = null;
      resolve();
    }, delayMs);
  });

  return activeCheckPromise;
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const freshEntries = [];

    await Promise.all(
      SHELL_ASSETS.map(async (asset) => {
        const resolved = new URL(asset, self.location.href).href;
        const res = await fetch(resolved, { cache: 'no-cache' });
        const clean = await toCacheable(res);
        if (!clean || res.type !== 'basic') {
          throw new Error(`Failed to fetch shell asset: ${asset}`);
        }
        freshEntries.push([resolved, clean]);
      })
    );

    if (freshEntries.length !== SHELL_ASSETS.length) {
      throw new Error('Incomplete App Shell bundle during install');
    }

    const cache = await caches.open(APP_CACHE);
    await Promise.all(freshEntries.map(([url, res]) => cache.put(url, res)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !ACTIVE_CACHES.includes(k)).map((k) => caches.delete(k))))
      .then(async () => {
        try {
          const cache = await caches.open(APP_CACHE);
          const keys = await cache.keys();
          await Promise.all(
            keys
              .filter((req) => !SHELL_URL_SET.has(req.url))
              .map((req) => cache.delete(req))
          );
        } catch {}
      })
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const type = event.data?.type;
  if (type === 'DF_SKIP_WAITING') {
    self.skipWaiting();
  } else if (type === 'DF_CHECK_UPDATES') {
    event.waitUntil(scheduleShellCheck(0, Boolean(event.data?.force)));
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === location.origin) {
    const cacheKey = normalizeShellUrl(req.url);
    const isShell = SHELL_URL_SET.has(cacheKey) || req.mode === 'navigate';

    if (isShell) {
      let resolveBg;
      const bgDone = new Promise((r) => { resolveBg = r; });
      event.waitUntil(bgDone);

      event.respondWith((async () => {
        try {
          const cached = await matchShell(req);
          if (cached) {
            scheduleShellCheck().finally(resolveBg);
            return cached;
          }

          const fetchTarget = SHELL_URL_SET.has(cacheKey)
            ? cacheKey
            : new URL('./index.html', self.location.href).href;
          const res = await fetch(fetchTarget, { cache: 'no-cache' });
          const clean = await toCacheable(res);
          if (clean && res.type === 'basic') {
            const cache = await caches.open(APP_CACHE);
            await cache.put(fetchTarget, clean.clone());
            resolveBg();
            return clean;
          }
          resolveBg();
          return res;
        } catch {
          resolveBg();
          return (await matchShell(req)) || new Response('Offline — reconnect once to load Delights Flow.', { status: 503 });
        }
      })());
      return;
    }

    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        const clean = await toCacheable(res);
        if (clean && res.type === 'basic') {
          const cache = await caches.open(RUNTIME_CACHE);
          await cache.put(req, clean.clone());
          return clean;
        }
        return res;
      } catch {
        const cache = await caches.open(RUNTIME_CACHE);
        return (await cache.match(req)) || new Response('', { status: 504 });
      }
    })());
    return;
  }

  if (!isStaticCdn(url)) return;

  const cacheKey = url.href;
  event.respondWith((async () => {
    try {
      const cache = await caches.open(RUNTIME_CACHE);
      const cached = (await cache.match(cacheKey)) || (await cache.match(req, { ignoreVary: true }));
      if (cached) return cached;

      const res = await fetch(req);
      const clean = await toCacheable(res);
      if (clean) {
        await cache.put(cacheKey, clean.clone());
        return clean;
      }
      return res;
    } catch {
      return new Response('', { status: 504 });
    }
  })());
});