/* Jeremina service worker: 화면 파일과 폰트·SDK만 캐시. 데이터(Firestore, 로그인, 환율) 요청은 그대로 통과. */
const CACHE = 'jeremina-v38';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-192.png?v=4', './apple-touch-icon.png?v=4'];
const STATIC_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'www.gstatic.com', 'cdn.jsdelivr.net'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('jeremina-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === location.origin;
  if (same && !url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;
  if (!same && !STATIC_HOSTS.includes(url.hostname)) return;
  if (!same && url.hostname === 'www.gstatic.com' && !url.pathname.startsWith('/firebasejs/')) return;
  if (same && url.search.includes('_=')) return; /* 새 버전 확인 요청은 항상 네트워크로 */
  if (req.mode === 'navigate' || (same && (url.pathname.endsWith('/') || url.pathname.endsWith('.html')))) {
    const key = url.origin + url.pathname.replace(/index\.html$/, '');
    e.respondWith(fetch(req).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(key, c)); return r; })
      .catch(() => caches.match(key).then(h => h || caches.match('./'))));
    return;
  }
  e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => { if (r.ok || r.type === 'opaque') { const c = r.clone(); caches.open(CACHE).then(x => x.put(req, c)); } return r; })));
});

/* Push notifications (sent by the GitHub Actions job through FCM as data messages) */
self.addEventListener('push', e => {
  let p = {}; try { p = e.data ? e.data.json() : {}; } catch (x) { p = { data: { body: e.data && e.data.text() } }; }
  const d = p.data || p.notification || {};
  const title = d.title || 'Jeremina', body = d.body || '';
  /* Keep ONE notification on screen: fold any still showing into it.
     (Android groups 2+ under the browser's own icon, which hides our heart.) */
  e.waitUntil(self.registration.getNotifications().then(list => {
    let prev = [];
    list.forEach(n => { prev = prev.concat((n.data && n.data.items) || [{ t: n.title, b: n.body }]); n.close(); });
    const tag = d.tag || '';
    /* drop what this notice replaces: the same notice again, and last night's "Tomorrow" once this morning's "Today" arrives */
    prev = prev.filter(i => !(tag && i.g === tag) && !(tag.startsWith('am:') && String(i.g || '').startsWith('pm:')) && !(tag.startsWith('am:') && /^\S+ Tomorrow/.test(i.t || '')));
    const items = [{ t: title, b: body, g: tag }].concat(prev).slice(0, 8);
    const one = items.length === 1;
    /* readable stack: each notice gets its title line; short details go on the same line, longer ones below, indented */
    const block = i => {
      const b = String(i.b || '').trim();
      if (!b) return i.t;
      if (b.indexOf('\n') < 0 && b.length <= 22) return i.t + '  ·  ' + b;
      return i.t + '\n' + b.split('\n').map(l => '      ' + l).join('\n');
    };
    return self.registration.showNotification(one ? title : '💛 ' + items.length + ' updates', {
      body: one ? body : items.map(block).join('\n\n'),
      tag: 'jm', renotify: true,
      icon: 'icon-192.png?v=4', badge: 'badge-96.png', data: { url: d.url || './', items }
    });
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    for (const w of ws) if (w.url.startsWith(self.registration.scope) && 'focus' in w) return w.focus();
    return clients.openWindow(url);
  }));
});
