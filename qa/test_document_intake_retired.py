"""Document intake is retired at the ASGI gateway (no Firestore needed).

Synthetic data only. For every retired path the gateway must answer a fixed
410 without calling ASGI receive(), whatever the headers, auth or body, and
the engine, usage metering and document storage must not be reached.
"""
import asyncio
import contextlib
import io
import json
import logging
import unittest
from unittest.mock import patch

from qa.test_accounts import FakeBackend, HOST, ORIGIN
from web_starter import app as service
from web_starter import members
from web_starter.accounts import build_router
from web_starter.config import Deployment
from web_starter.security import RETIRED_DETAIL, retired_intake

SECRET_TEXT = "합성원문-Q7Z 비밀 프로젝트 매출 31억 원 달성"
SECRET_FILE = "합성_비밀원고_Q7Z.hwp"
SECRET_RESULT = "합성교정결과-Q7Z 달성했습니다"
SYNTHETIC = (SECRET_TEXT, SECRET_FILE, SECRET_RESULT, "Q7Z")

RETIRED = [
    ("POST", "/api/review"), ("POST", "/api/review/"), ("POST", "//api//review"), ("POST", "/API/Review"),
    ("POST", "/api/review;jsessionid=1"), ("POST", "/api/review/extra"), ("GET", "/api/review"),
    ("PUT", "/api/review"), ("OPTIONS", "/api/review"),
    ("POST", "/api/accept"), ("POST", "/api/accept/"), ("PATCH", "/api/accept"),
    ("POST", "/api/documents"), ("POST", "/api/documents/"), ("PUT", "/api/documents"),
    ("PATCH", "/api/documents/abc123"), ("PUT", "/api/documents/abc123"), ("POST", "/api/documents/abc123"),
]
KEPT = [("GET", "/api/documents"), ("GET", "/api/documents/abc123"), ("DELETE", "/api/documents/abc123"),
        ("GET", "/api/health"), ("POST", "/api/feedback"), ("POST", "/api/traffic/events")]


def body_variants():
    yield b""
    yield json.dumps({"text": SECRET_TEXT, "title": SECRET_FILE, "genre": "resume"}, ensure_ascii=False).encode()
    yield b'{"text": "' + SECRET_TEXT.encode() + b'",'  # malformed JSON
    yield b"x" * (300 * 1024)                              # over the size limit


def header_variants(body):
    base = [(b"host", HOST.encode()), (b"origin", ORIGIN.encode()), (b"x-file-name", SECRET_FILE.encode()),
            (b"content-length", str(len(body)).encode())]
    yield base + [(b"content-type", b"application/json")]
    yield base + [(b"content-type", b"application/json"), (b"authorization", b"Bearer good")]
    yield base + [(b"content-type", b"application/json"), (b"authorization", b"Bearer forged-or-expired")]
    yield base + [(b"content-type", b"text/plain")]
    yield [(b"host", b"attacker.example"), (b"content-type", b"multipart/form-data; boundary=x")]


class Counters:
    def __init__(self):
        self.receive = self.engine = self.quota = self.writes = 0


def asgi_call(app, method, path, headers, counters, query=b""):
    sent = []

    async def receive():
        counters.receive += 1
        raise AssertionError("receive() must not be called for a retired path")

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method,
             "scheme": "https", "path": path, "raw_path": path.encode(), "query_string": query,
             "root_path": "", "headers": headers, "client": ("203.0.113.7", 5000), "server": (HOST, 443)}
    asyncio.run(app(scope, receive, send))
    start = next(m for m in sent if m["type"] == "http.response.start")
    body = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    return start["status"], {k.decode().lower(): v.decode() for k, v in start["headers"]}, body


