"""Ingress/resource boundary checks; only synthetic documents are used."""
import asyncio
import importlib
import json
from pathlib import Path
import threading
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

service = importlib.import_module("web_starter.app")
from web_starter.security import Limits, LocalGateway, SECURITY_HEADERS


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


class GatewaySecurity(unittest.TestCase):
    def setUp(self):
        self.app = service.create_app()
        self.client = TestClient(self.app)
        self.req = {"text": "실무 경험을 축적했습니다.", "genre": "resume"}

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def secure(self, response, expected):
        self.assertEqual(response.status_code, expected, response.text)
        for key, value in SECURITY_HEADERS.items():
            self.assertEqual(response.headers[key], value)
        self.assertNotIn(self.req["text"], response.text)

    def test_invalid_hosts_and_origins(self):
        for host in ("attacker.example", "localhost.attacker.example", "127.0.0.1:99999", "localhost@evil.test"):
            self.secure(self.client.get("/api/health", headers={"host": host}), 403)
        for origin in ("null", "https://testserver", "http://localhost", "http://testserver.evil"):
            self.secure(self.client.post("/api/review", json=self.req, headers={"origin": origin}), 403)
        self.secure(self.client.post("/api/review", json=self.req, headers={"sec-fetch-site": "cross-site"}), 403)

    def test_same_origin_custom_local_port(self):
        with patch.object(service, "review", return_value={"ok": True}):
            r = self.client.post("/api/review", json=self.req,
                                 headers={"host": "127.0.0.1:8421", "origin": "http://127.0.0.1:8421"})
        self.assertEqual(r.status_code, 200)

    def test_loopback_ipv6(self):
        self.assertEqual(self.client.get("/api/health", headers={"host": "[::1]:8000"}).status_code, 200)

    def test_type_and_size_rejections_have_security_headers(self):
        self.secure(self.client.post("/api/review", content="private input"), 415)
        self.secure(self.client.post("/api/review", content=b"x" * (256 * 1024 + 1),
                                     headers={"content-type": "application/json"}), 413)

    def test_bad_json_and_types_never_echo_input(self):
        self.secure(self.client.post("/api/review", content='{"text":"private input",',
                                     headers={"content-type": "application/json"}), 422)
        for body in ({"text": "  \n "}, {"text": 123}, {**self.req, "allow_structure": "false"},
                     {**self.req, "required": [1]}, {**self.req, "required": [""]},
                     {**self.req, "required": ["원문에 없는 보호 용어"]},
                     {**self.req, "use_router": True}, {"text": "\ud800"}):
            encoded = json.dumps(body).encode()
            self.secure(self.client.post("/api/review", content=encoded,
                                         headers={"content-type": "application/json"}), 422)

    def test_model_and_unexpected_failures_are_sanitized(self):
        for exception in (ImportError(self.req["text"]), OSError(self.req["text"]), RuntimeError(self.req["text"]),
                          KeyError(self.req["text"])):
            with patch.object(service, "review", side_effect=exception):
                self.secure(self.client.post("/api/review", json=self.req), 503)

    def test_validation_failure_is_sanitized(self):
        with patch.object(service, "review", side_effect=ValueError(self.req["text"])):
            self.secure(self.client.post("/api/review", json=self.req), 422)

    def test_unexpected_response_failure_is_sanitized(self):
        # Serialization failures occur after the worker, at the ASGI boundary.
        with patch.object(service, "review", return_value={"bad": object()}):
            self.secure(self.client.post("/api/review", json=self.req), 500)

    def test_rate_limit_is_bounded_and_health_survives(self):
        other = service.create_app(Limits(requests_per_window=2))
        try:
            client = TestClient(other)
            with patch.object(service, "review", return_value={"ok": True}):
                for _ in range(2):
                    self.assertEqual(client.post("/api/review", json=self.req).status_code, 200)
                response = client.post("/api/review", json=self.req)
                self.secure(response, 429)
                self.assertEqual(response.headers["retry-after"], "60")
                self.assertEqual(client.get("/api/health").status_code, 200)
        finally:
            other.state.engine_runner.executor.shutdown(wait=True)

    def test_no_stored_docs_or_feedback_routes(self):
        for path in ("/api/feedback", "/api/v1/feedback", "/api/v1/editorial/review", "/openapi.json",
                     "/docs", "/private_reference/", "/hwt_engine_v50/data/preferences.jsonl",
                     "/qa/ENGINE_RETEST_RESULTS.txt", "/../WORK_START_PROMPT.md"):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 404)
            self.assertEqual(response.headers["cache-control"], "no-store")

    def test_fragment_cache_is_cleared(self):
        from clre.editorial_rank import bucket
        bucket("private synthetic fragment")
        self.assertGreater(bucket.cache_info().currsize, 0)
        self.assertEqual(self.client.post("/api/review", json=self.req).status_code, 200)
        self.assertEqual(bucket.cache_info().currsize, 0)

    def test_experiments_forced_off(self):
        with patch.object(service, "review", return_value={"ok": True}) as function:
            self.assertEqual(self.client.post("/api/review", json=self.req).status_code, 200)
            # use_router, use_generator stay False; generation off; neural mode = server default.
            self.assertEqual(function.call_args.args[-4:-2], (False, False))
            self.assertEqual(function.call_args.args[-2], "off")
            self.assertIsNone(function.call_args.args[-1])

    def test_structure_default_off_preserves_frame_sentences(self):
        for text in ("결제 내역 검토를 실시했습니다.", "결제 내역에 대한 검토를 진행했습니다."):
            response = self.client.post("/api/review", json={"text": text, "genre": "business"})
            self.assertEqual(response.status_code, 200)
            report = response.json()
            self.assertEqual(report["preview"], text)
            self.assertEqual(report["output"], text)
            self.assertEqual(report["edits"], [])
            self.assertEqual(report["status"], "unchanged")
            self.assertEqual(report["changed_units"], 0)
            self.assertFalse(report["applied"])
            self.assertTrue(all(report["checks"].values()))
            self.assertTrue(all(unit["status"] == "unchanged" for unit in report["units"]))

    def test_structure_off_keeps_safe_edits_and_offsets(self):
        text = "😀 실무 경험을 축적했습니다. 결제 내역에 대한 검토를 진행했습니다."
        request = {"text": text, "genre": "business", "allow_structure": False}
        report = self.client.post("/api/review", json=request).json()
        self.assertEqual(len(report["edits"]), 1)
        self.assertEqual(report["preview"], "😀 실무 경험을 쌓았습니다. 결제 내역에 대한 검토를 진행했습니다.")
        for edit in report["edits"]:
            self.assertFalse(edit["structure"])
            self.assertEqual(text[edit["start"]:edit["end"]], edit["original"])
            self.assertEqual(report["preview"][edit["preview_start"]:edit["preview_end"]], edit["replacement"])
        self.assertEqual(report["changed_units"], 1)
        result = self.client.post("/api/accept", json={**request, "source_sha256": report["source_sha256"],
                                 "selected_ids": [edit["id"] for edit in report["edits"]]}).json()
        self.assertEqual(result["output"], report["preview"])
        self.assertTrue(result["applied"])
        self.assertTrue(all(result["checks"].values()))

    def test_hidden_structure_id_cannot_be_applied(self):
        from clre.unified_editorial import review as engine_review
        text = "결제 내역에 대한 검토를 진행했습니다."
        raw = engine_review(text, "business", False)
        self.assertTrue(raw["edits"][0]["structure"])
        response = self.client.post("/api/accept", json={"text": text, "genre": "business",
                                    "source_sha256": raw["source_sha256"],
                                    "selected_ids": [raw["edits"][0]["id"]]})
        self.secure(response, 422)

    def test_explicit_structure_opt_in_still_uses_engine(self):
        request = {"text": "결제 내역에 대한 검토를 진행했습니다.", "genre": "business", "allow_structure": True}
        report = self.client.post("/api/review", json=request).json()
        self.assertTrue(report["edits"][0]["structure"])
        response = self.client.post("/api/accept", json={**request, "source_sha256": report["source_sha256"],
                                    "selected_ids": [report["edits"][0]["id"]]})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["output"], "결제 내역을 검토했습니다.")

    def test_service_contract_matches_code_and_actual_responses(self):
        artifact = Path(__file__).resolve().parents[1] / "contracts/service.openapi.json"
        self.assertEqual(json.loads(artifact.read_text()), self.app.openapi())
        self.assertEqual(set(self.app.openapi()["paths"]), {"/api/health", "/api/ai-review", "/api/review", "/api/accept",
                                                           "/api/models", "/api/models/status"})
        service.HealthResponse.model_validate(self.client.get("/api/health").json())
        report = self.client.post("/api/review", json=self.req).json()
        service.ReviewResponse.model_validate(report)
        result = self.client.post("/api/accept", json={**self.req, "source_sha256": report["source_sha256"],
                                  "selected_ids": [report["edits"][0]["id"]]}).json()
        service.AcceptResponse.model_validate(result)
        service.ErrorResponse.model_validate(self.client.post("/api/review", json={}).json())


