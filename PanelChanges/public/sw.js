'use strict';
// Keeps the app's screens available without signal, and shows notifications.
const CACHE = 'shell-1', FILES = ['/', '/app.js', '/style.css', '/icon-192.png'];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); });
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !FILES.includes(u.pathname)) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(u.pathname, copy))); }
    return r;
  }).catch(async () => (await caches.match(u.pathname)) || Response.error()));
});
self.addEventListener('push', e => {
  let m = {}; try { m = e.data.json(); } catch {}
  // a tag of its own keeps a notification beside the others; with the same tag the new one takes the place of the old
  e.waitUntil(self.registration.showNotification(m.title || 'SABO Panel Reports System', { body: m.body || '', icon: '/icon-192.png', badge: '/icon-192.png', tag: m.tag || m.to || 'info', renotify: !!m.tag || String(m.to).startsWith('c-'), data: m.to || '' }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))[0];
    if (open) { open.postMessage({ go: e.notification.data }); return open.focus(); }
    return self.clients.openWindow('/#' + e.notification.data);
  })());
});
