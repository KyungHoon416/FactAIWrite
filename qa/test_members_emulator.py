"""Member data API against the Firestore emulator (real transactions and queries).

Run with:  qa/run_emulator_tests.sh
Skipped unless FIRESTORE_EMULATOR_HOST is set. Auth is a local stand-in; the
engine is the real frozen engine. Only synthetic text is used.
"""
import importlib
import os
import unittest
import urllib.request
import uuid

from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.testclient import TestClient

service = importlib.import_module("web_starter.app")
from web_starter.accounts import FirebaseBackend, InvalidToken, build_router
from web_starter.config import Deployment
from web_starter.members import POLICY_VERSIONS

EMULATOR = os.getenv("FIRESTORE_EMULATOR_HOST")
PROJECT = os.getenv("GCLOUD_PROJECT", "demo-hwt")
ORIGIN = "https://factaiwrite.web.app"
HOST = "hwt-api-123.asia-northeast3.run.app"
SIGNUP = {"signup_acknowledgement": {
    "version": "2.0", "age_15_or_older": True, "terms_agreed": True, "privacy_agreed": False, "marketing": False,
    "channels": {"email": False, "sms": False, "kakao": False, "app_push": False}}}
TEXT = "실무 경험을 축적했습니다. 자료를 검토하여 전달했습니다."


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


class FakeAuth:
    def __init__(self):
        self.tokens = {
            "alice": {"uid": "alice1", "email": "alice@id.factaiwrite.web.app"},
            "bob": {"uid": "bob1", "email": "bob@id.factaiwrite.web.app"},
            "admin": {"uid": "admin1", "email": "boss@id.factaiwrite.web.app", "role": "admin"},
        }
        self.deleted = []

    def verify_id_token(self, token, check_revoked=True):
        if token not in self.tokens:
            raise ValueError("bad token")
        return self.tokens[token]

    def delete_user(self, uid):
        self.deleted.append(uid)

    def update_user(self, uid, **kwargs):
        pass

    def revoke_refresh_tokens(self, uid):
        pass

    # Exception types referenced by FirebaseBackend.verify
    InvalidIdTokenError = ExpiredIdTokenError = RevokedIdTokenError = UserDisabledError = type("E", (Exception,), {})
    CertificateFetchError = type("C", (Exception,), {})


