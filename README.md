# Kitting Tracker (web app)

The Kitting Tracker as a standalone web page. Data lives in a free Firebase project
(Cloud Firestore + Firebase Authentication); the page itself is static and is served by GitHub Pages.

| File | What it is |
|---|---|
| `index.html` | The tracker, generated from the Claude artifact by `tools/patch_artifact.py` |
| `platform.js` | Firebase-backed stand-in for the artifact runtime (`claude.use('db' / 'user' / 'downloads')`) |
| `firebase-config.js` | Your Firebase web-app settings (not secret) |
| `firestore.rules` | Security rules: only invited people can read; edit/admin roles can write |
| `admin.html` | Claim ownership, invite people (view / edit / admin), import exported data |
| `vendor/` | Firebase JS SDK 13.5.1 (compat builds), served locally |

## One-time setup

1. **Firebase**: create a project at console.firebase.google.com. Turn on Firestore (production mode)
   and Authentication with the Google and Email/Password providers.
   Leave sign-up turned on (Google sign-in needs it). Uninvited accounts can sign in but see a "not invited" screen and can't read anything;
   email/password accounts must confirm their email before the rules let them in.
   Authentication → Settings → Authorized domains: add `<your-github-name>.github.io`.
2. Paste `firestore.rules` into Firestore → Rules and **Publish**.
3. Fill in `firebase-config.js` with the web-app config.
4. **GitHub Pages**: Settings → Pages → Deploy from branch → `main` / root.
5. Open `…/admin.html`, sign in with Google, **Claim as owner**, add people, then import the data export.

## Updating from the Claude artifact

```
python3 tools/patch_artifact.py path/to/artifact/index.html index.html
```
