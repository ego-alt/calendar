// Opens the calendar from the device: the page and its static files are kept
// together, one cache per version, and served from there. What the page shows
// is read and kept by data.js.

const VERSION = '__VERSION__';   // the static files' version, filled in by routes/pwa.py
const SHELL = `calendar-shell-${VERSION}`;
const KEEP = [SHELL, 'calendar-data'];
const ROOT = new URL(self.registration.scope).pathname;   // ends in "/"
const VIEWS = ['', 'stats', 'search'];   // all the one page (shell.js opens the view)

self.addEventListener('install', (event) => {
    event.waitUntil(saveShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
    // Other apps on this address have caches of their own: only ours are cleared.
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.filter((k) => k.startsWith('calendar-') && !KEEP.includes(k)).map((k) => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);
    if (event.request.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith(ROOT)) return;
    const path = url.pathname.slice(ROOT.length);
    if (event.request.mode === 'navigate') {
        if (VIEWS.includes(path)) event.respondWith(page(event));
    } else if (path.startsWith('static/')) {
        event.respondWith(file(event));
    }
});

/** The page and every file it names, all or nothing. */
async function saveShell() {
    const response = await fetch(ROOT, { cache: 'no-cache' });
    const html = await response.clone().text();
    if (!html.includes('SIGNED_IN = true')) throw new Error('signed out');
    const cache = await caches.open(SHELL);
    const files = [...html.matchAll(/(?:href|src)="([^"]*\/static\/[^"]+)"/g)].map((m) => m[1]);
    await cache.addAll([...new Set(files)]);
    await cache.put(ROOT, response);
}

async function page(event) {
    const kept = await (await caches.open(SHELL)).match(ROOT);
    if (kept) return kept;
    event.waitUntil(saveShell().catch(() => {}));
    return fetch(event.request);
}

async function file(event) {
    const cache = await caches.open(SHELL);
    const kept = await cache.match(event.request);
    if (kept) return kept;
    const response = await fetch(event.request);
    if (response.ok) event.waitUntil(cache.put(event.request, response.clone()));
    return response;
}
