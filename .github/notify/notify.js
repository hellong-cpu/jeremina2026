/* Jeremina push sender — run by GitHub Actions every ~5 minutes.
   Logs only counts, never names, titles or tokens (this repo is public). */
'use strict';
const L = require('./logic.js');
const APP_URL = 'https://hellong-cpu.github.io/jeremina2026/';

async function main() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) { console.log('Secret FIREBASE_SERVICE_ACCOUNT is not set — nothing to do.'); return; }
  let cred; try { cred = JSON.parse(raw); } catch (e) { console.log('Secret is not valid JSON.'); process.exitCode = 1; return; }
  const admin = require('firebase-admin');
  admin.initializeApp({ credential: admin.credential.cert(cred) });
  const db = admin.firestore(), FV = admin.firestore.FieldValue;
  const now = Date.now(), J = L.jp(now);
  const stats = { spaces: 0, changed: 0, sent: 0, failed: 0, removed: 0 };

  const spaces = await db.collection('spaces').get();
  const TEST = process.argv.includes('--test');
  if (process.argv.includes('--diag') || TEST) { /* --diag: check devices without delivering. --test: send a test notice to every device */
    for (const sd of spaces.docs) {
      const sp = sd.data() || {}; if (!Array.isArray(sp.members) || sp.members.length < 2) continue;
      for (let i = 0; i < sp.members.length; i++) {
        if (process.env.ONLY_MEMBER && String(i + 1) !== process.env.ONLY_MEMBER) continue;
        const p = await db.collection('users').doc(sp.members[i]).collection('meta').doc('push').get();
        const P = p.exists ? p.data() : {}, toks = Object.entries(P.tokens || {});
        const off = Object.entries(L.prefsOf(P)).filter(([, v]) => v === false).map(([k]) => k);
        const dead = Object.values(P.dead || {}).map(t => new Date(+t).toISOString().slice(0, 16)).sort();
        if (dead.length) console.log(`member #${i + 1}: devices marked broken at: ${dead.slice(-6).join(', ')} (total ${dead.length})`);
        console.log(`member #${i + 1}: ${toks.length} device(s) [${toks.map(([, v]) => (v && v.ua) || '?').join(', ')}], turned off: ${off.join(', ') || 'none'}`);
        if (toks.length) {
          const r = await admin.messaging().sendEach(toks.map(([, v]) => ({ token: v.t, data: TEST ? { title: '💛 Test from Jeremina', body: 'If you can read this, notifications work on this phone.', tag: 'test', url: APP_URL } : { title: 'x' }, webpush: { headers: { Urgency: 'high', TTL: '3600' } } })), !TEST);
          if (TEST) { const d = {}; r.responses.forEach((x, j) => { const c = x.error && x.error.code; if (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token') { d['tokens.' + toks[j][0]] = admin.firestore.FieldValue.delete(); d['dead.' + toks[j][0]] = Date.now(); } }); if (Object.keys(d).length) { await p.ref.update(d); console.log('  removed broken device(s); the app will re-register on next open'); } }
          r.responses.forEach((x, j) => console.log(`  device ${j + 1} (${toks[j][1].ua || '?'}, app v${toks[j][1].v || '?'}, registered ${new Date(toks[j][1].since || toks[j][1].at || 0).toISOString().slice(0, 16)}, refreshed ${new Date(toks[j][1].at || 0).toISOString().slice(0, 16)}, via ${toks[j][1].how || '?'}, storage kept: ${toks[j][1].keep ? 'yes' : 'no'}): ${x.success ? 'OK' : (x.error && x.error.code)}`));
        }
      }
    }
    return;
  }
  for (const sd of spaces.docs) {
    const space = sd.data() || {}, sid = sd.id;
    if (!Array.isArray(space.members) || !space.members.length) continue;
    stats.spaces++;
    const stRef = db.collection('pushState').doc(sid);
    const stSnap = await stRef.get();
    const first = !stSnap.exists;
    const st = first ? { known: {}, ev: {}, sent: {}, last: now, fullDay: '' } : stSnap.data();
    st.known = st.known || {}; st.ev = st.ev || {}; st.sent = L.prune(st.sent, now);
    const col = c => sd.ref.collection(c);

    /* Full read once a day (first run after 8 AM Japan time), or the very first time */
    const full = first || (st.fullDay !== J.day && J.h >= 8);
    const docs = {}; let todosAll = null;
    if (full) {
      for (const c of L.COLS) docs[c] = (await col(c).get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
      todosAll = docs.todos;
      st.ev = {}; docs.events.forEach(e => { if (!e.deleted) st.ev[e.id] = L.evLite(e); });
      st.fullDay = J.day;
    } else {
      const since = (st.last || now) - 10 * 60e3; /* overlap covers phone clocks a bit off */
      for (const c of L.COLS) docs[c] = (await col(c).where('upd', '>', since).get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
      docs.events.forEach(e => { if (e.deleted) delete st.ev[e.id]; else st.ev[e.id] = L.evLite(e); });
    }
    stats.changed += L.COLS.reduce((n, c) => n + docs[c].length, 0);

    let msgs = [];
    if (first) { /* learn what exists; don't announce old things */
      for (const c of L.COLS) { st.known[c] = {}; docs[c].forEach(x => { if (!x.deleted) st.known[c][x.id] = L.sig(c, x); }); }
    } else {
      msgs = L.diffChanges(space, st.known, docs, now - 24 * 3600e3);
    }

    /* Reminders */
    const needTodos = J.h >= 8 && J.h < 11 && !st.sent['am:' + J.day];
    if (needTodos && !todosAll) todosAll = (await col('todos').get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
    if (J.h >= 21 && !st.sent['pm:' + J.day] && !full) { /* fresh copy of events before the evening reminder */
      st.ev = {}; (await col('events').get()).docs.forEach(d => { const e = d.data(); if (!e.deleted) st.ev[d.id] = L.evLite(Object.assign({ id: d.id }, e)); });
    }
    const R = L.reminders(space, st.ev, todosAll, st.sent, now);
    for (const m of R.msgs) if (m.check) { /* make sure the event wasn't deleted */
      const ok = (await col('events').doc(m.check).get()).exists;
      if (!ok) { delete st.ev[m.check]; m.skip = true; }
    }
    msgs = msgs.concat(R.msgs.filter(m => !m.skip));
    R.keys.forEach(k => { st.sent[k] = now; });

    /* Who wants what */
    const push = {};
    for (const u of new Set(msgs.map(m => m.to))) {
      const p = await db.collection('users').doc(u).collection('meta').doc('push').get();
      push[u] = p.exists ? p.data() : null;
    }
    msgs = msgs.filter(m => { const P = push[m.to]; return P && P.tokens && Object.keys(P.tokens).length && L.prefsOf(P)[m.pref] !== false; });
    msgs = L.bundle(msgs, space);

    for (const m of msgs) {
      const toks = Object.entries(push[m.to].tokens || {}).filter(([, v]) => v && v.t);
      if (!toks.length) continue;
      const res = await admin.messaging().sendEach(toks.map(([, v]) => ({
        token: v.t,
        data: { title: m.title, body: m.body || '', tag: m.tag || '', url: APP_URL },
        webpush: { headers: { Urgency: 'high', TTL: '43200' } }
      })));
      const dead = {};
      res.responses.forEach((r, i) => {
        if (r.success) { stats.sent++; return; }
        stats.failed++;
        const code = r.error && r.error.code;
        const tk = toks[i][1] || {}; console.log(`  failed: ${m.pref || 'bundle'} → member #${space.members.indexOf(m.to) + 1} (${tk.ua || '?'}, app v${tk.v || '?'}, registered ${tk.since ? Math.round((now - tk.since) / 36e5) + 'h' : '?'} ago, last refresh ${tk.at ? Math.round((now - tk.at) / 6e4) + 'min' : '?'} ago, via ${tk.how || '?'}, storage kept: ${tk.keep ? 'yes' : 'no'}): ${code}`);
        if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') { dead['tokens.' + toks[i][0]] = FV.delete(); dead['dead.' + toks[i][0]] = now; }
      });
      if (Object.keys(dead).length) { stats.removed += Object.keys(dead).filter(k => k.startsWith('tokens.')).length; await db.collection('users').doc(m.to).collection('meta').doc('push').update(dead); Object.keys(dead).forEach(k => { if (k.startsWith('tokens.')) delete push[m.to].tokens[k.slice(7)]; }); }
    }

    st.last = now;
    await stRef.set(st);
  }
  console.log(`Done: ${stats.spaces} space(s), ${stats.changed} changed item(s), ${stats.sent} sent, ${stats.failed} failed, ${stats.removed} old device(s) removed.`);
}

main().catch(e => { console.log('Error:', (e && e.code) || (e && e.message ? String(e.message).slice(0, 120) : 'unknown')); process.exitCode = 1; });