@unittest.skipUnless(EMULATOR, "Firestore emulator not running (use qa/run_emulator_tests.sh)")
class MemberData(unittest.TestCase):
    ENFORCE = True

    def setUp(self):
        from google.cloud import firestore
        req = urllib.request.Request(
            f"http://{EMULATOR}/emulator/v1/projects/{PROJECT}/databases/(default)/documents", method="DELETE")
        urllib.request.urlopen(req).read()
        self.db = firestore.Client(project=PROJECT)
        for code, limits, active in (
                ("free", {"monthlyReviews": 3, "monthlyChars": 100000, "maxCharsPerReview": 20000,
                          "maxDocuments": 2, "generation": False}, True),
                ("plus", {"monthlyReviews": 100, "monthlyChars": 1000000, "maxCharsPerReview": 20000,
                          "maxDocuments": 50, "generation": True}, True)):
            self.db.collection("plans").document(code).set(
                {"name": code, "limits": limits, "active": active, "sortOrder": 0, "version": 1})
        self.auth = FakeAuth()
        backend = FirebaseBackend(auth=self.auth, db=self.db)
        backend.verify = lambda token: self._verify(token)

        async def engine_accept(req):
            # Same error mapping as the production EngineRunner.
            try:
                return await run_in_threadpool(service.accept, req.text, req.selected_ids, req.source_sha256, req.genre,
                                               req.allow_structure, req.required, False, False, req.generation_mode)
            except ValueError:
                raise HTTPException(422, "입력값 또는 편집 선택을 확인해 주세요.") from None

        router = build_router(lambda: backend, engine_accept=engine_accept, accept_model=service.Accept,
                              enforce_quota=self.ENFORCE)
        self.app = service.create_app(deployment=Deployment(
            hosted=True, allowed_hosts=frozenset({HOST}), allowed_origins=frozenset({ORIGIN}), accounts=True),
            account_router=router)
        self.client = TestClient(self.app, client=("203.0.113.7", 5000))
        for who in ("alice", "bob", "admin"):
            self.assertEqual(self.call("POST", "/api/session", who, SIGNUP).status_code, 200)

    def test_public_operator_admin_write_and_conflict(self):
        public = "/api/operator-info"
        admin = "/api/admin/operator-info"
        initial = self.client.get(public, headers={"host": HOST}).json()
        update = {**initial, "phone": "02-000-0000", "email": "privacy@example.test", "representative": "합성 대표"}
        self.assertEqual(self.call("PUT", admin, None, update).status_code, 401)
        self.assertEqual(self.call("PUT", admin, "alice", update).status_code, 403)
        self.assertEqual(self.call("PUT", admin, "admin", {**update, "email":"bad"}).status_code, 422)
        saved = self.call("PUT", admin, "admin", update)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json(), {**update, "version": 1})
        self.assertEqual(self.client.get(public, headers={"host": HOST}).json(), saved.json())
        self.assertEqual(self.call("PUT", admin, "admin", update).status_code, 409)
        self.assertEqual(self.call("PUT", admin, "admin", {**saved.json(), "phone":""}).json()["phone"], "")

    def test_old_signup_form_needs_refresh_but_existing_member_can_sign_in(self):
        self.auth.tokens["legacy"] = {"uid": "legacy", "firebase": {"sign_in_provider": "google.com"}}
        choices = {"version": "1.0", "marketing": True, "email": True, "sms": False, "kakao": False}
        old = {"version": "1.0", "notice_read": True, "choices": choices}
        ref = self.db.collection("users").document("legacy")
        response = self.call("POST", "/api/session", "legacy", {"signup_acknowledgement": old})
        self.assertEqual(response.status_code, 428)
        self.assertIn("새로고침", response.json()["detail"])
        self.assertFalse(ref.get().exists)

        ref.set({"status": "active", "planCode": "free", "signupAcknowledgement": old, "marketingChoices": choices})
        response = self.call("POST", "/api/session", "legacy", {})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["marketing_choices"], choices)
        self.assertEqual(ref.get().to_dict()["signupAcknowledgement"], old)

    def test_signup_advertising_consent_leaves_delivery_channels_off(self):
        self.auth.tokens["signup"] = {"uid": "signup", "firebase": {"sign_in_provider": "google.com"}}
        receipt = {"version": "2.1", "age_15_or_older": True, "terms_agreed": True,
                   "privacy_agreed": False, "marketing": True, "advertising": True}
        def session(data):
            return self.call("POST", "/api/session", "signup", {"signup_acknowledgement": data})

        for key in ("age_15_or_older", "terms_agreed"):
            self.assertEqual(session({**receipt, key: False}).status_code, 422)
        self.assertEqual(session({**receipt, "channels": SIGNUP["signup_acknowledgement"]["channels"]}).status_code, 422)
        response = session(receipt)
        self.assertEqual(response.status_code, 200, response.text)
        stored = self.db.collection("users").document("signup").get().to_dict()["signupAcknowledgement"]
        self.assertTrue(stored.pop("recordedAt"))
        self.assertEqual(stored, receipt)
        choices = response.json()["marketing_choices"]
        self.assertTrue(choices["marketing"] and choices["advertising"])
        for channel in ("email", "sms", "kakao", "app_push"):
            self.assertFalse(choices[channel])
        selected = {"version": "1.0", "marketing": True, "advertising": True,
                    "email": True, "sms": False, "kakao": False, "app_push": True}
        def update(values):
            return self.call("PUT", "/api/account/marketing", "signup", values)
        for key in ("marketing", "advertising"):
            self.assertEqual(update({**selected, key: False}).status_code, 422)
        self.assertEqual(update(selected).status_code, 200)
        current = self.call("POST", "/api/session", "signup", {}).json()["marketing_choices"]
        self.assertEqual({key: current[key] for key in selected}, selected)
        withdrawn = {**selected, "advertising": False, "email": False, "app_push": False}
        self.assertEqual(update(withdrawn).status_code, 200)
        current = self.call("POST", "/api/session", "signup", {}).json()["marketing_choices"]
        self.assertEqual({key: current[key] for key in withdrawn}, withdrawn)
        self.assertTrue(self.db.collection("users").document("signup").get().to_dict()["signupAcknowledgement"]["advertising"])

    def test_signup_acknowledgement_and_channel_withdrawal(self):
        self.auth.tokens["new"] = {"uid": "new", "firebase": {"sign_in_provider": "google.com"}}
        def session(body):
            return self.call("POST", "/api/session", "new", body)
        ref = self.db.collection("users").document("new")
        self.assertEqual(session({}).status_code, 428)
        self.assertFalse(ref.get().exists)
        ack = SIGNUP["signup_acknowledgement"]
        for key in ("age_15_or_older", "terms_agreed"):
            self.assertEqual(session({"signup_acknowledgement": {**ack, key: False}}).status_code, 422)
        self.assertFalse(ref.get().exists)
        selected = {**ack, "channels": {**ack["channels"], "app_push": True}}
        self.assertEqual(session({"signup_acknowledgement": selected}).status_code, 200)
        original = ref.get().to_dict()["signupAcknowledgement"]
        self.assertTrue(original["recordedAt"])
        self.assertEqual({key: original[key] for key in selected}, selected)
        choices = {"version": "1.0", "marketing": False, **ack["channels"]}
        active = session({}).json()["marketing_choices"]
        self.assertEqual({key: active[key] for key in choices}, choices)
        def update(data):
            return self.call("PUT", "/api/account/marketing", "new", data)
        self.assertEqual(update({**choices, "sms": True}).status_code, 422)
        self.assertEqual(update({**choices, "app_push": True}).status_code, 422)
        self.assertEqual(update({**choices, "marketing": True, "email": True, "app_push": True}).status_code, 200)
        active = session({}).json()["marketing_choices"]
        self.assertTrue(active["email"] and active["app_push"])
        self.assertEqual(update(choices).status_code, 200)
        active = session({}).json()["marketing_choices"]
        self.assertFalse(active["email"] or active["app_push"])
        self.assertEqual(ref.get().to_dict()["signupAcknowledgement"], original)

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def _verify(self, token):
        if token not in self.auth.tokens:
            raise InvalidToken
        return self.auth.tokens[token]

    def call(self, method, path, who=None, body=None, headers=None):
        h = {"host": HOST, "origin": ORIGIN, **(headers or {})}
        if who:
            h["authorization"] = "Bearer " + who
        return self.client.request(method, path, json=body, headers=h)

    def review(self, who="alice", text=TEXT, **extra):
        return self.call("POST", "/api/review", who, {"text": text, "genre": "resume", **extra})

    def grant(self, who, purpose):
        r = self.call("POST", "/api/account/consents", who,
                      {"purpose": purpose, "policy_version": POLICY_VERSIONS[purpose], "decision": "granted"})
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()

    def save(self, who="alice", title="첫 문서"):
        report = self.review(None).json()  # anonymous review: keep the member quota out of document tests
        return self.call("POST", "/api/documents", who, {
            "title": title, "text": TEXT, "genre": "resume", "source_sha256": report["source_sha256"],
            "selected_ids": [report["edits"][0]["id"]]})

    # -- usage / quota ---------------------------------------------------------
    def test_member_reviews_are_metered_and_capped(self):
        for _ in range(3):
            self.assertEqual(self.review().status_code, 200)
        usage = self.call("GET", "/api/usage", "alice").json()
        self.assertEqual((usage["review_count"], usage["chars"], usage["reserved_count"]), (3, 3 * len(TEXT), 0))
        self.assertEqual(usage["limits"]["monthlyReviews"], 3)
        over = self.review()
        self.assertEqual(over.status_code, 429)
        self.assertIn("분석 횟수", over.json()["detail"])
        # Anonymous use is not metered against anyone; bob's quota is separate.
        self.assertEqual(self.review(who=None).status_code, 200)
        self.assertEqual(self.review(who="bob").status_code, 200)
        self.assertEqual(self.call("GET", "/api/usage", "alice").json()["review_count"], 3)

    def test_bad_token_is_not_treated_as_anonymous(self):
        self.assertEqual(self.review(who="mallory").status_code, 401)

    def test_idempotency_key_prevents_double_count(self):
        key = {"idempotency-key": "abcdef0123456789"}
        first = self.call("POST", "/api/review", "alice", {"text": TEXT}, key)
        again = self.call("POST", "/api/review", "alice", {"text": TEXT}, key)
        self.assertEqual((first.status_code, again.status_code), (200, 409))
        self.assertEqual(self.call("GET", "/api/usage", "alice").json()["review_count"], 1)

    def test_plan_features_and_admin_grant(self):
        self.assertEqual(self.review(generation_mode="suggest").status_code, 403)
        self.assertEqual(self.call("POST", "/api/admin/accounts/alice1/plan", "alice",
                                   {"plan_code": "plus", "reason": "x"}).status_code, 403)
        r = self.call("POST", "/api/admin/accounts/alice1/plan", "admin", {"plan_code": "plus", "reason": "베타 테스터"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["plan_code"], r.json()["source"]), ("plus", "admin_grant"))
        self.assertEqual(self.review(generation_mode="suggest").status_code, 200)
        self.assertEqual(self.call("POST", "/api/admin/accounts/alice1/plan", "admin",
                                   {"plan_code": "nope", "reason": "x"}).status_code, 404)
        audit = [d.to_dict() for d in self.db.collection("adminAuditLogs").stream()]
        self.assertEqual([(a["action"], a["before"], a["after"]) for a in audit], [("plan_change", "free", "plus")])
        ent = self.db.collection("entitlements").document("alice1").get().to_dict()
        self.assertEqual(ent["planCode"], "plus")

    # -- documents --------------------------------------------------------------
    def test_document_requires_consent_and_stores_revalidated_result(self):
        self.assertEqual(self.save().status_code, 403)
        self.grant("alice", "document_storage")
        r = self.save()
        self.assertEqual(r.status_code, 201, r.text)
        doc = r.json()
        self.assertEqual(doc["result_text"], "실무 경험을 쌓았습니다. 자료를 검토하여 전달했습니다.")
        self.assertEqual(doc["source_text"], TEXT)
        self.assertEqual(doc["version"], 1)
        # Bob cannot see alice's document.
        self.assertEqual(self.call("GET", f"/api/documents/{doc['id']}", "bob").status_code, 404)
        listed = self.call("GET", "/api/documents", "alice").json()
        self.assertEqual([d["id"] for d in listed["documents"]], [doc["id"]])
        self.assertNotIn("source_text", listed["documents"][0])

    def test_tampered_selection_is_rejected(self):
        self.grant("alice", "document_storage")
        report = self.review(None).json()
        r = self.call("POST", "/api/documents", "alice", {
            "title": "x", "text": TEXT, "source_sha256": "0" * 64, "selected_ids": [report["edits"][0]["id"]]})
        self.assertEqual(r.status_code, 422)
        self.assertEqual(self.call("GET", "/api/documents", "alice").json()["documents"], [])

    def test_rename_conflict_delete_and_limit(self):
        self.grant("alice", "document_storage")
        doc = self.save().json()
        renamed = self.call("PATCH", f"/api/documents/{doc['id']}", "alice", {"title": "새 제목", "expected_version": 1})
        self.assertEqual((renamed.status_code, renamed.json()["version"]), (200, 2))
        stale = self.call("PATCH", f"/api/documents/{doc['id']}", "alice", {"title": "늦은 수정", "expected_version": 1})
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(self.save(title="둘째").status_code, 201)
        self.assertEqual(self.save(title="셋째").status_code, 429)  # free maxDocuments=2 in this test
        self.assertEqual(self.call("DELETE", f"/api/documents/{doc['id']}", "alice").status_code, 200)
        self.assertEqual(self.call("DELETE", f"/api/documents/{doc['id']}", "alice").status_code, 404)
        self.assertEqual(self.save(title="다시").status_code, 201)

    def test_withdrawing_storage_consent_deletes_documents(self):
        self.grant("alice", "document_storage")
        self.save()
        r = self.call("POST", "/api/account/consents", "alice",
                      {"purpose": "document_storage", "policy_version": POLICY_VERSIONS["document_storage"],
                       "decision": "withdrawn"})
        self.assertEqual((r.status_code, r.json()["removed"]), (200, 1))
        self.assertFalse(r.json()["consents"]["document_storage"]["granted"])
        self.assertEqual(self.call("GET", "/api/documents", "alice").json()["documents"], [])
        self.assertEqual(self.save().status_code, 403)
        history = self.call("GET", "/api/account/consents", "alice").json()["history"]
        self.assertEqual([h["decision"] for h in history], ["withdrawn", "granted"])

    def test_stale_policy_version_rejected(self):
        r = self.call("POST", "/api/account/consents", "alice",
                      {"purpose": "document_storage", "policy_version": "2000-01-01", "decision": "granted"})
        self.assertEqual(r.status_code, 409)

    # -- preferences, feedback, support -----------------------------------------
    def test_preferences_round_trip(self):
        self.assertEqual(self.call("GET", "/api/account/preferences", "alice").json()["default_genre"], "general")
        # Protected terms come from documents and are no longer accepted (browser-only editor).
        body = {"default_genre": "resume", "allow_structure": False, "generation_mode": "off",
                "protected_terms": [" 삼성전자 ", "삼성전자", "KPI"]}
        self.assertEqual(self.call("PUT", "/api/account/preferences", "alice", body).status_code, 422)
        body["protected_terms"] = []
        r = self.call("PUT", "/api/account/preferences", "alice", body)
        self.assertEqual((r.status_code, r.json()["protected_terms"]), (200, []))
        self.assertEqual(self.call("GET", "/api/account/preferences", "alice").json()["default_genre"], "resume")
        self.assertEqual(self.call("PUT", "/api/account/preferences", "alice", {**body, "theme": "x"}).status_code, 422)

    def test_feedback_requires_consent_and_holds_no_text(self):
        event = {"engine_version": "5.0.0", "events": [{"rule": "experience", "decision": "accepted"}]}
        self.assertEqual(self.call("POST", "/api/feedback", "alice", event).status_code, 403)
        self.grant("alice", "feedback_stats")
        self.assertEqual(self.call("POST", "/api/feedback", "alice", event).json(), {"stored": 1})
        stored = [d.to_dict() for d in self.db.collection("feedbackEvents").stream()]
        self.assertEqual(set(stored[0]) - {"createdAt", "retentionUntil"},
                         {"uid", "rule", "source", "decision", "engineVersion"})
        bad = {"engine_version": "5.0.0", "events": [{"rule": "실무 경험을 축적했습니다", "decision": "accepted"}]}
        self.assertEqual(self.call("POST", "/api/feedback", "alice", bad).status_code, 422)
        self.call("POST", "/api/account/consents", "alice", {"purpose": "feedback_stats",
                  "policy_version": POLICY_VERSIONS["feedback_stats"], "decision": "withdrawn"})
        self.assertEqual(list(self.db.collection("feedbackEvents").stream()), [])

    def test_feedback_keeps_neural_source(self):
        # One accepted particle correction, one rejected, one rejected rule edit.
        body = {"engine_version": "5.0.0", "events": [
            {"rule": "neural_correction", "source": "neural", "decision": "accepted"},
            {"rule": "neural_correction", "source": "neural", "decision": "rejected"},
            {"rule": "cooperation", "source": "rule", "decision": "rejected"}]}

        def stored(uid):
            return sorted((d["rule"], d["source"], d["decision"]) for d in
                          (s.to_dict() for s in self.db.collection("feedbackEvents").stream()) if d["uid"] == uid)

        # Without consent: 403 and nothing written.
        self.assertEqual(self.call("POST", "/api/feedback", "bob", body).status_code, 403)
        self.assertEqual(list(self.db.collection("feedbackEvents").stream()), [])
        self.grant("alice", "feedback_stats")
        r = self.call("POST", "/api/feedback", "alice", body)
        self.assertEqual((r.status_code, r.json()), (201, {"stored": 3}))
        self.assertEqual(stored("alice1"), [("cooperation", "rule", "rejected"),
                                            ("neural_correction", "neural", "accepted"),
                                            ("neural_correction", "neural", "rejected")])
        for doc in self.db.collection("feedbackEvents").stream():
            self.assertEqual(set(doc.to_dict()) - {"createdAt", "retentionUntil"},
                             {"uid", "rule", "source", "decision", "engineVersion"})
        self.assertEqual(self.call("GET", "/api/feedback/summary", "alice").json(),
                         {"counts": {"accepted": 1, "rejected": 2}})
        # Existing generator events and old clients that omit source still work.
        legacy = {"engine_version": "5.0.0", "events": [
            {"rule": "neural_generation", "source": "generator", "decision": "rejected"},
            {"rule": "experience", "decision": "accepted"}]}
        self.assertEqual(self.call("POST", "/api/feedback", "alice", legacy).status_code, 201)
        self.assertIn(("neural_generation", "generator", "rejected"), stored("alice1"))
        self.assertIn(("experience", "rule", "accepted"), stored("alice1"))
        # Unknown source and over-limit batches are rejected without writing.
        before = len(stored("alice1"))
        unknown = {"engine_version": "5.0.0", "events": [{"rule": "x", "source": "unknown", "decision": "accepted"}]}
        self.assertEqual(self.call("POST", "/api/feedback", "alice", unknown).status_code, 422)
        too_many = {"engine_version": "5.0.0",
                    "events": [{"rule": "x", "source": "neural", "decision": "accepted"}] * 51}
        self.assertEqual(self.call("POST", "/api/feedback", "alice", too_many).status_code, 422)
        self.assertEqual(len(stored("alice1")), before)
        self.assertEqual(stored("bob1"), [])

    # -- admin operations dashboard ----------------------------------------------
    def test_admin_revenue_sums_krw_payments_in_window(self):
        from datetime import datetime, timedelta, timezone
        now = datetime.now(timezone.utc)
        pay = self.db.collection("payments")
        pay.document("p1").set({"uid": "alice1", "amount": 9900, "currency": "KRW", "status": "paid",
                                "paidAt": now - timedelta(days=1), "createdAt": now - timedelta(days=1)})
        pay.document("p2").set({"uid": "bob1", "amount": 4000, "currency": "KRW", "status": "paid",
                                "paidAt": now - timedelta(days=10), "createdAt": now - timedelta(days=10),
                                "refundedAmount": 1000, "refundedAt": now - timedelta(days=2)})
        pay.document("p3").set({"uid": "bob1", "amount": 5, "currency": "USD", "status": "paid",
                                "paidAt": now - timedelta(days=1), "createdAt": now - timedelta(days=1)})
        self.assertEqual(self.call("GET", "/api/admin/revenue?days=7", "alice").status_code, 403)
        week = self.call("GET", "/api/admin/revenue?days=7", "admin").json()
        self.assertEqual((week["currency"], week["approved"], week["refunded"], week["net"]), ("KRW", 9900, 1000, 8900))
        self.assertEqual(week["skipped_records"], 1)
        month = self.call("GET", "/api/admin/revenue?days=30", "admin").json()
        self.assertEqual((month["approved"], month["refunded"], month["net"]), (13900, 1000, 12900))
        self.assertEqual(self.call("GET", "/api/admin/revenue?days=0", "admin").status_code, 422)
        self.assertEqual(self.call("GET", "/api/admin/revenue?days=91", "admin").status_code, 422)

    def test_admin_accounts_include_payment_status_and_review_totals(self):
        from datetime import datetime, timedelta, timezone
        now = datetime.now(timezone.utc)
        usage = self.db.collection("users").document("alice1").collection("usage")
        usage.document("2026-11").set({"reviewCount": 3, "chars": 100})
        usage.document("2026-12").set({"reviewCount": 2, "chars": 50})
        pay = self.db.collection("payments")
        pay.document("old").set({"uid": "alice1", "amount": 9900, "currency": "KRW", "status": "paid",
                                 "createdAt": now - timedelta(days=40)})
        pay.document("new").set({"uid": "alice1", "amount": 9900, "currency": "KRW", "status": "paid",
                                 "refundedAmount": 3000, "createdAt": now - timedelta(days=1)})
        rows = {a["username"]: a for a in self.call("GET", "/api/admin/accounts?q=", "admin").json()["accounts"]}
        self.assertEqual((rows["alice"]["payment_status"], rows["alice"]["total_review_count"]), ("partial_refund", 5))
        self.assertEqual((rows["bob"]["payment_status"], rows["bob"]["total_review_count"]), ("unpaid", 0))
        self.assertNotIn("amount", rows["alice"])

    def test_admin_policies_crud_with_audit_and_no_body_in_log(self):
        body = {"kind": "개인정보방침", "title": " 개인정보 처리방침 ", "body": "수집 항목: 아이디"}
        self.assertEqual(self.call("POST", "/api/admin/policies", "alice", body).status_code, 403)
        r = self.call("POST", "/api/admin/policies", "admin", body)
        self.assertEqual(r.status_code, 201, r.text)
        created = r.json()
        self.assertEqual((created["title"], created["version"]), ("개인정보 처리방침", 1))
        listing = self.call("GET", "/api/admin/policies", "admin").json()["policies"]
        self.assertEqual([p["id"] for p in listing], [created["id"]])
        r = self.call("PUT", "/api/admin/policies/" + created["id"], "admin", {**body, "body": "수집 항목: 아이디, 이름"})
        self.assertEqual((r.status_code, r.json()["version"]), (200, 2))
        for bad in ({**body, "kind": "광고"}, {**body, "title": "   "}, {**body, "extra": 1}):
            self.assertEqual(self.call("POST", "/api/admin/policies", "admin", bad).status_code, 422)
        self.assertEqual(self.call("PUT", "/api/admin/policies/missing1", "admin", body).status_code, 404)
        self.assertEqual(self.call("DELETE", "/api/admin/policies/" + created["id"], "admin").status_code, 200)
        self.assertEqual(self.call("GET", "/api/admin/policies", "admin").json()["policies"], [])
        logs = [d.to_dict() for d in self.db.collection("adminAuditLogs").stream()
                if (d.to_dict() or {}).get("action", "").startswith("policy_")]
        self.assertEqual(sorted(l["action"] for l in logs), ["policy_create", "policy_delete", "policy_update"])
        self.assertTrue(all("body" not in l and l["actorUid"] == "admin1" for l in logs))

    def test_support_ticket_flow(self):
        r = self.call("POST", "/api/support/tickets", "alice",
                      {"category": "account", "subject": "비밀번호", "message": "로그인이 안 됩니다."})
        self.assertEqual(r.status_code, 201, r.text)
        ticket = r.json()
        self.assertNotIn("uid", ticket)
        self.assertEqual(self.call("GET", "/api/support/tickets", "bob").json()["tickets"], [])
        self.assertEqual(self.call("GET", "/api/admin/support/tickets", "alice").status_code, 403)
        admin_view = self.call("GET", "/api/admin/support/tickets?status=open", "admin").json()["tickets"]
        self.assertEqual(admin_view[0]["username"], "alice")
        answered = self.call("POST", f"/api/admin/support/tickets/{ticket['id']}", "admin",
                             {"status": "answered", "reply": "임시 비밀번호를 발급했습니다."})
        self.assertEqual(answered.json()["status"], "answered")
        mine = self.call("GET", "/api/support/tickets", "alice").json()["tickets"][0]
        self.assertEqual(mine["replies"][0]["message"], "임시 비밀번호를 발급했습니다.")
        for i in range(4):
            self.call("POST", "/api/support/tickets", "alice", {"category": "other", "subject": f"{i}", "message": "m"})
        self.assertEqual(self.call("POST", "/api/support/tickets", "alice",
                                   {"category": "other", "subject": "6", "message": "m"}).status_code, 429)

    # -- deletion ----------------------------------------------------------------
    def test_account_deletion_removes_member_data(self):
        self.grant("alice", "document_storage")
        self.save()
        self.call("POST", "/api/support/tickets", "alice", {"category": "other", "subject": "s", "message": "m"})
        self.assertEqual(self.call("DELETE", "/api/account", "alice", {"confirm": "탈퇴"}).status_code, 422)
        r = self.call("DELETE", "/api/account", "alice", {"confirm": "회원 탈퇴"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["removed"]["documents"], 1)
        self.assertFalse(self.db.collection("users").document("alice1").get().exists)
        self.assertEqual(list(self.db.collection("users").document("alice1").collection("usage").stream()), [])
        self.assertEqual(list(self.db.collection("supportTickets").stream()), [])
        self.assertEqual(self.auth.deleted, ["alice1"])
        self.assertTrue(self.db.collection("users").document("bob1").get().exists)

    def test_deletion_blocked_by_active_subscription(self):
        from datetime import datetime, timedelta, timezone
        self.db.collection("subscriptions").document("alice1").set({
            "status": "active", "planCode": "plus", "mode": "recurring", "autoRenew": True,
            "currentPeriodEnd": datetime.now(timezone.utc) + timedelta(days=10)})
        self.assertEqual(self.call("GET", "/api/usage", "alice").json()["plan_source"], "subscription")
        # Auto-renew must be cancelled first; a pass or a cancelled subscription ends with the account.
        self.assertEqual(self.call("DELETE", "/api/account", "alice", {"confirm": "회원 탈퇴"}).status_code, 409)
        self.db.collection("subscriptions").document("alice1").update({"autoRenew": False})
        self.assertEqual(self.call("DELETE", "/api/account", "alice", {"confirm": "회원 탈퇴"}).status_code, 200)



@unittest.skipUnless(EMULATOR, "Firestore emulator not running (use qa/run_emulator_tests.sh)")
class BetaFree(MemberData):
    """HWT_BETA_FREE=1: reviews are recorded but plan limits do not block them."""
    ENFORCE = False

    def test_member_reviews_are_metered_and_capped(self):
        for _ in range(5):  # free plan in this test allows 3
            self.assertEqual(self.review().status_code, 200)
        usage = self.call("GET", "/api/usage", "alice").json()
        self.assertEqual((usage["review_count"], usage["limits_enforced"]), (5, False))

    def test_plan_features_and_admin_grant(self):
        self.assertEqual(self.review(generation_mode="suggest").status_code, 200)

    def test_idempotency_key_prevents_double_count(self):
        super().test_idempotency_key_prevents_double_count()

    def test_rename_conflict_delete_and_limit(self):
        # The document count limit stays on during the beta (storage cost).
        super().test_rename_conflict_delete_and_limit()


if __name__ == "__main__":
    unittest.main()


@unittest.skipUnless(EMULATOR, "Firestore emulator not running (use qa/run_emulator_tests.sh)")
class TrafficCollection(unittest.TestCase):
    """Opt-in activity counts (docs/TRAFFIC_API_HANDOFF.md) against the emulator."""
    SESSION = "65c58d01-0b2d-4250-9011-721b94b1af24"

    def setUp(self):
        from google.cloud import firestore
        req = urllib.request.Request(
            f"http://{EMULATOR}/emulator/v1/projects/{PROJECT}/databases/(default)/documents", method="DELETE")
        urllib.request.urlopen(req).read()
        self.db = firestore.Client(project=PROJECT)
        self.auth = FakeAuth()
        backend = FirebaseBackend(auth=self.auth, db=self.db)
        backend.verify = lambda token: self._verify(token)
        router = build_router(lambda: backend, enforce_quota=False, traffic=True)
        self.app = service.create_app(deployment=Deployment(
            hosted=True, allowed_hosts=frozenset({HOST}), allowed_origins=frozenset({ORIGIN}), accounts=True,
            traffic=True), account_router=router)
        self.client = TestClient(self.app, client=("203.0.113.7", 5000))

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def _verify(self, token):
        if token not in self.auth.tokens:
            raise InvalidToken
        return self.auth.tokens[token]

    def event(self, kind, page="editor", source="naver", action=None, who=None, event_id=None, session=None):
        body = {"version": 1, "consent_version": 1, "event_id": event_id or str(uuid.uuid4()),
                "session_id": session or self.SESSION, "kind": kind, "page": page, "source": source}
        if action:
            body["action"] = action
        h = {"host": HOST, "origin": ORIGIN}
        if who:
            h["authorization"] = "Bearer " + who
        return self.client.post("/api/traffic/events", json=body, headers=h)

    def report(self, who="admin", days=7):
        return self.client.get(f"/api/admin/traffic?days={days}",
                               headers={"host": HOST, "origin": ORIGIN, "authorization": "Bearer " + who})

    def test_health_advertises_collection(self):
        body = self.client.get("/api/health", headers={"host": HOST}).json()
        self.assertEqual((body["traffic_collection"], body["traffic_version"]), (True, 1))

    def test_guest_and_member_counts_with_dedup_and_order_independence(self):
        page_view = str(uuid.uuid4())
        # page_view may arrive before session_start; counts must not depend on order.
        self.assertEqual(self.event("page_view", event_id=page_view).status_code, 204)
        self.assertEqual(self.event("session_start").status_code, 204)
        self.assertEqual(self.event("page_view", event_id=page_view).status_code, 204)  # resend: not counted
        self.assertEqual(self.event("session_start").status_code, 204)  # same session, new id: not counted
        self.assertEqual(self.event("page_view", page="history").status_code, 204)
        self.assertEqual(self.event("click", action="review", who="alice").status_code, 204)
        self.assertEqual(self.event("click", action="review").status_code, 204)
        self.assertEqual(self.event("milestone", action="reviewed", who="alice").status_code, 204)
        r = self.report()
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.headers["cache-control"], "no-store")
        body = r.json()
        self.assertEqual(body["version"], 1)
        self.assertEqual(body["sources"], [{"source": "naver", "guest": 1, "member": 0}])
        self.assertEqual(sorted((p["page"], p["guest"], p["member"]) for p in body["pages"]),
                         [("editor", 1, 0), ("history", 1, 0)])
        self.assertEqual(body["clicks"], [{"page": "editor", "action": "review", "guest": 1, "member": 1}])

    def test_rejections_are_not_counted(self):
        self.assertEqual(self.event("click", action="review", who="expired-or-forged").status_code, 401)
        self.assertEqual(self.event("click", action="review", who="admin").status_code, 204)  # admin: not counted
        self.assertEqual(self.event("click", action="document title").status_code, 422)
        self.assertEqual(self.event("page_view", action="review").status_code, 422)
        self.assertEqual(self.event("page_view", page="admin").status_code, 422)
        bad = {"version": 1, "consent_version": 1, "event_id": str(uuid.uuid4()), "session_id": self.SESSION,
               "kind": "page_view", "page": "editor", "source": "naver", "url": "https://example.com/?q=secret"}
        self.assertEqual(self.client.post("/api/traffic/events", json=bad,
                                          headers={"host": HOST, "origin": ORIGIN}).status_code, 422)
        self.assertEqual(self.report().json()["clicks"], [])
        self.assertEqual(list(self.db.collection("trafficEvents").stream()), [])

    def test_hyphenated_actions_are_stored_as_map_keys(self):
        for action in ("generation-example", "save-history", "open_editor"):
            self.assertEqual(self.event("click", action=action).status_code, 204)
        clicks = {c["action"]: c["guest"] for c in self.report().json()["clicks"]}
        self.assertEqual(clicks, {"generation-example": 1, "save-history": 1, "open_editor": 1})

    def test_admin_only_report(self):
        self.assertEqual(self.report("alice").status_code, 403)
        r = self.client.get("/api/admin/traffic?days=7", headers={"host": HOST, "origin": ORIGIN})
        self.assertEqual(r.status_code, 401)
        self.assertEqual(self.report(days=0).status_code, 422)
        empty = self.report(days=30).json()
        self.assertEqual((empty["sources"], empty["pages"], empty["clicks"]), ([], [], []))

    def test_kst_day_boundary_and_ttl(self):
        from datetime import datetime, timedelta, timezone
        from web_starter.traffic import TrafficEvent, TrafficStore
        store = TrafficStore(self.db)

        def ev(kind="page_view"):
            return TrafficEvent(version=1, consent_version=1, event_id=str(uuid.uuid4()),
                                session_id=str(uuid.uuid4()), kind=kind, page="editor", source="google")
        late = datetime(2026, 12, 8, 14, 59, 59, tzinfo=timezone.utc)   # 23:59:59 KST, Dec 8
        early = datetime(2026, 12, 8, 15, 0, 0, tzinfo=timezone.utc)    # 00:00:00 KST, Dec 9
        self.assertTrue(store.record(ev(), "guest", now=late))
        self.assertTrue(store.record(ev(), "guest", now=early))
        self.assertEqual({d.id for d in self.db.collection("trafficDaily").stream()}, {"2026-12-08", "2026-12-09"})
        one_day = store.report(1, now=early)
        self.assertEqual(one_day["pages"], [{"page": "editor", "guest": 1, "member": 0}])
        self.assertEqual(store.report(2, now=early)["pages"][0]["guest"], 2)
        ids = list(self.db.collection("trafficEvents").stream())
        self.assertTrue(all(abs((d.to_dict()["expireAt"] - late) - timedelta(days=7)) < timedelta(days=1) for d in ids))
        daily = self.db.collection("trafficDaily").document("2026-12-09").get().to_dict()
        self.assertGreater(daily["expireAt"], early + timedelta(days=390))
        self.assertNotIn("uid", str(daily))
