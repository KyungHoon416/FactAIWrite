"""Loopback-only tests of the real PHP subprocess, form encoding and TLS client."""
import json
import os
import shutil
import ssl
import subprocess
import tempfile
import threading
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlencode

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

from web_starter import payments


def php_available():
    # PHP is optional for non-payment development. An explicit override must work.
    binary = shutil.which(os.environ.get("HWT_PHP_BIN", "php"))
    if binary:
        try:
            check = subprocess.run([binary, "-r", 'exit(PHP_VERSION_ID >= 80200 && extension_loaded("curl") ? 0 : 1);'],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5,
                                   env={"PATH": os.environ.get("PATH", os.defpath)})
            if check.returncode == 0:
                return True
        except (OSError, subprocess.TimeoutExpired):
            pass
    if os.environ.get("HWT_PHP_BIN"):
        raise RuntimeError("HWT_PHP_BIN must point to PHP 8.2+ CLI with curl")
    return False


PHP = php_available()


def loopback(test, pg):
    """Only this temporary PHP entry point trusts the fixture and routes to loopback."""
    tmp = tempfile.TemporaryDirectory()
    test.addCleanup(tmp.cleanup)
    folder = Path(tmp.name)
    key = rsa.generate_private_key(65537, 2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "local payment fixture")])
    now = datetime.now(timezone.utc)
    names = [x509.DNSName(h) for h in ("tstdpay.paywelcome.co.kr", "tmobile.paywelcome.co.kr",
            "tpayapi.paywelcome.co.kr", "stdpay.paywelcome.co.kr")]
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(minutes=5))
            .not_valid_after(now + timedelta(hours=1))
            .add_extension(x509.SubjectAlternativeName(names), critical=False).sign(key, hashes.SHA256()))
    ca = folder / "fixture.crt"
    ca.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    pem = folder / "fixture.key"
    pem.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                      serialization.NoEncryption()))
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(ca, pem)

    pg.paths, pg.requests = [], []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            pg.paths.append(self.path)
            pg.requests.append((self.request_version, self.headers["Connection"], self.headers["Content-Type"]))
            url = "https://" + self.headers["Host"] + self.path
            data = {k: v[0] for k, v in parse_qs(self.rfile.read(int(self.headers["Content-Length"])).decode(),
                                                 keep_blank_values=True).items()}
            if self.path in ("/truncated", "/close", "/conflicting"):
                body = b'{"resultCode":"0000"}'
                self.send_response(200)
                if self.path == "/truncated":
                    self.send_header("Content-Length", str(len(body) + 1))
                if self.path == "/conflicting":
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Content-Length", "1")
                self.end_headers()
                self.wfile.write(body)
                return
            if self.path == "/redirect":
                self.send_response(307)
                self.send_header("Content-Length", "0")
                self.send_header("Location", "https://tstdpay.paywelcome.co.kr/api/payAuth")
                self.end_headers()
                return
            if self.path == "/large":
                body = b"x" * 65537
            elif self.path == "/mobile-encoding":
                body = "P_STATUS=00&P_RMESG1=승인".encode("euc-kr")
            else:
                try:
                    if self.path == "/smart/approve":
                        body = urlencode(pg.post_nvp(url, data)).encode()
                    else:
                        body = json.dumps(pg.post_form(url, data)).encode()
                except TimeoutError:
                    self.send_error(504)
                    return
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    test.addCleanup(server.server_close)
    threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
    test.addCleanup(server.shutdown)
    entry = folder / "fixture.php"
    entry.write_text("""<?php
require_once %s;
function fixtureClient(string $url, bool $standard = false): CurlHandle|Closure {
    if ($standard) {
        welcomeClient($url, true); // enforce the same URL checks before loopback
        return static fn(string $data) => welcomeSocketPost($url, $data, static function ($host) {
            $ctx = stream_context_create(['ssl' => ['peer_name' => $host, 'cafile' => %s]]);
            $stream = @stream_socket_client('ssl://127.0.0.1:%d', $errno, $error, 5, STREAM_CLIENT_CONNECT, $ctx);
            if (!$stream) {
                throw new RuntimeException('', 35);
            }
            return $stream;
        });
    }
    $ch = welcomeClient($url);
    if (!curl_setopt($ch, CURLOPT_CONNECT_TO, ['::127.0.0.1:%d']) ||
        !curl_setopt($ch, CURLOPT_CAINFO, %s)) {
        throw new RuntimeException();
    }
    return $ch;
}
if (realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
    worker(fixtureClient(...));
}
""" % (json.dumps(str(payments.WORKER)), json.dumps(str(ca)), server.server_port, server.server_port, json.dumps(str(ca))))
    return patch.object(payments, "WORKER", entry)




def php_run(source, payload=None):
    """Evaluate QA-only source. Fixture data always travels through stdin."""
    prefix = 'require $argv[1]; $in = json_decode(stream_get_contents(STDIN),true,16,JSON_THROW_ON_ERROR); '
    result = subprocess.run([os.environ.get("HWT_PHP_BIN", "php"), "-d", "display_errors=0",
                             "-d", "log_errors=0", "-r", prefix + source, str(payments.WORKER)],
                            input=json.dumps(payload or {}).encode(), capture_output=True,
                            env={"PATH": os.environ.get("PATH", os.defpath)}, timeout=15, check=True)
    return json.loads(result.stdout)