class RetiredIntake(unittest.TestCase):
    def setUp(self):
        self.backend = FakeBackend()
        deployment = Deployment(hosted=True, allowed_hosts=frozenset({HOST}), allowed_origins=frozenset({ORIGIN}),
                                accounts=True, traffic=True)
        self.app = service.create_app(deployment=deployment,
                                      account_router=build_router(lambda: self.backend, traffic=True))
        self.counters = Counters()
        c = self.counters

        def engine(*a, **k):
            c.engine += 1
            raise AssertionError("engine reached")

        async def quota(*a, **k):
            c.quota += 1
            raise AssertionError("usage metering reached")

        def write(*a, **k):
            c.writes += 1
            raise AssertionError("document storage reached")

        self.patches = [patch.object(service, "review", engine), patch.object(service, "accept", engine),
                        patch.object(service, "rule_review", engine),
                        patch.object(members.ReviewQuota, "begin", quota),
                        patch.object(members.MemberStore, "create_document", write),
                        patch.object(members.MemberStore, "rename_document", write)]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def test_fixed_410_before_receive_for_every_variant(self):
        expected = json.dumps({"detail": RETIRED_DETAIL}, ensure_ascii=False).encode()
        logs, err = io.StringIO(), io.StringIO()
        handler = logging.StreamHandler(logs)
        logging.getLogger().addHandler(handler)
        try:
            with contextlib.redirect_stderr(err), contextlib.redirect_stdout(err):
                for method, path in RETIRED:
                    for body in body_variants():
                        for headers in header_variants(body):
                            with self.subTest(method=method, path=path, headers=len(headers), body=len(body)):
                                status, h, out = asgi_call(self.app, method, path, headers, self.counters,
                                                           query=("q=" + SECRET_FILE).encode())
                                self.assertEqual(status, 410)
                                self.assertEqual(out, expected)
                                self.assertEqual(h["cache-control"], "no-store")
                                self.assertEqual(h["connection"], "close")
                                for s in SYNTHETIC:
                                    self.assertNotIn(s, out.decode())
                                    self.assertNotIn(s, json.dumps(h, ensure_ascii=False))
        finally:
            logging.getLogger().removeHandler(handler)
        self.assertEqual((self.counters.receive, self.counters.engine, self.counters.quota, self.counters.writes),
                         (0, 0, 0, 0))
        for s in SYNTHETIC:
            self.assertNotIn(s, logs.getvalue() + err.getvalue())

    def test_kept_routes_are_not_retired(self):
        for method, path in KEPT:
            with self.subTest(method=method, path=path):
                self.assertFalse(retired_intake(method, path))
        for method, path in RETIRED:
            with self.subTest(method=method, path=path):
                self.assertTrue(retired_intake(method, path))

    def test_kept_routes_still_reach_the_app(self):
        from fastapi.testclient import TestClient
        client = TestClient(self.app, client=("203.0.113.7", 5000))
        h = {"host": HOST, "origin": ORIGIN}
        self.assertEqual(client.get("/api/health", headers=h).status_code, 200)
        self.assertEqual(client.get("/api/documents", headers=h).status_code, 401)  # needs a member, not retired
        self.assertEqual(client.delete("/api/documents/abc123", headers=h).status_code, 401)

    def test_no_setting_reopens_intake(self):
        import os
        from web_starter.config import load_deployment
        for key in ("HWT_DOCUMENT_API", "HWT_LEGACY_REVIEW", "HWT_ENABLE_REVIEW", "HWT_RETIRED_INTAKE"):
            with self.subTest(key=key), patch.dict(os.environ, {key: "on"}):
                app = service.create_app(deployment=load_deployment({}))
                try:
                    status, _, _ = asgi_call(app, "POST", "/api/review", [(b"host", b"127.0.0.1")], Counters())
                finally:
                    app.state.engine_runner.executor.shutdown(wait=True)
                self.assertEqual(status, 410)

    def test_testclient_with_real_body_gets_fixed_response(self):
        from fastapi.testclient import TestClient
        client = TestClient(self.app, client=("203.0.113.7", 5000))
        r = client.post("/api/review", json={"text": SECRET_TEXT, "genre": "resume"},
                        headers={"host": HOST, "origin": ORIGIN, "authorization": "Bearer good"})
        self.assertEqual((r.status_code, r.json()["detail"]), (410, RETIRED_DETAIL))
        self.assertNotIn(SECRET_TEXT, r.text)
        self.assertEqual(self.counters.engine + self.counters.quota + self.counters.writes, 0)


class PreferencesNoLongerStoreTerms(unittest.TestCase):
    def test_protected_terms_rejected_and_legacy_view(self):
        from pydantic import ValidationError
        with self.assertRaises(ValidationError):
            members.PreferencesRequest(protected_terms=[SECRET_TEXT])
        self.assertEqual(members.PreferencesRequest(protected_terms=[]).protected_terms, [])
        view = members.preferences_view({"default_genre": "resume", "protected_terms": ["기존용어"]})
        self.assertEqual((view["default_genre"], view["protected_terms"]), ("resume", ["기존용어"]))


if __name__ == "__main__":
    unittest.main()
