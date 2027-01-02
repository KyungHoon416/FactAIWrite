"""Loopback-only authenticated admin. Writes restricted to content and published policies."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from http.client import HTTPSConnection, HTTPException
from pathlib import Path
from urllib.parse import urlsplit, parse_qsl, urlencode
import json
import re

HERE = Path(__file__).resolve().parent
DEMO = HERE.parent / "demo"
HOST = "factaiwrite-admin.web.app"
LOCAL = "127.0.0.1:8010"
SDK = {"/__/firebase/12.6.0/firebase-" + k + "-compat.js" for k in ("app", "auth")}
INIT = "/__/firebase/init.json"
FILES = {"/" + p.name: p for p in DEMO.iterdir() if p.suffix in (".js", ".css") and p.name != "start.js"}
FILES.update({"/": HERE / "index.html", "/live.js": HERE / "live.js", "/content.js": HERE / "content.js"})
POLICIES = {"privacy-policy", "terms", "payment-refund", "signup", "marketing", "advertising"}
READS = {
    "/api/admin/policies": set(),
    **{"/api/published-policies/" + name: set() for name in POLICIES},
    "/api/admin/accounts": {"after", "include_profile"},
    "/api/admin/support/tickets": {"after"},
    "/api/admin/revenue": {"start","end","days"},
    "/api/plans": set(),
}
PUBLIC = {"", "privacy-policy.html", "terms.html", "payment-refund.html",
          "notices/signup.html", "notices/marketing.html", "notices/advertising.html"}
CSP = ("default-src 'none'; script-src 'self'; script-src-attr 'unsafe-inline'; "
       "style-src 'self' 'unsafe-inline'; img-src data:; frame-ancestors 'none'; "
       "base-uri 'none'; form-action 'none'; connect-src 'self' "
       "https://identitytoolkit.googleapis.com https://securetoken.googleapis.com")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, code, body=b"{}", mime="application/json"):
        self.send_response(code)
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def reject(self):
        self.respond(405)
    do_PATCH = do_DELETE = do_OPTIONS = reject

    def write_content(self):
        if self.command == "POST":
            allowed = self.path == "/api/admin/policies"
        else:
            allowed = (re.fullmatch(r"/api/admin/policies/[a-zA-Z0-9]{1,40}", self.path) or
                       self.path in {"/api/admin/published-policies/" + name for name in POLICIES})
        if not allowed:
            return self.respond(405)
        if (self.headers.get_all("Host") != [LOCAL] or
                self.headers.get_all("Origin") != ["http://" + LOCAL] or
                self.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin" or
                self.headers.get("X-FactAI-Content") != "editor-v1"):
            return self.respond(403)
        auth = self.headers.get("Authorization", "")
        if not re.fullmatch(r"Bearer [A-Za-z0-9_.-]{12,8192}", auth):
            return self.respond(401)
        lengths = self.headers.get_all("Content-Length", [])
        if (self.headers.get_content_type() != "application/json" or "Transfer-Encoding" in self.headers
                or len(lengths)!=1 or not re.fullmatch(r"[0-9]{1,6}",lengths[0])):
            return self.respond(400)
        length = int(lengths[0])
        if length>256*1024:
            return self.respond(413)
        raw = self.rfile.read(length)
        try:
            obj = json.loads(raw)
        except (ValueError, RecursionError):
            return self.respond(400)
        fields = {"version","changes"} if "/published-policies/" in self.path else {"kind","title","body"}
        if not isinstance(obj,dict) or set(obj)!=fields:
            return self.respond(422)
        # Only this authenticated, same-origin editing route can submit content.
        headers = {"Authorization":auth, "Content-Type":"application/json",
                   "Origin":"https://"+HOST, "Cache-Control":"no-store"}
        self.forward(HOST, self.path, headers, "application/json", raw)

    do_POST = do_PUT = write_content

    def do_GET(self):
        if (self.headers.get_all("Host") != [LOCAL] or
                self.headers.get("Origin", "http://" + LOCAL) != "http://" + LOCAL or
                self.headers.get("Sec-Fetch-Site") not in (None, "none", "same-origin")):
            return self.respond(403)
        try:
            url = urlsplit(self.path)
            params = dict(parse_qsl(url.query, max_num_fields=4))
        except ValueError:
            return self.respond(400)
        path = url.path
        if url.scheme or url.netloc or url.fragment:
            return self.respond(400)
        if path in FILES:
            mime = {".html":"text/html", ".css":"text/css", ".js":"text/javascript"}[FILES[path].suffix]
            return self.respond(200, FILES[path].read_bytes(), mime)
        host, headers, mime = HOST, {"Cache-Control":"no-cache"}, "application/json"
        if path in SDK or path == INIT:
            if path in SDK:
                mime = "text/javascript"
        elif path.startswith("/public/") and path[8:] in PUBLIC:
            host, path, mime = "factaiwrite.web.app", path[7:], "text/plain"
        else:
            allowed = READS.get(path)
            if re.fullmatch(r"/api/admin/accounts/[A-Za-z0-9]{1,128}/payments",path):
                allowed = {"after"}
            if allowed is None or not params.keys() <= allowed:
                return self.respond(404)
            if path.startswith("/api/admin/"):
                # Pass the current user's bearer only to the fixed Firebase admin site.
                auth = self.headers.get("Authorization","")
                if not re.fullmatch(r"Bearer [A-Za-z0-9_.-]{12,8192}",auth):
                    return self.respond(401)
                headers["Authorization"] = auth
            if params:
                path += "?" + urlencode(params)
        self.forward(host,path,headers,mime)

    def forward(self,host,path,headers,mime,body=None):
        conn = HTTPSConnection(host, timeout=20)
        try:
            conn.request(self.command, path, body=body, headers=headers)
            result = conn.getresponse()
            if result.status not in (200,201):
                return self.respond(result.status if 400 <= result.status < 600 else 502)
            data = result.read(4_194_305)
            if len(data)>4_194_304:
                return self.respond(502)
            if mime == "application/json":
                payload = json.loads(data)
                if path == INIT and payload.get("projectId") != "factaiwrite":
                    return self.respond(502)
            if path in SDK and result.headers.get_content_type() not in ("text/javascript","application/javascript"):
                return self.respond(502)
            self.respond(result.status, data, mime)
        except (OSError, HTTPException, ValueError):
            self.respond(502)
        finally:
            conn.close()


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1",8010),Handler).serve_forever()
