"""Exercise the actual PHP callback over HTTP, using only loopback PG and demo Firestore."""
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
from urllib.parse import urlencode

from qa import test_payments_emulator as flows
from web_starter import payments

ROOT = Path(__file__).resolve().parents[1]
PC = "/api/payments/welcome/return"
MOBILE = "/api/payments/welcome/mobile-return"


class StandardReturn(flows.PaymentFixture):
    def start_http(self):
        tmp = tempfile.TemporaryDirectory(dir="/tmp")
        self.addCleanup(tmp.cleanup)
        folder = Path(tmp.name).resolve()
        entry = folder / "index.php"
        entry.write_text("<?php\nrequire " + json.dumps(str(ROOT / "deploy/pg-apache/callback.php")) +
                         ";\nrequire " + json.dumps(str(payments.WORKER)) +
                         ";\nstandardReturn(fixtureClient(...), " + json.dumps(flows.EMULATOR) + ");\n")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        php = os.environ.get("HWT_PHP_BIN", "php")
        args = [php, "-S", f"127.0.0.1:{self.port}", str(entry)]
        if os.getenv("HWT_QA_MAC_APACHE") == "1":
            # macOS ships Apache without mod_php. Use its FastCGI module for local integration.
            fcgi = folder / "php.sock"
            child = subprocess.Popen([str(Path(php).with_name("php-cgi")), "-b", str(fcgi)], cwd=folder)
            self.addCleanup(self.stop, child)
            modules = "mpm_prefork unixd authz_core dir proxy proxy_fcgi reqtimeout log_config".split()
            config = folder / "httpd.conf"
            site = (ROOT / "deploy/pg-apache/site.conf").read_text()
            site = site.replace("*:8080", f"127.0.0.1:{self.port}").replace("/srv/app/deploy/pg-apache/public", str(folder))
            site = site.replace("/proc/self/fd/2", str(folder / "error.log")).replace(
                "FallbackResource /index.php", 'FallbackResource /index.php\n'
                '        <Files "index.php">\n'
                f'            SetHandler "proxy:unix:{fcgi}|fcgi://localhost/"\n        </Files>')
            config.write_text(f'ServerRoot "{folder}"\nDefaultRuntimeDir "{folder}"\nMutex file:{folder} default\nListen 127.0.0.1:{self.port}\nProxyFCGIBackendType GENERIC\nPidFile httpd.pid\n'
                              'ErrorLog error.log\nLogFormat "%s" common\n' +
                              ''.join(f'LoadModule {m}_module /usr/libexec/apache2/mod_{m}.so\n' for m in modules) + site)
            args = ["/usr/sbin/httpd", "-X", "-f", str(config)]
        proc = subprocess.Popen(args, cwd=folder, stderr=subprocess.DEVNULL if "-S" in args else None)
        self.addCleanup(self.stop, proc)
        for _ in range(80):
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.1):
                    if "-S" in args or fcgi.exists():
                        return
            except OSError:
                pass
            time.sleep(0.05)
        self.fail("PHP server did not start")

    @staticmethod
    def stop(proc):
        proc.terminate()
        proc.wait(timeout=5)

    def request(self, method, path, fields=None, mime="application/x-www-form-urlencoded"):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request(method, path, urlencode(fields or {}), {"Content-Type": mime})
            r = conn.getresponse()
            r.read()
            return r.status, r.getheader("Location")
        finally:
            conn.close()

    def test_pack_standard_return_alongside_existing_subscription(self):
        self.start_http()
        self.pc_return(self.order().json()["order_id"])
        sub = self.sub()
        self.assertEqual(sub["plan_code"], "plus")
        self.pg.oid = self.order(plan="review20", cycle="once").json()["order_id"]
        self.pg.amount = 5000
        form = dict(resultCode="0000", mid=flows.CFG["WELCOME_MID"], orderNumber=self.pg.oid,
                    authToken=flows.AUTH_TOKEN, authUrl=flows.STD+"/api/payAuth", netCancelUrl=flows.STD+"/api/netcancel")
        for _ in range(2):
            self.assertEqual(self.request("POST", PC, form), (303, f"/pages/billing/#billing?payment={self.pg.oid}&result=paid"))
        self.assertEqual(self.sub(), sub)
        self.assertEqual(self.call("GET", "/api/usage", "alice").json()["review_credits"], 20)

    def test_standard_return_http(self):
        self.start_http()
        self.assertEqual(self.request("GET", PC)[0], 405)
        self.assertEqual(self.request("POST", PC, mime="application/json")[0], 415)
        self.assertEqual(self.request("POST", "/api/payments/orders")[0], 404)
        self.assertEqual(self.request("GET", "/worker.php")[0], 404)
        self.assertEqual(self.request("POST", PC), (303, "/pages/billing/#billing?result=failed"))
        oid = self.order().json()["order_id"]
        self.pg.oid, self.pg.amount = oid, 9900
        form = dict(resultCode="0000", mid=flows.CFG["WELCOME_MID"], orderNumber=oid,
                    authToken=flows.AUTH_TOKEN, authUrl=flows.STD+"/api/payAuth", netCancelUrl=flows.STD+"/api/netcancel")
        for _ in range(2):
            self.assertEqual(self.request("POST", PC, form), (303, f"/pages/billing/#billing?payment={oid}&result=paid"))
        self.assertEqual(self.pg.urls(), ["/api/payAuth"])
        self.assertEqual(self.status(oid)["status"], "paid")
        self.assertEqual(self.plan_code(), "plus")
        self.pg.mode = {"auth_override": {"TotPrice": "1"}}
        self.pg.oid = self.order().json()["order_id"]
        self.request("POST", PC, dict(form, orderNumber=self.pg.oid))
        self.assertEqual(self.status(self.pg.oid)["status"], "cancelled")
        self.assertEqual(self.pg.urls()[-1], "/api/netcancel")
        self.pg.mode = {"auth": "unknown", "netcancel": "unknown"}
        self.pg.oid = self.order().json()["order_id"]
        self.request("POST", PC, dict(form, orderNumber=self.pg.oid))
        self.assertEqual(self.status(self.pg.oid)["status"], "confirming")

    def test_mobile_standard_http(self):
        self.start_http()
        for method in ("GET", "POST"):
            self.pg.oid = self.order().json()["order_id"]
            self.pg.amount = 9900
            data = dict(P_STATUS="00", P_TID="WPCMX_AUTH1", P_REQ_URL=flows.MOB+"/smart/approve",
                        P_NOTI=self.pg.oid, P_AMT="9900")
            path = MOBILE + ("?" + urlencode(data) if method == "GET" else "")
            self.assertEqual(self.request(method, path, data if method == "POST" else None)[0], 303)
            self.assertEqual(self.status(self.pg.oid)["status"], "paid")
