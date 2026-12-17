/* Kitting Tracker web platform layer.
 * Provides window.claude.use('db' | 'user' | 'downloads') on top of Firebase
 * (Auth + Cloud Firestore), with the same API the tracker was written against:
 *   - doc/collection refs, get/set/update/delete, where, onSnapshot
 *   - update() deep-merges nested objects (arrays replace), like the original store
 *   - error codes mapped to invalid_argument / quota_exceeded / unavailable / revoked
 * Access: every signed-in person needs an entry in access/{email} with role
 * 'view', 'edit' or 'admin' (managed on admin.html). Firestore rules enforce it.
 */
(function () {
  'use strict';
  const CFG = window.KT_FIREBASE_CONFIG;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- error mapping ----------
  function mapErr(e) {
    const c = (e && e.code) || '';
    const msg = (e && e.message) || String(e);
    const code =
      c === 'permission-denied' || c === 'not-found' || c === 'invalid-argument' || c === 'failed-precondition' ? 'invalid_argument'
      : c === 'resource-exhausted' ? 'quota_exceeded'
      : c === 'unauthenticated' ? 'revoked'
      : 'unavailable';
    return { code, message: msg, cause: e };
  }
  const wrapP = (p) => p.catch((e) => { throw mapErr(e); });

  // ---------- refs ----------
  function isPlain(v) { return v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype; }
  // Flatten nested objects into [FieldPath, value] pairs so update() deep-merges.
  function flatten(obj, prefix, out) {
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (v === undefined) continue;
      const p = prefix.concat(k);
      if (isPlain(v) && Object.keys(v).length) flatten(v, p, out);
      else out.push([p, v]);
    }
    return out;
  }

  function wrapDocSnap(s) { return s; } // compat snapshots already expose id, exists, data(), metadata

  function docRef(fs, raw) {
    return {
      id: raw.id,
      path: raw.path,
      get: () => wrapP(raw.get()).then(wrapDocSnap),
      set: (data) => wrapP(raw.set(data)),
      update: async (data) => {
        const pairs = flatten(data || {}, [], []);
        if (!pairs.length) return;
        const FP = firebase.firestore.FieldPath;
        const args = [];
        for (const [p, v] of pairs) args.push(new FP(...p), v);
        return wrapP(raw.update(...args));
      },
      delete: () => wrapP(raw.delete()),
      onSnapshot: (next, error) => raw.onSnapshot({ includeMetadataChanges: false }, (s) => next(wrapDocSnap(s)), (e) => { if (error) error(mapErr(e)); else console.error(e); }),
      collection: (p) => colRef(fs, raw.collection(p)),
      acquire: async () => ({ acquired: true }),
    };
  }
  function query(fs, raw) {
    return {
      where: (f, op, v) => query(fs, raw.where(f, op, v)),
      orderBy: (f, d) => query(fs, raw.orderBy(f, d || 'asc')),
      limit: (n) => query(fs, raw.limit(n)),
      get: () => wrapP(raw.get()),
      // Listen with metadata changes so the page hears when cached results are confirmed by the
      // server (fromCache: false), like the original store; skip pure metadata noise otherwise.
      onSnapshot: (next, error) => {
        let first = true, cached = true;
        return raw.onSnapshot({ includeMetadataChanges: true }, (s) => {
          const fc = s.metadata.fromCache;
          if (first || s.docChanges().length || (cached && !fc)) { first = false; cached = fc; next(s); }
        }, (e) => { if (error) error(mapErr(e)); else console.error(e); });
      },
    };
  }
  function colRef(fs, raw) {
    const q = query(fs, raw);
    q.path = raw.path;
    q.doc = (id) => docRef(fs, id ? raw.doc(id) : raw.doc());
    q.add = async (data) => { const r = raw.doc(); await wrapP(r.set(data)); return docRef(fs, r); };
    return q;
  }
  function makeDb(fs) {
    return Object.freeze({ doc: (p) => docRef(fs, fs.doc(p)), collection: (p) => colRef(fs, fs.collection(p)) });
  }

  // ---------- sign-in gate ----------
  const css = `
  #ktAuth{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;background:rgba(15,17,21,.72);backdrop-filter:blur(3px);font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
  #ktAuth .card{background:#fff;color:#1b1d22;border-radius:14px;box-shadow:0 18px 50px rgba(0,0,0,.35);padding:26px 24px;width:min(360px,92vw)}
  #ktAuth h2{margin:0 0 4px;font-size:20px}#ktAuth p{margin:0 0 14px;color:#555}
  #ktAuth button{width:100%;padding:10px 12px;border-radius:9px;border:1px solid #c8ccd3;background:#fff;font:inherit;font-weight:600;cursor:pointer;margin-top:8px}
  #ktAuth button.pri{background:#2563eb;border-color:#2563eb;color:#fff}
  #ktAuth input{width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #c8ccd3;border-radius:9px;font:inherit;margin-top:8px}
  #ktAuth .or{text-align:center;color:#888;margin:12px 0 2px;font-size:12px}
  #ktAuth .msg{margin-top:10px;font-size:13px;color:#b42318;min-height:1em}
  #ktAuth .link{background:none;border:none;color:#2563eb;font-weight:500;padding:4px;margin-top:4px}
  @media (prefers-color-scheme:dark){#ktAuth .card{background:#1f2228;color:#e8e9ec}#ktAuth p{color:#aab}#ktAuth button,#ktAuth input{background:#2a2e35;color:#e8e9ec;border-color:#444a55}#ktAuth button.pri{background:#2563eb;color:#fff}}`;
  function overlay(html) {
    let el = $('#ktAuth');
    if (!el) {
      const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
      el = document.createElement('div'); el.id = 'ktAuth'; document.body.appendChild(el);
    }
    el.innerHTML = '<div class="card">' + html + '</div>';
    el.hidden = false;
    return el;
  }
  function hideOverlay() { const el = $('#ktAuth'); if (el) el.hidden = true; }

  function showSignIn(auth, note) {
    const el = overlay(`<h2>Kitting Tracker</h2><p>Sign in to continue.</p>
      <button type="button" class="pri" id="ktG">Sign in with Google</button>
      <div class="or">or with email</div>
      <input type="email" id="ktE" placeholder="Email" autocomplete="username">
      <input type="password" id="ktP" placeholder="Password" autocomplete="current-password">
      <button type="button" id="ktEB">Sign in</button>
      <button type="button" class="link" id="ktC">Create an account with this email</button>
      <button type="button" class="link" id="ktR">Forgot password?</button>
      <div class="msg" id="ktM">${esc(note || '')}</div>`);
    const m = el.querySelector('#ktM');
    const fail = (e) => { m.textContent = (e && e.code === 'auth/invalid-credential') ? 'Wrong email or password.' : (e && e.message) || 'Sign-in failed.'; };
    el.querySelector('#ktG').onclick = () => {
      const p = new firebase.auth.GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' });
      // Popup only: redirect sign-in breaks on iPhones because this site and the Firebase sign-in page are on different domains.
      auth.signInWithPopup(p).catch((e) => {
        const c = (e && e.code) || '';
        if (c === 'auth/popup-closed-by-user' || c === 'auth/cancelled-popup-request') { m.textContent = 'Sign-in window closed before finishing. Tap the button to try again.'; return; }
        if (c === 'auth/popup-blocked') { m.textContent = 'Your browser blocked the Google sign-in window. Allow pop-ups for this site, or sign in with email below.'; return; }
        m.textContent = 'Google sign-in failed (' + (c || 'error') + '). You can sign in with email below instead.';
      });
    };
    const go = () => auth.signInWithEmailAndPassword(el.querySelector('#ktE').value.trim(), el.querySelector('#ktP').value).catch(fail);
    el.querySelector('#ktEB').onclick = go;
    el.querySelector('#ktP').onkeydown = (e) => { if (e.key === 'Enter') go(); };
    el.querySelector('#ktC').onclick = () => {
      const em = el.querySelector('#ktE').value.trim(), pw = el.querySelector('#ktP').value;
      if (!em || pw.length < 6) { m.textContent = 'Type your email and a password of at least 6 characters, then click this again.'; return; }
      auth.createUserWithEmailAndPassword(em, pw).catch((e) => { m.textContent = e && e.code === 'auth/email-already-in-use' ? 'That email already has an account. Click Sign in instead.' : (e && e.message) || 'Could not create the account.'; });
    };
    el.querySelector('#ktR').onclick = () => {
      const em = el.querySelector('#ktE').value.trim();
      if (!em) { m.textContent = 'Type your email first.'; return; }
      auth.sendPasswordResetEmail(em).then(() => { m.style.color = '#027a48'; m.textContent = 'Check your email for a reset link.'; }, fail);
    };
  }
  function showVerify(auth, u) {
    const el = overlay(`<h2>Check your email</h2><p>We sent a link to <b>${esc(u.email)}</b>. Click it to confirm the address, then come back and press the button below.</p>
      <button type="button" class="pri" id="ktV">I've confirmed my email</button>
      <button type="button" id="ktVR">Send the link again</button>
      <button type="button" class="link" id="ktSO">Use a different account</button><div class="msg" id="ktM"></div>`);
    const m = el.querySelector('#ktM');
    el.querySelector('#ktV').onclick = async () => { await u.reload(); if (auth.currentUser.emailVerified) { await auth.currentUser.getIdToken(true); location.reload(); } else m.textContent = "Not confirmed yet. Check your inbox and spam folder."; };
    el.querySelector('#ktVR').onclick = () => u.sendEmailVerification().then(() => { m.style.color = '#027a48'; m.textContent = 'Sent.'; }, (e) => { m.textContent = (e && e.message) || 'Could not send.'; });
    el.querySelector('#ktSO').onclick = () => auth.signOut();
  }
  function showNoAccess(auth, email) {
    const el = overlay(`<h2>No access yet</h2><p>You're signed in as <b>${esc(email)}</b>, but this account hasn't been invited to the tracker. Ask the tracker's admin to add this email address, then reload the page.</p>
      <button type="button" id="ktSO">Use a different account</button>`);
    el.querySelector('#ktSO').onclick = () => auth.signOut();
  }

  // ---------- boot ----------
  let ready; // Promise<{db, user, role}>
  function boot() {
    if (ready) return ready;
    ready = new Promise((resolve) => {
      if (!CFG || !CFG.apiKey || !window.firebase) {
        document.addEventListener('DOMContentLoaded', () => overlay('<h2>Not set up yet</h2><p>This copy of the tracker has no Firebase settings. Fill in <code>firebase-config.js</code>.</p>'));
        resolve(null); return;
      }
      const app = firebase.initializeApp(CFG);
      const auth = firebase.auth();
      const fs = firebase.firestore();
      const s = { ignoreUndefinedProperties: true, merge: true };
      if (window.KT_EMULATOR) {
        auth.useEmulator('http://' + window.KT_EMULATOR.auth);
        const [h, p] = window.KT_EMULATOR.firestore.split(':'); fs.useEmulator(h, +p);
      }
      fs.settings(s);
      fs.enablePersistence({ synchronizeTabs: true }).catch(() => {});
      let done = false;
      auth.onAuthStateChanged(async (u) => {
        if (done) { if (!u) location.reload(); return; } // signed out mid-session: start over
        const start = () => { if (document.body) return Promise.resolve(); return new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true })); };
        await start();
        if (!u) { showSignIn(auth); return; }
        if (!u.emailVerified) { if (!sessionStorage.getItem('ktVerSent:' + u.uid)) { sessionStorage.setItem('ktVerSent:' + u.uid, '1'); u.sendEmailVerification().catch(() => {}); } showVerify(auth, u); return; }
        const email = (u.email || '').toLowerCase();
        let role = null;
        try { const a = await fs.doc('access/' + email).get(); role = a.exists ? (a.data() || {}).role : null; } catch (e) { role = null; }
        if (!role) role = 'view'; // anyone with a confirmed email can view; edit/admin are invite-only
        done = true; hideOverlay();
        // keep a profile so the Activity view can show names
        fs.doc('profiles/' + u.uid).set({ name: u.displayName || '', email, t: new Date().toISOString() }, { merge: true }).catch(() => {});
        const ctx = { db: makeDb(fs), auth, fs, u, role, email };
        try { startPresence(ctx); if (role === 'admin') setupPeople(ctx); } catch (e) { console.error(e); }
        resolve(ctx);
      });
    });
    return ready;
  }


  // ---------- presence + people panel ----------
  const ONLINE_MS = 150000;
  function startPresence(ctx) {
    const { fs, u, email } = ctx;
    const ref = fs.doc('presence/' + u.uid);
    let last = 0;
    const beat = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now(); if (now - last < 20000) return; last = now;
      ref.set({ email, name: u.displayName || '', last: new Date(now).toISOString() }).catch(() => {});
    };
    beat(); setInterval(beat, 60000);
    document.addEventListener('visibilitychange', beat);
  }
  const pcss = `
  #ktPpl{order:4;margin-left:auto;margin-right:6px;height:30px;width:40px;flex:0 0 40px;padding:0;border:0;border-radius:9px;cursor:pointer;color:inherit;display:flex;align-items:center;justify-content:center;position:relative;
    background:color-mix(in srgb,var(--tint,#fff) 11%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--tint,#fff) 16%,transparent)}
  #ktPpl:hover,#ktPpl.on{background:color-mix(in srgb,var(--tint,#fff) 22%,transparent)}
  #ktPpl i{position:absolute;top:-5px;right:-5px;min-width:16px;height:16px;line-height:16px;padding:0 4px;border-radius:99px;font:800 10px/16px system-ui,sans-serif;font-style:normal;background:#16a34a;color:#fff;text-align:center}
  #ktPpl i:empty{display:none}
  #ktPpl + #unBtn{margin-left:0!important}
  #ktPP{position:fixed;z-index:2147482000;width:min(380px,94vw);max-height:70vh;overflow:auto;background:#fff;color:#1b1d22;border-radius:12px;box-shadow:0 14px 40px rgba(0,0,0,.3);padding:12px 14px;font:13px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
  #ktPP h3{margin:10px 0 6px;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#667}#ktPP h3:first-child{margin-top:0}
  #ktPP .r{display:flex;align-items:center;gap:8px;padding:6px 0;border-top:1px solid #eceef2}
  #ktPP .d{width:8px;height:8px;border-radius:50%;background:#c4c8cf;flex:none}#ktPP .d.on{background:#16a34a}
  #ktPP .n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#ktPP .n small{display:block;color:#667}
  #ktPP .seg{display:flex;border:1px solid #d0d4db;border-radius:8px;overflow:hidden;flex:none}
  #ktPP .seg button{border:0;background:none;padding:4px 8px;font:inherit;font-weight:600;cursor:pointer;color:inherit}
  #ktPP .seg button.on{background:#2563eb;color:#fff}
  #ktPP .msg{color:#667;margin-top:8px}
  @media (prefers-color-scheme:dark){#ktPP{background:#1f2228;color:#e8e9ec}#ktPP .r{border-color:#333842}#ktPP .seg{border-color:#444a55}}`;
  function setupPeople(ctx) {
    const { fs, email: me } = ctx;
    const st = document.createElement('style'); st.textContent = pcss; document.head.appendChild(st);
    const btn = document.createElement('button');
    btn.type = 'button'; btn.id = 'ktPpl'; btn.title = 'People: who is online, and who can edit'; btn.setAttribute('aria-label', 'People');
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg><i></i>';
    const place = () => { const un = document.getElementById('unBtn'); const h = document.querySelector('header'); if (un && un.parentNode) un.parentNode.insertBefore(btn, un); else if (h) h.appendChild(btn); };
    place();
    const panel = document.createElement('div'); panel.id = 'ktPP'; panel.hidden = true; document.body.appendChild(panel);
    let PRES = {}, ACC = {}, PROFS = {}, msg = '';
    const open = () => !panel.hidden;
    const pos = () => { const r = btn.getBoundingClientRect(); panel.style.top = (r.bottom + 8) + 'px'; panel.style.left = Math.max(8, Math.min(window.innerWidth - panel.offsetWidth - 8, r.right - panel.offsetWidth)) + 'px'; };
    function people() {
      const by = {};
      const add = (em, o) => { if (!em) return; em = em.toLowerCase(); by[em] = Object.assign(by[em] || { email: em }, o); };
      for (const p of Object.values(PROFS)) add(p.email, { name: p.name, seen: p.t });
      for (const p of Object.values(PRES)) add(p.email, { name: p.name || undefined, last: p.last });
      for (const [em, a] of Object.entries(ACC)) add(em, { role: a.role });
      const now = Date.now();
      return Object.values(by).map((p) => ({ ...p, online: p.last && now - Date.parse(p.last) < ONLINE_MS, role: p.role || 'view' }));
    }
    function render() {
      const all = people(); const on = all.filter((p) => p.online).sort((a, b) => a.email.localeCompare(b.email));
      const off = all.filter((p) => !p.online).sort((a, b) => String(b.last || b.seen || '').localeCompare(String(a.last || a.seen || '')));
      btn.querySelector('i').textContent = on.length ? String(on.length) : '';
      if (!open()) return;
      const row = (p) => `<div class="r"><span class="d${p.online ? ' on' : ''}"></span><span class="n">${esc(p.name || p.email)}${p.name ? `<small>${esc(p.email)}</small>` : ''}</span>` +
        (p.email === me ? '<span class="msg" style="margin:0">you</span>' :
        `<span class="seg" data-e="${esc(p.email)}">${['view', 'edit', 'admin'].map((r) => `<button type="button" data-r="${r}" class="${p.role === r ? 'on' : ''}">${r[0].toUpperCase() + r.slice(1)}</button>`).join('')}</span>`) + '</div>';
      panel.innerHTML = `<h3>Online now (${on.length})</h3>${on.map(row).join('') || '<div class="msg">Nobody else right now.</div>'}` +
        (off.length ? `<h3>Others who have signed in</h3>${off.map(row).join('')}` : '') +
        `<div class="msg">${esc(msg || 'Everyone who signs in can view. Pick Edit to let someone change orders, Admin to also manage people.')}</div>`;
      pos();
    }
    panel.addEventListener('click', async (e) => {
      const b = e.target.closest('.seg button'); if (!b) return;
      const em = b.parentNode.dataset.e, r = b.dataset.r;
      try {
        if (r === 'view') await fs.doc('access/' + em).delete(); else await fs.doc('access/' + em).set({ role: r, by: me, t: new Date().toISOString() });
        msg = `${em} can now ${r === 'view' ? 'view only' : r === 'edit' ? 'edit' : 'edit and manage people'}. They may need to reload the page.`;
      } catch (er) { msg = 'Could not save: ' + (er.code || er.message); }
      render();
    });
    btn.onclick = (e) => { e.stopPropagation(); panel.hidden = !panel.hidden; btn.classList.toggle('on', open()); msg = ''; render(); };
    document.addEventListener('click', (e) => { if (open() && !panel.contains(e.target) && e.target !== btn) { panel.hidden = true; btn.classList.remove('on'); } });
    window.addEventListener('resize', () => { if (open()) pos(); });
    fs.collection('presence').onSnapshot((s) => { PRES = {}; s.forEach((d) => { PRES[d.id] = d.data(); }); render(); }, () => {});
    fs.collection('access').onSnapshot((s) => { ACC = {}; s.forEach((d) => { ACC[d.id] = d.data(); }); render(); }, () => {});
    fs.collection('profiles').onSnapshot((s) => { PROFS = {}; s.forEach((d) => { const x = d.data(); if (x && x.email) PROFS[d.id] = x; }); render(); }, () => {});
    setInterval(render, 30000);
  }

  function userNs(ctx) {
    const { fs, u, role, auth } = ctx;
    return Object.freeze({
      id: async () => u.uid,
      can: async (what) => (what === 'data.write' ? role === 'edit' || role === 'admin' : null),
      canEdit: async () => role === 'admin',
      isOwner: async () => role === 'admin',
      role: async () => role,
      email: async () => ctx.email,
      signOut: () => auth.signOut(),
      profiles: async (ids) => {
        const out = {};
        await Promise.all(ids.map(async (id) => {
          try { const d = await fs.doc('profiles/' + id).get(); if (d.exists) out[id] = d.data(); } catch (e) {}
        }));
        return out;
      },
    });
  }
  const downloads = Object.freeze({
    save: async ({ filename, data }) => {
      const blob = data instanceof Blob ? data : new Blob([data]);
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename || 'download';
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    },
  });

  window.claude = Object.freeze({
    use: async (name) => {
      if (name === 'downloads') return downloads;
      const ctx = await boot();
      if (!ctx) return null;
      if (name === 'db') return ctx.db;
      if (name === 'user') return userNs(ctx);
      return null;
    },
  });
  window.KT_PLATFORM = { boot };
  boot();
})();