class RawIngress(unittest.IsolatedAsyncioTestCase):
    async def call_gateway(self, chunks=(), headers=(), client=("127.0.0.1", 12345), limits=None, delay=0):
        messages = []
        called = []
        iterator = iter(chunks)

        async def receive():
            if delay:
                await asyncio.sleep(delay)
            return next(iterator, {"type": "http.disconnect"})

        async def send(message):
            messages.append(message)

        async def downstream(scope, receive, send):
            called.append(await receive())
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b"ok"})

        gateway = LocalGateway(downstream, limits or Limits())
        scope = {"type": "http", "method": "POST", "path": "/api/review", "scheme": "http",
                 "client": client, "headers": [(b"host", b"127.0.0.1:8000"),
                 (b"content-type", b"application/json"), *headers]}
        await gateway(scope, receive, send)
        return messages, called

    async def test_chunked_oversize_without_content_length(self):
        messages, called = await self.call_gateway(chunks=[
            {"type": "http.request", "body": b"1234", "more_body": True},
            {"type": "http.request", "body": b"5678", "more_body": False}], limits=Limits(max_body_bytes=6))
        self.assertEqual(messages[0]["status"], 413)
        self.assertFalse(called)

    async def test_bounded_chunked_body_forwarded_once(self):
        messages, called = await self.call_gateway(chunks=[
            {"type": "http.request", "body": b"12", "more_body": True},
            {"type": "http.request", "body": b"34", "more_body": False}])
        self.assertEqual(messages[0]["status"], 200)
        self.assertEqual(called[0]["body"], b"1234")

    async def test_slow_body_timeout(self):
        messages, called = await self.call_gateway(delay=.03, limits=Limits(body_timeout_seconds=.01))
        self.assertEqual(messages[0]["status"], 408)
        self.assertFalse(called)

    async def test_remote_peer_rejected_even_with_local_host(self):
        messages, called = await self.call_gateway(client=("192.0.2.10", 12))
        self.assertEqual(messages[0]["status"], 403)
        self.assertFalse(called)

    async def test_duplicate_host_rejected(self):
        messages, _ = await self.call_gateway(headers=[(b"host", b"localhost")])
        self.assertEqual(messages[0]["status"], 403)

    async def test_malformed_and_ambiguous_content_length(self):
        for headers in ([(b"content-length", b"-1")], [(b"content-length", b"no")],
                        [(b"content-length", b"0"), (b"content-length", b"0")],
                        [(b"content-length", b"0"), (b"transfer-encoding", b"chunked")]):
            messages, called = await self.call_gateway(headers=headers)
            self.assertEqual(messages[0]["status"], 400)
            self.assertFalse(called)

    async def test_content_length_mismatch(self):
        messages, called = await self.call_gateway(headers=[(b"content-length", b"1")], chunks=[
            {"type": "http.request", "body": b"1234", "more_body": False}])
        self.assertEqual(messages[0]["status"], 400)
        self.assertFalse(called)

    async def test_disconnect_stops_before_engine(self):
        messages, called = await self.call_gateway(chunks=[{"type": "http.disconnect"}])
        self.assertFalse(messages)
        self.assertFalse(called)


