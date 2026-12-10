"""Retired document intake and statistics hygiene against the Firestore emulator.

Synthetic data only. Run with qa/run_emulator_tests.sh.
"""
import contextlib
import io
import json
import logging
import os
import unittest
import urllib.request
import uuid

from fastapi.testclient import TestClient

from qa.test_members_emulator import FakeAuth, HOST, ORIGIN, PROJECT, SIGNUP
from web_starter import app as service
from web_starter.accounts import FirebaseBackend, InvalidToken, build_router
from web_starter.config import Deployment
from web_starter.members import POLICY_VERSIONS

EMULATOR = os.getenv("FIRESTORE_EMULATOR_HOST")
# Strings sent by clients (must never be stored, returned or logged).
ATTACK = ("합성원문-K9X 비공개 실적 42억", "합성_고객문서_K9X.docx", "합성교정결과-K9X 완료했습니다", "K9X")
# A legacy document that already existed before the retirement.
LEGACY_TEXT, LEGACY_TITLE = "기존보관문서-L3M 본문", "기존보관-L3M"


def walk(db):
    """Every stored document's data as JSON text, including subcollections."""
    def docs(coll):
        for doc in coll.stream():
            yield doc.reference.path, json.dumps(doc.to_dict() or {}, ensure_ascii=False, default=str)
            for sub in doc.reference.collections():
                yield from docs(sub)
    for coll in db.collections():
        yield from docs(coll)


