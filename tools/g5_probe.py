# G5a: ask PayChangu for a TEST Connect link. Run: python ~/bizmate/tools/g5_probe.py
# Nothing is saved. The key is typed hidden and only sent to api.paychangu.com.
import getpass, json, urllib.error, urllib.parse, urllib.request

CALLBACK = "https://api.trybizmate.online/connect/paychangu/callback"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def call(client_id, redirect_uri, extra, key):
    q = {"client_id": client_id, "redirect_uri": redirect_uri, "scope": "payments:write payments:read", "mode": "test", **extra}
    req = urllib.request.Request("https://api.paychangu.com/connect/authorize-link?" + urllib.parse.urlencode(q), data=b"", method="POST")
    req.add_header("Accept", "application/json")
    req.add_header("User-Agent", "BizMate-probe")
    if key:
        req.add_header("Authorization", "Bearer " + key)
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=20) as r:
            return r.status, r.read(2000).decode(errors="replace")
    except urllib.error.HTTPError as e:
        loc = e.headers.get("Location")
        return e.code, ("Location: " + loc + "\n" if loc else "") + e.read(2000).decode(errors="replace")
    except urllib.error.URLError as e:
        return 0, str(e.reason)


client_id = input("Connect client_id: ").strip()
key = getpass.getpass("BizMate TEST secret key: ").strip()
for label, uri, extra in [("A (state parameter)", CALLBACK, {"state": "bzstate1"}), ("B (marker on redirect)", CALLBACK + "?bz=ref1", {})]:
    print("\n=== Link " + label)
    status, body = call(client_id, uri, extra, None)
    print("without key:", status, body)
    if not 200 <= status < 300:
        status, body = call(client_id, uri, extra, key)
        print("with key:", status, body)
