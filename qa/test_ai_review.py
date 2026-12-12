"""Synthetic one-shot AI review checks. No real accounts or network."""
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from qa.test_accounts import FakeBackend, HOST, ORIGIN
from qa.test_document_intake_retired import Counters, asgi_call
from web_starter.accounts import build_router
from web_starter.app import create_app
from web_starter.config import Deployment

PATH = "/api/ai-review"
CONSENT = (b"x-ai-consent", b"review-once-v1")
TEXT = "저는 실무 경험을 축적했습니다."


class AIReview(unittest.TestCase):
    def test_consent_before_body(self):
        app = create_app()
        for headers in ([], [(CONSENT[0], b"false")], [CONSENT, CONSENT]):
            counts = Counters()
            status, response, _ = asgi_call(app, "POST", PATH, headers, counts)
            self.assertEqual((status, counts.receive), (403, 0))
            self.assertEqual(response["cache-control"], "no-store")

    def test_real_ranker_and_protection(self):
        with TestClient(create_app()) as client:
            headers = {"X-AI-Consent": "review-once-v1"}
            payload = {"text": TEXT, "genre": "resume"}
            with patch("hwt_orchestrator.orchestrator.active_models", side_effect=ValueError):
                response = client.post(PATH, headers=headers, json=payload)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.headers["cache-control"], "no-store")
                self.assertEqual(response.json()["preview"], "저는 실무 경험을 쌓았습니다.")
                self.assertIn("neural_stage_unavailable:ValueError", response.json()["warnings"])
                protected = client.post(PATH, headers=headers, json={**payload, "required": [TEXT]})
                self.assertEqual(protected.json()["edits"], [])
            self.assertEqual(client.post(PATH, json=payload).status_code, 403)
            self.assertEqual(client.post("/api/review", headers=headers, json=payload).status_code, 410)

    def test_signed_in_and_origin(self):
        backend = FakeBackend()
        deployment = Deployment(hosted=True, allowed_hosts=frozenset({HOST}),
                                allowed_origins=frozenset({ORIGIN}), accounts=True)
        app = create_app(deployment=deployment, account_router=build_router(lambda: backend))
        headers = {"Origin": ORIGIN, "X-AI-Consent": "review-once-v1", "Authorization": "Bearer good"}
        with TestClient(app, base_url="https://" + HOST) as client, patch("web_starter.app.review") as engine:
            engine.return_value = {"status": "ok", "edits": []}
            for override, code in [({"Origin": "https://other.example"}, 403),
                                   ({"Authorization": "Bearer invalid"}, 401), ({"Authorization": ""}, 401),
                                   ({"X-AI-Consent": "false"}, 403), ({}, 200)]:
                response = client.post(PATH, headers={**headers, **override}, json={"text": TEXT})
                self.assertEqual(response.status_code, code)
            engine.assert_called_once_with(TEXT, "general", False, [], False, False, "off", "standard")