@unittest.skipUnless(EMULATOR, "Firestore emulator not running (use qa/run_emulator_tests.sh)")
class RetiredIntakeOnFirestore(unittest.TestCase):
    def setUp(self):
        from google.cloud import firestore
        req = urllib.request.Request(
            f"http://{EMULATOR}/emulator/v1/projects/{PROJECT}/databases/(default)/documents", method="DELETE")
        urllib.request.urlopen(req).read()
        self.db = firestore.Client(project=PROJECT)
        self.db.collection("plans").document("free").set(
            {"name": "free", "active": True, "sortOrder": 0, "version": 1,
             "limits": {"monthlyReviews": 3, "monthlyChars": 100000, "maxCharsPerReview": 20000,
                        "maxDocuments": 2, "generation": False}})
        self.auth = FakeAuth()
        backend = FirebaseBackend(auth=self.auth, db=self.db)
        backend.verify = lambda token: self._verify(token)
        router = build_router(lambda: backend, enforce_quota=True, traffic=True)
        self.app = service.create_app(deployment=Deployment(
            hosted=True, allowed_hosts=frozenset({HOST}), allowed_origins=frozenset({ORIGIN}), accounts=True,
            traffic=True), account_router=router)
        self.client = TestClient(self.app, client=("203.0.113.7", 5000))
        for who in ("alice", "admin"):
            self.assertEqual(self.call("POST", "/api/session", who, SIGNUP).status_code, 200)
        r = self.call("POST", "/api/account/consents", "alice", {
            "purpose": "document_storage", "policy_version": POLICY_VERSIONS["document_storage"], "decision": "granted"})
        self.assertEqual(r.status_code, 200, r.text)
        from datetime import datetime, timezone
        now = datetime.now(timezone.utc)
        self.db.collection("users").document("alice1").collection("documents").document("legacy1").set(
            {"title": LEGACY_TITLE, "text": LEGACY_TEXT, "output": LEGACY_TEXT, "version": 1, "genre": "resume",
             "createdAt": now, "updatedAt": now})
        self.db.collection("users").document("alice1").set(
            {"preferences": {"default_genre": "resume", "protected_terms": ["기존용어-L3M"]}}, merge=True)

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def _verify(self, token):
        if token not in self.auth.tokens:
            raise InvalidToken
        return self.auth.tokens[token]

    def call(self, method, path, who=None, body=None):
        h = {"host": HOST, "origin": ORIGIN}
        if who:
            h["authorization"] = "Bearer " + who
        return self.client.request(method, path, json=body, headers=h)

    def snapshot(self):
        return dict(walk(self.db))

    def test_retired_paths_write_nothing_and_meter_nothing(self):
        before = self.snapshot()
        out, err = io.StringIO(), io.StringIO()
        handler = logging.StreamHandler(out)
        logging.getLogger().addHandler(handler)
        try:
            with contextlib.redirect_stdout(err), contextlib.redirect_stderr(err):
                for who in (None, "alice", "forged"):
                    for method, path, body in (
                            ("POST", "/api/review", {"text": ATTACK[0], "genre": "resume"}),
                            ("POST", "/api/accept", {"text": ATTACK[0], "source_sha256": "0" * 64,
                                                     "selected_ids": []}),
                            ("POST", "/api/documents", {"title": ATTACK[1], "text": ATTACK[0],
                                                        "source_sha256": "0" * 64, "selected_ids": []}),
                            ("PATCH", "/api/documents/legacy1", {"title": ATTACK[1], "expected_version": 1}),
                            ("POST", "/api/review/", {"text": ATTACK[2]})):
                        r = self.call(method, path, who, body)
                        self.assertEqual(r.status_code, 410, (who, method, path))
                        for s in ATTACK:
                            self.assertNotIn(s, r.text)
        finally:
            logging.getLogger().removeHandler(handler)
        self.assertEqual(self.snapshot(), before)  # no document, usage, reservation or log written
        for s in ATTACK:
            self.assertNotIn(s, out.getvalue() + err.getvalue())

    def test_legacy_documents_can_still_be_read_and_deleted(self):
        listing = self.call("GET", "/api/documents", "alice")
        self.assertEqual(listing.status_code, 200, listing.text)
        self.assertIn("legacy1", json.dumps(listing.json()))
        one = self.call("GET", "/api/documents/legacy1", "alice")
        self.assertEqual(one.status_code, 200, one.text)
        self.assertEqual(self.call("DELETE", "/api/documents/legacy1", "alice").status_code, 200)
        self.assertFalse(self.db.collection("users").document("alice1").collection("documents")
                         .document("legacy1").get().exists)

    def test_preferences_refuse_new_terms_and_keep_legacy(self):
        r = self.call("PUT", "/api/account/preferences", "alice",
                      {"default_genre": "business", "allow_structure": False, "generation_mode": "off",
                       "protected_terms": [ATTACK[1]]})
        self.assertEqual(r.status_code, 422)
        self.assertNotIn(ATTACK[1], r.text)
        r = self.call("PUT", "/api/account/preferences", "alice",
                      {"default_genre": "business", "allow_structure": False, "generation_mode": "off",
                       "protected_terms": []})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["default_genre"], r.json()["protected_terms"]), ("business", ["기존용어-L3M"]))
        stored = self.db.collection("users").document("alice1").get().to_dict()["preferences"]
        self.assertEqual(stored["protected_terms"], ["기존용어-L3M"])  # legacy data not deleted
        self.assertNotIn(ATTACK[1], json.dumps(stored, ensure_ascii=False))

    def test_statistics_accept_only_enumerated_values(self):
        def event(**extra):
            body = {"version": 1, "consent_version": 1, "event_id": str(uuid.uuid4()),
                    "session_id": "65c58d01-0b2d-4250-9011-721b94b1af24", "kind": "click", "page": "editor",
                    "source": "naver", "action": "review", **extra}
            return self.client.post("/api/traffic/events", json=body, headers={"host": HOST, "origin": ORIGIN})
        self.assertEqual(event().status_code, 204)                                   # counted
        self.assertEqual(event(file_name=ATTACK[1]).status_code, 422)                 # extra property
        self.assertEqual(event(text=ATTACK[0]).status_code, 422)
        self.assertEqual(event(referrer="https://example.com/?q=" + ATTACK[3]).status_code, 422)
        self.assertEqual(event(action=ATTACK[2]).status_code, 422)                    # free text action
        self.assertEqual(event(page="https://factaiwrite.web.app/#editor").status_code, 422)
        self.assertEqual(event(source="https://search.example/?q=" + ATTACK[3]).status_code, 422)
        report = self.call("GET", "/api/admin/traffic?days=7", "admin")
        self.assertEqual(report.status_code, 200, report.text)
        self.assertEqual(report.json()["clicks"], [{"page": "editor", "action": "review", "guest": 1, "member": 0}])
        dump = "\n".join(self.snapshot().values()) + report.text
        for s in ATTACK:
            self.assertNotIn(s, dump)
        for admin_path in ("/api/admin/accounts?q=", "/api/admin/revenue?days=7", "/api/admin/policies"):
            body = self.call("GET", admin_path, "admin").text
            for s in ATTACK:
                self.assertNotIn(s, body, admin_path)


if __name__ == "__main__":
    unittest.main()
