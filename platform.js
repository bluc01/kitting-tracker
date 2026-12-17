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
      onSnapshot: (next, error) => raw.onSnapshot((s) => next(s), (e) => { if (error) error(mapErr(e)); else console.error(e); }),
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
      auth.signInWithPopup(p).catch((e) => { if (e && /popup/.test(e.code || '')) auth.signInWithRedirect(p).catch(fail); else fail(e); });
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
      if (!window.KT_EMULATOR) fs.enablePersistence({ synchronizeTabs: true }).catch(() => {});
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
        resolve({ db: makeDb(fs), auth, fs, u, role, email });
      });
    });
    return ready;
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
