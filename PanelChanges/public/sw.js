'use strict';
// Keeps the app's screens available without signal, and shows notifications.
const CACHE = 'shell-2', KEEP = ['/app-192.png', '/bg-login.jpg', '/bg-reports.jpg', '/bg-tasks.jpg', '/bg-materials.jpg', '/bg-projects.jpg', '/sofia-sans-greek-wght-normal.woff2', '/sofia-sans-latin-wght-normal.woff2'];
const FILES = ['/', '/app.js', '/style.css', '/theme.css', ...KEEP]; // KEEP: pictures and letters, downloaded once; after changing one, change the name in CACHE
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(all => Promise.all(all.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !FILES.includes(u.pathname)) return;
  const online = () => fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(u.pathname, copy))); }
    return r;
  }).catch(async () => (await caches.match(u.pathname)) || Response.error());
  e.respondWith(KEEP.includes(u.pathname) ? caches.match(u.pathname).then(r => r || online()) : online());
});
self.addEventListener('push', e => {
  let m = {}; try { m = e.data.json(); } catch {}
  // a tag of its own keeps a notification beside the others; with the same tag the new one takes the place of the old
  e.waitUntil(self.registration.showNotification(m.title || 'SABO Panel Reports System', { body: m.body || '', icon: '/app-192.png', badge: '/app-192.png', tag: m.tag || m.to || 'info', renotify: !!m.tag || String(m.to).startsWith('c-'), data: m.to || '' }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))[0];
    if (open) { open.postMessage({ go: e.notification.data }); return open.focus(); }
    return self.clients.openWindow('/#' + e.notification.data);
  })());
});
