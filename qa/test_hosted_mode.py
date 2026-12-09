"""Hosted (Cloud Run behind Firebase Hosting) ingress checks; synthetic text only."""
import importlib
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

service = importlib.import_module("web_starter.app")
from web_starter.config import Deployment, load_deployment

ORIGIN = "https://factaiwrite.web.app"
RUN_HOST = "hwt-api-123.asia-northeast3.run.app"


# Document intake is retired at the gateway (web_starter/security.py) and answers
# 410 in production. These tests exercise the retired handlers *below* that block
# (gateway checks, engine, neural, storage), so the intake check is disabled for
# this module only. Production code has no switch for it; the block itself is
# tested in qa/test_document_intake_retired.py and qa/test_retired_intake_emulator.py.
from unittest.mock import patch as _retired_patch  # noqa: E402
_LEGACY_PIPELINE = _retired_patch("web_starter.security.retired_intake", return_value=False)


def setUpModule():
    _LEGACY_PIPELINE.start()


def tearDownModule():
    _LEGACY_PIPELINE.stop()


class HostedConfig(unittest.TestCase):
    def test_local_is_default(self):
        self.assertFalse(load_deployment({}).hosted)

    def test_beta_free_flag(self):
        self.assertFalse(load_deployment({}).beta_free)
        self.assertTrue(load_deployment({"HWT_BETA_FREE": "1"}).beta_free)
        with self.assertRaises(ValueError):
            load_deployment({"HWT_BETA_FREE": "yes"})

    def test_hosted_requires_allowlists_and_https(self):
        with self.assertRaises(ValueError):
            load_deployment({"HWT_DEPLOYMENT": "hosted"})
        with self.assertRaises(ValueError):
            load_deployment({"HWT_DEPLOYMENT": "hosted", "HWT_ALLOWED_HOSTS": RUN_HOST,
                             "HWT_ALLOWED_ORIGINS": "http://factaiwrite.web.app"})
        with self.assertRaises(ValueError):
            load_deployment({"HWT_DEPLOYMENT": "public"})


class HostedGateway(unittest.TestCase):
    def setUp(self):
        self.app = service.create_app(deployment=Deployment(
            hosted=True, allowed_hosts=frozenset({RUN_HOST}), allowed_origins=frozenset({ORIGIN})))
        # Remote peer: hosted mode must not depend on loopback.
        self.client = TestClient(self.app, client=("203.0.113.7", 5000))
        self.req = {"text": "실무 경험을 축적했습니다.", "genre": "resume"}

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def test_health_reports_hosted_mode(self):
        r = self.client.get("/api/health", headers={"host": RUN_HOST})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["mode"], "hosted_demo")
        self.assertFalse(r.json()["document_storage"])

    def test_unknown_host_rejected(self):
        for host in ("localhost", "attacker.example", RUN_HOST + ":8443"):
            self.assertEqual(self.client.get("/api/health", headers={"host": host}).status_code, 403)

    def test_post_requires_allowed_origin(self):
        with patch.object(service, "review", return_value={"ok": True}):
            ok = self.client.post("/api/review", json=self.req, headers={"host": RUN_HOST, "origin": ORIGIN})
            missing = self.client.post("/api/review", json=self.req, headers={"host": RUN_HOST})
            bad = self.client.post("/api/review", json=self.req,
                                   headers={"host": RUN_HOST, "origin": "https://evil.example"})
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(missing.status_code, 403)
        self.assertEqual(bad.status_code, 403)


if __name__ == "__main__":
    unittest.main()


class MutatingMethods(unittest.TestCase):
    """PUT/PATCH/DELETE must pass the same ingress checks as POST."""

    def setUp(self):
        self.app = service.create_app(deployment=Deployment(
            hosted=True, allowed_hosts=frozenset({RUN_HOST}), allowed_origins=frozenset({ORIGIN})))
        self.client = TestClient(self.app, client=("203.0.113.7", 5000))

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def test_origin_required_for_all_mutations(self):
        for method in ("PUT", "PATCH", "DELETE"):
            r = self.client.request(method, "/api/documents/x", json={}, headers={"host": RUN_HOST})
            self.assertEqual(r.status_code, 403, method)
            r = self.client.request(method, "/api/documents/x", json={},
                                    headers={"host": RUN_HOST, "origin": "https://evil.example"})
            self.assertEqual(r.status_code, 403, method)

    def test_body_type_and_size(self):
        h = {"host": RUN_HOST, "origin": ORIGIN}
        self.assertEqual(self.client.request("PATCH", "/api/x", content=b"a=b",
                                             headers={**h, "content-type": "text/plain"}).status_code, 415)
        self.assertEqual(self.client.request("PUT", "/api/x", content=b"x" * (256 * 1024 + 1),
                                             headers={**h, "content-type": "application/json"}).status_code, 413)
        # A bodyless DELETE passes the gateway (then 404/405 from routing, not 415).
        self.assertNotIn(self.client.request("DELETE", "/api/x", headers=h).status_code, (403, 415))
        self.assertEqual(self.client.request("DELETE", "/api/x", content=b"x=1",
                                             headers={**h, "content-type": "text/plain"}).status_code, 415)
