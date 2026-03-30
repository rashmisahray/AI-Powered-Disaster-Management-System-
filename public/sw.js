const CACHE_NAME = 'sathiai-v2';

self.addEventListener('install', e => {
    self.skipWaiting();
});

self.addEventListener('activate', e => {
    e.waitUntil(
        caches.keys().then(keys =>
            Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
        )
    );
    self.clients.claim();
});

self.addEventListener('fetch', e => {
    if (e.request.method !== 'GET') return;
    const url = new URL(e.request.url);

    // Always fetch latest app shell in foreground usage.
    if (e.request.mode === 'navigate') {
        e.respondWith(
            fetch(e.request).catch(() => caches.match('/index.html'))
        );
        return;
    }

    // Do not cache third-party APIs/scripts to avoid stale runtime issues.
    const isThirdParty = url.origin !== self.location.origin;
    if (isThirdParty) {
        e.respondWith(fetch(e.request));
        return;
    }

    e.respondWith(
        fetch(e.request).then(res => {
            const clone = res.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(e.request, clone));
            return res;
        }).catch(() => caches.match(e.request))
    );
});
