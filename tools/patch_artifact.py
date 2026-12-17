"""Turn the Claude-artifact copy of the Kitting Tracker into the standalone web app.

Usage:  python3 tools/patch_artifact.py path/to/artifact-index.html index.html

It only touches the few places that are tied to Claude: it loads Firebase +
platform.js (which provides the same `claude.use(...)` API), and rewords the
sign-in text. Re-run it whenever the artifact version changes.
"""
import sys

src, dst = sys.argv[1], sys.argv[2]
s = open(src, encoding="utf-8").read()

def sub(old, new, count=1):
    global s
    n = s.count(old)
    if n < 1:
        sys.exit(f"patch point not found: {old[:70]!r}")
    s = s.replace(old, new, count)

HEAD = """<script src="vendor/firebase-app-compat.js"></script>
<script src="vendor/firebase-auth-compat.js"></script>
<script src="vendor/firebase-firestore-compat.js"></script>
<script src="firebase-config.js"></script>
<script src="platform.js"></script>
"""
sub("<title>Kitting Tracker</title>\n", "<title>Kitting Tracker</title>\n" + HEAD)
sub("Offline: sign in to Claude to load and save data.", "Offline: sign in to load and save data.")
sub('title="The Claude account this page is signed in with. Every change you make is stamped with it.">Signed in as<b id="aMe" style="font-size:13px;font-weight:600">–</b>',
    'title="The account this page is signed in with. Every change you make is stamped with it.">Signed in as<b id="aMe" style="font-size:13px;font-weight:600">–</b>'
    '<button type="button" class="btn sm" style="margin-left:8px" onclick="claude.use(\'user\').then(u=>u&&u.signOut())">Sign out</button>')
# Activity now lives inside Settings, so refresh it there too (the artifact only checked a removed 'activity' view)
s = s.replace("if(curView()==='activity')renderActivity()", "if(['activity','setup'].includes(curView()))renderActivity()")
# Don't remember the activity date range until the database is connected, or opening
# the page straight onto Settings never loads the activity list
s = s.replace("function audSub(){const f=$('#aFrom').value,t=$('#aTo').value;const key=f+'|'+t;if(key===AUDKEY)return;",
              "function audSub(){if(!db)return;const f=$('#aFrom').value,t=$('#aTo').value;const key=f+'|'+t;if(key===AUDKEY)return;")
if "claude.use('db')" not in s:
    sys.exit("artifact no longer uses claude.use('db'); review platform.js")
open(dst, "w", encoding="utf-8").write(s)
print("wrote", dst, len(s), "bytes")