class EngineCapacity(unittest.IsolatedAsyncioTestCase):
    async def test_timeout_retains_capacity_until_worker_finishes(self):
        runner = service.EngineRunner(Limits(engine_workers=1, engine_timeout_seconds=.02))
        release = threading.Event()
        finished = threading.Event()

        def blocked():
            release.wait(2)
            finished.set()
            return {"done": True}

        try:
            with self.assertRaises(service.HTTPException) as timeout:
                await runner.run(blocked)
            self.assertEqual(timeout.exception.status_code, 503)
            with self.assertRaises(service.HTTPException) as capacity:
                await runner.run(lambda: {"never": True})
            self.assertEqual(capacity.exception.status_code, 503)
            release.set()
            await asyncio.to_thread(finished.wait, 1)
            await asyncio.sleep(.01)
            self.assertEqual(await runner.run(lambda: {"done": True}), {"done": True})
        finally:
            release.set()
            runner.executor.shutdown(wait=True)

    async def test_cancelled_http_work_retains_capacity(self):
        runner = service.EngineRunner(Limits(engine_workers=1))
        started = threading.Event()
        release = threading.Event()

        def blocked():
            started.set()
            release.wait(2)
            return True

        task = asyncio.create_task(runner.run(blocked))
        try:
            await asyncio.to_thread(started.wait, 1)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            with self.assertRaises(service.HTTPException):
                await runner.run(lambda: True)
        finally:
            release.set()
            runner.executor.shutdown(wait=True)


if __name__ == "__main__":
    unittest.main()
