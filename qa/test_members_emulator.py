"""Member data API against the Firestore emulator (real transactions and queries).

Run with:  qa/run_emulator_tests.sh
Skipped unless FIRESTORE_EMULATOR_HOST is set. Auth is a local stand-in; the
engine is the real frozen engine. Only synthetic text is used.
"""
import importlib
import os
import time
import unittest
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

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
            "alice": {"uid": "alice1", "email": "alice@id.factaiwrite.web.app",
                      "firebase": {"sign_in_provider": "password"}, "auth_time": int(time.time())},
            "bob": {"uid": "bob1", "email": "bob@id.factaiwrite.web.app"},
            "admin": {"uid": "admin1", "email": "boss@id.factaiwrite.web.app", "role": "admin"},
        }
        self.deleted = []

    class UserNotFoundError(Exception):
        pass

    def get_user_by_email(self, email):
        for record in self.tokens.values():
            if record["email"] == email:
                return record
        raise self.UserNotFoundError

    def get_user(self, uid):
        token = next(t for t in self.tokens.values() if t["uid"] == uid)
        provider = token["firebase"]["sign_in_provider"]
        return SimpleNamespace(provider_data=[SimpleNamespace(provider_id=provider, uid=token.get("subject", uid))])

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
            self.assertEqual(self.call("POST", "/api/session", who, {**SIGNUP, "display_name": who}).status_code, 200)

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

    def test_specific_social_email_choice(self):
        for provider in ("naver", "kakao", "google.com"):
            uid = "emailchoice" + provider
            address = uid + "@example.test"
            custom = provider != "google.com"
            self.auth.tokens[uid] = {"uid": uid, "provider": provider,
                "firebase": {"sign_in_provider": "custom" if custom else provider},
                "email": "ignore@example.test" if custom else address, provider+"_email":address}
            def login(**data):
                return self.call("POST", "/api/session", uid, data)
            self.assertEqual(login().headers.get("X-Social-Email"), provider)
            ref = self.db.collection("users").document(uid)
            self.assertEqual(login(**SIGNUP, social_email_agreed=True).status_code, 200)
            self.assertEqual(ref.get().get("emailLower"), address)
            self.assertEqual(self.call("GET", "/api/support/reply-email", uid).json(), {"contact_email": address})
            original = ref.get().get("signupAcknowledgement")
            self.assertEqual(login(social_email_agreed=False).status_code, 200)
            self.assertFalse(login().json()["social_email"]["ask"])
            self.assertIsNone(ref.get().get("emailLower"))
            self.assertEqual(self.call("GET", "/api/support/reply-email", uid).json(), {"contact_email": None})
            ref.update({"socialEmailChoice": None})
            self.assertTrue(login().json()["social_email"]["ask"])
            self.assertEqual(login(social_email_agreed=True).status_code, 200)
            self.assertTrue(login().json()["social_email"]["agreed"])
            self.assertEqual(ref.get().get("signupAcknowledgement"), original)
            rows = self.call("GET", "/api/admin/accounts", "admin").json()["accounts"]
            self.assertEqual(next(row for row in rows if row["uid"] == uid)["email"], address)
            self.assertEqual(login(social_email_agreed=True, contact_email="fake@example.test").status_code, 422)
        self.assertEqual(self.call("POST", "/api/session", "alice", {"social_email_agreed":True}).status_code, 422)

    def test_admin_social_email_requires_signup_privacy_consent(self):
        receipt = dict(version="2.1", age_15_or_older=True, terms_agreed=True,
                       marketing=False, advertising=False, privacy_agreed=True)
        def session(key, consent):
            return self.call("POST", "/api/session", key, {"signup_acknowledgement": consent})

        expected = {}
        for provider, address in (("google.com", "reader@example.test"),
                                  ("apple.com", "relay@privaterelay.appleid.com"),
                                  ("naver", "reader@naver.com"), ("naver", None),
                                  ("kakao", "reader@kakao.com"), ("kakao", None), ("google.com", None)):
            key = "social" + str(len(expected))
            custom = provider in ("naver", "kakao")
            token = {"uid": key, "firebase": {"sign_in_provider": "custom" if custom else provider}}
            if custom:
                token.update(provider=provider, email="ignore@example.test")
                token[provider + "_email"] = address
                if provider == "kakao":
                    token["naver_email"] = "ignore@example.test"
            else:
                token["email"] = address or "declined@example.test"
            self.auth.tokens[key] = token
            self.assertEqual(self.call("POST", "/api/session", key, {}).status_code, 428)
            ref = self.db.collection("users").document(key)
            self.assertFalse(ref.get().exists)
            self.assertEqual(session(key, dict(receipt, privacy_agreed=bool(address) or custom)).status_code, 200)
            self.assertEqual(session(key, receipt).status_code, 200)
            self.assertEqual(ref.get().get("emailLower"), address)
            expected[key] = address
        self.auth.tokens["kakaodeclined"] = {
            "uid": "kakaodeclined", "provider": "kakao", "firebase": {"sign_in_provider": "custom"},
            "kakao_email": "declined@kakao.com"}
        self.assertEqual(session("kakaodeclined", dict(receipt, privacy_agreed=False)).status_code, 200)
        self.assertIsNone(self.db.collection("users").document("kakaodeclined").get().get("emailLower"))
        expected["kakaodeclined"] = None
        self.db.collection("users").document("alice1").update({"recoveryEmailLower": "private@example.test"})
        self.assertEqual(self.call("GET", "/api/admin/accounts", "alice").status_code, 403)
        result = self.call("GET", "/api/admin/accounts", "admin")
        self.assertEqual(result.status_code, 200)
        rows = {row["uid"]: row for row in result.json()["accounts"]}
        for key, address in expected.items():
            self.assertEqual(rows[key].get("email"), address)
        self.assertNotIn("private@example.test", result.text)
        self.assertNotIn("@id.factaiwrite.web.app", result.text)

    def test_signup_all_channels_and_saved_preferences_on_sign_in(self):
        keys = ("email", "sms", "kakao", "app_push")
        for uid, provider, marketing, advertising in (("none", "password", False, False),
                                                       ("marketing", "password", True, False),
                                                       ("both", "password", True, True),
                                                       ("allfour", "google.com", True, True)):
            with self.subTest(uid=uid):
                self.auth.tokens[uid] = {"uid": uid, "email": uid+"@id.factaiwrite.web.app" if provider == "password"
                                         else uid+"@example.test", "firebase": {"sign_in_provider": provider}}
                ack = dict(version="2.2", age_15_or_older=True, terms_agreed=True, privacy_agreed=False,
                           marketing=marketing, advertising=advertising)
                signup = {"signup_acknowledgement": ack}
                if provider == "password":
                    signup["display_name"] = "테스트 회원"
                if advertising:
                    invalid = {**signup, "signup_acknowledgement": {**ack, "marketing": False}}
                    self.assertEqual(self.call("POST", "/api/session", uid, invalid).status_code, 422)
                    self.assertFalse(self.db.collection("users").document(uid).get().exists)
                response = self.call("POST", "/api/session", uid, signup)
                self.assertEqual(response.status_code, 200, response.text)
                initial = response.json()["marketing_choices"]
                self.assertEqual(initial["advertising"], advertising)
                self.assertEqual(initial["marketing"], marketing)
                for key in keys:
                    self.assertEqual(initial[key], advertising and marketing)
                ref = self.db.collection("users").document(uid)
                original = ref.get().get("signupAcknowledgement")
                self.assertEqual({key: original[key] for key in ack}, ack)
                changed = dict(version="1.0", marketing=True, advertising=True, email=False,
                               sms=True, kakao=False, app_push=True)
                self.assertEqual(self.call("PUT", "/api/account/marketing", uid,
                                           {**changed, "marketing": False}).status_code, 422)
                self.assertEqual(self.call("PUT", "/api/account/marketing", uid, changed).status_code, 200)
                for body in ({}, signup):
                    current = self.call("POST", "/api/session", uid, body).json()["marketing_choices"]
                    self.assertEqual({key: current[key] for key in changed}, changed)
                self.assertEqual(ref.get().get("signupAcknowledgement"), original)

    def test_legacy_signup_advertising_consent_leaves_delivery_channels_off(self):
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
        r = self.call("POST", "/api/admin/accounts/alice1/plan", "admin",
                      {"plan_code": "plus", "reason": "베타 테스터", "expires_on": "2099-12-31"})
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

    def test_signup_contact_is_separate_from_login_and_only_returns_a_hint(self):
        self.assertTrue(self.call("GET", "/api/health").json()["account_recovery"])
        self.auth.tokens["writer"] = {"uid": "writer1", "email": "writer@id.factaiwrite.web.app",
                                      "firebase": {"sign_in_provider": "password"}}
        for username, expected in [("writer", False), ("available_id", True)]:
            response = self.call("POST", "/api/auth/id-availability", body={"username": username})
            self.assertEqual(response.json(), {"available": expected})
        body = {**SIGNUP, "display_name": "회원 이름", "contact_email": "Writer@example.test"}
        signup = self.call("POST", "/api/session", "writer", body)
        self.assertEqual(signup.status_code, 200, signup.text)
        self.assertTrue(signup.json()["has_recovery_email"])
        self.assertIsNone(signup.json()["email"])
        self.assertFalse(signup.json()["email_verified"])
        self.assertNotIn("writer@example.test", signup.text.lower())
        # Login and replay of a signup cannot overwrite the original contact.
        self.call("POST", "/api/session", "writer", {})
        self.call("POST", "/api/session", "writer", {**body, "contact_email":"another@example.test"})
        lookup = self.call("POST", "/api/auth/recovery/id", body={
            "display_name": "회원 이름", "email": "writer@example.test"})
        self.assertEqual(lookup.json(), {"masked_username": "wri****"})
        self.assertEqual(lookup.headers["cache-control"], "no-store")
        self.assertIsNone(self.db.collection("users").document("writer1").get().get("emailLower"))

    def test_signup_rejects_invalid_names_before_creating_member(self):
        self.auth.tokens["nametest"] = {"uid":"nametest", "email":"nametest@id.factaiwrite.web.app",
                                        "firebase":{"sign_in_provider":"password"}}
        ref = self.db.collection("users").document("nametest")
        body = {**SIGNUP, "contact_email":"nametest@example.test"}
        for name in ("김", "  김  ", "ㅁOㅈ", "홍길ㄷ", "홍ᄀ동", "김\u200b", "김\uffa1",
                     "123", "김민1", "김２민", "김민!", "홍@길동", "A_B", "Lee-Jin", "김민😀", "김\u200b민", "김\t민"):
            response = self.call("POST", "/api/session", "nametest", {**body, "display_name":name})
            self.assertEqual(response.status_code, 422, name)
            self.assertEqual(response.json()["detail"], "이름을 올바르게 입력해 주세요.")
            self.assertFalse(ref.get().exists)
        result = self.call("POST", "/api/session", "nametest", {**body, "display_name":"  김민  "})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(ref.get().get("displayName"), "김민")
        ref.update({"displayName":"김"})
        self.assertEqual(self.call("POST", "/api/session", "nametest", {}).status_code, 200)

    def test_profile_name_validation_preserves_existing_member(self):
        ref = self.db.collection("users").document("alice1")
        ref.update({"displayName": "김"})
        original = ref.get().to_dict()
        for name in ("김", "ㅁOㅈ", "김민1", "홍@길동"):
            response = self.call("POST", "/api/account/profile", "alice", {"display_name": name})
            self.assertEqual(response.status_code, 422, name)
            self.assertEqual(ref.get().to_dict(), original)
        response = self.call("POST", "/api/account/profile", "alice", {"display_name": "  김민  "})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(ref.get().get("displayName"), "김민")
        self.assertEqual(self.call("POST", "/api/session", "alice", {}).json()["display_name"], "김민")

    def test_email_availability_and_duplicate_signup(self):
        path = "/api/auth/email-availability"
        contact = {"contact_email": "Writer@Example.Test"}
        for bad in ({}, {"contact_email":"bad"}, {"contact_email":"a@id.factaiwrite.web.app"}):
            self.assertEqual(self.call("POST", path, body=bad).status_code, 422)
        self.assertEqual(self.call("POST", path, body=contact).json(), {"available":True})
        for uid in ("writer", "other"):
            self.auth.tokens[uid] = {"uid":uid, "email":uid+"@id.factaiwrite.web.app",
                                     "firebase":{"sign_in_provider":"password"}}
        body = {**SIGNUP, **contact, "display_name":"작성자"}
        self.assertEqual(self.call("POST", "/api/session", "writer", body).status_code, 200)
        taken = self.call("POST", path, body={"contact_email":"writer@example.test"})
        self.assertEqual(taken.json(), {"available":False})
        self.assertEqual(taken.headers["cache-control"], "no-store")
        duplicate = self.call("POST", "/api/session", "other",
                              {**body, "contact_email":"writer@example.test", "display_name":"다른 이름"})
        self.assertEqual(duplicate.status_code, 409)
        self.assertEqual(duplicate.headers["x-signup-conflict"], "contact-email")
        self.assertFalse(self.db.collection("users").document("other").get().exists)
        self.assertEqual(self.call("PUT", "/api/account/recovery-email", "alice", contact).status_code, 409)
        self.assertEqual(self.call("POST", "/api/auth/recovery/id", body={
            "display_name":"작성자", "email":"writer@example.test"}).json(), {"masked_username":"wri****"})
        self.db.collection("users").document("bob1").update({"emailLower":"social@example.test"})
        self.assertEqual(self.call("POST", path, body={"contact_email":"SOCIAL@example.test"}).json(),
                         {"available":False})

    def test_simultaneous_email_signup_creates_one_member(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier
        gate = Barrier(2)
        for uid in ("first", "second"):
            self.auth.tokens[uid] = {"uid":uid, "email":uid+"@id.factaiwrite.web.app",
                                     "firebase":{"sign_in_provider":"password"}}
        def signup(uid):
            gate.wait(timeout=5)
            return self.call("POST", "/api/session", uid, {
                **SIGNUP, "display_name":uid, "contact_email":"race@example.test"}).status_code
        with ThreadPoolExecutor(2) as pool:
            self.assertEqual(sorted(pool.map(signup, ("first", "second"))), [200,409])
        self.assertEqual(sum(self.db.collection("users").document(uid).get().exists
                             for uid in ("first", "second")), 1)

    def test_existing_account_registers_contact_only_after_fresh_password_auth(self):
        path, body = "/api/account/recovery-email", {"contact_email": "alice@example.test"}
        self.assertEqual(self.call("PUT", path, body=body).status_code, 401)
        token = self.auth.tokens["alice"]
        token.update(firebase={"sign_in_provider": "password"}, auth_time=int(time.time()) - 1000)
        self.assertEqual(self.call("PUT", path, "alice", body).status_code, 403)
        token["auth_time"] = int(time.time())
        self.assertEqual(self.call("PUT", path, "alice", {**body, "uid": "bob1"}).status_code, 422)
        self.assertEqual(self.call("PUT", path, "alice", body).json(), {"has_recovery_email": True})
        self.assertNotIn("recoveryEmailLower", self.db.collection("users").document("bob1").get().to_dict())
        self.call("POST", "/api/account/profile", "alice", {"display_name": "현재 이름"})
        query = {"email": body["contact_email"], "display_name": "현재 이름"}
        self.assertEqual(self.call("POST", "/api/auth/recovery/id", body=query).json(), {"masked_username":"ali****"})
        self.assertEqual(self.call("PUT", path, "alice", {"contact_email": "new@example.test"}).status_code, 200)
        self.assertIsNone(self.call("POST", "/api/auth/recovery/id", body=query).json()["masked_username"])
        token["firebase"]["sign_in_provider"] = "apple.com"
        self.assertEqual(self.call("PUT", path, "alice", body).status_code, 403)

    def test_lookup_ignores_inactive_social_admin_and_ambiguous_matches(self):
        path = "/api/auth/recovery/id"
        users = self.db.collection("users")
        query = {"display_name": "회원", "email": "same@example.test"}
        data = {"displayName": "회원", "recoveryEmailLower": query["email"]}
        users.document("alice1").update(data)
        users.document("bob1").update({**data,"username":"bobby"})
        self.assertIsNone(self.call("POST", path, body=query).json()["masked_username"])
        users.document("alice1").update({"status":"suspended"})
        users.document("bob1").update({"username":None})
        users.document("admin1").update(data)
        for body in [query, {**query, "display_name":"다른 이름"}, {**query, "email":"other@example.test"}]:
            self.assertEqual(self.call("POST", path, body=body).json(), {"masked_username":None})
        self.assertEqual(self.call("POST", path, body={"email":query["email"]}).status_code, 422)
        for email in ("a..b@example.test", "a@b", "alice@id.factaiwrite.web.app"):
            self.assertEqual(self.call("POST", path, body={**query, "email":email}).status_code, 422)

    def test_recovery_throttling_and_request_validation(self):
        path = "/api/auth/recovery/id"
        query = {"display_name":"회원","email":"nobody@example.test"}
        for i in range(6):
            r = self.call("POST", path, body={**query, "display_name": str(i)})
            self.assertEqual(r.status_code, 200 if i < 5 else 429)
        self.assertEqual(self.call("POST",path,body=query,headers={"origin":"https://other.test"}).status_code,403)
        self.assertEqual(self.call("POST","/api/auth/id-availability",body={"username":"aa"}).status_code,422)
        email_path = "/api/auth/email-availability"
        self.assertEqual(self.call("POST", email_path, body={"contact_email":"invalid"}).status_code, 422)
        for i in range(9):
            address = "Taken@example.test" if i % 2 else "taken@example.test"
            r = self.call("POST", email_path, body={"contact_email":address})
            self.assertEqual(r.status_code, 200 if i < 8 else 429)
        # Unregistered POST paths fall through to the read-only static mount.
        self.assertEqual(self.call("POST","/api/auth/recovery/password",body=query).status_code,405)

    def test_admin_inbox_pages_and_keeps_separate_statuses(self):
        from datetime import datetime, timezone
        now = datetime.now(timezone.utc)
        batch = self.db.batch()
        for n in range(52):
            ref = self.db.collection("supportTickets").document(f"item{n:03d}")
            batch.set(ref, {"status":"closed" if n == 0 else "open", "createdAt":now})
        batch.commit()
        path = "/api/admin/support/tickets?status=open"
        first = self.call("GET", path, "admin").json()
        self.assertEqual(len(first["tickets"]), 50)
        more = self.call("GET", path + "&after=" + first["next_cursor"], "admin").json()
        self.assertNotIn("next_cursor", more)
        self.assertEqual(len(more["tickets"]), 1)
        rows = first["tickets"] + more["tickets"]
        self.assertEqual(len({r["id"] for r in rows}), 51)
        self.assertTrue(all(r["status"] == "open" for r in rows))

    def test_guest_inquiry_is_not_an_account_action_and_only_admin_can_read_it(self):
        url, inbox = "/api/support/guest-tickets", "/api/admin/support/tickets"
        body = {"topic":"password_reset", "contact_email":"reply@example.test",
                "username":"alice", "message":"로그인 문의입니다."}
        user = self.db.collection("users").document("alice1")
        before = user.get().to_dict()
        res = self.call("POST", url, body=body)
        self.assertEqual(res.status_code, 201, res.text)
        self.assertEqual(set(res.json()), {"ticket_id"})
        ref = res.json()["ticket_id"]
        self.assertEqual(self.call("POST", url, body=body).json(), {"ticket_id":ref})
        self.assertEqual(self.call("GET",inbox).status_code,401)
        self.assertEqual(self.call("GET",inbox,"alice").status_code,403)
        self.assertEqual(self.call("GET","/api/support/tickets","alice").json(),{"tickets":[]})
        rows = self.call("GET",inbox+"?status=open","admin").json()["tickets"]
        self.assertEqual(len(rows),1)
        self.assertTrue(rows[0]["guest"])
        self.assertIsNone(rows[0]["uid"])
        self.assertEqual(rows[0]["subject"],"비밀번호 재설정 문의")
        for key in body:
            self.assertEqual(rows[0][key],body[key])
        endpoint = inbox + "/" + ref
        self.assertEqual(self.call("POST",endpoint,"alice",{"status":"closed"}).status_code,403)
        self.assertEqual(self.call("POST",endpoint,"admin",{"status":"answered","reply":"test"}).status_code,422)
        self.assertEqual(self.call("POST",endpoint,"admin",{"status":"closed"}).status_code,200)
        saved = self.db.collection("supportTickets").document(ref).get().to_dict()
        self.assertEqual(saved["status"],"closed")
        self.assertFalse({"message","username","contactEmail","guestDay"} & saved.keys())
        self.assertEqual(before,user.get().to_dict())

    def test_guest_inquiry_rejects_authentication_fields_and_never_echoes_input(self):
        path = "/api/support/guest-tickets"
        body = {"topic":"find_id", "contact_email":"reply@example.test", "message":"아이디를 잊었어요."}
        for extra in [{"uid":"alice1"}, {"password":"secret"}, {"status":"closed"}, {"topic":"other"},
                      {"message":"  "}, {"message":"a"*1001}, {"contact_email":"invalid"}]:
            response = self.call("POST",path,body={**body,**extra})
            self.assertEqual(response.status_code,422)
            self.assertNotIn(body["contact_email"],response.text)
        self.assertEqual(self.call("POST",path,body=body).status_code,201)
        self.assertEqual(self.call("POST",path,body={**body,"message":"추가 문의"}).status_code,201)
        self.assertEqual(self.call("POST",path,body=body).status_code,201)
        self.assertEqual(self.call("POST",path,body=body).status_code,429)

    def test_support_reply_email_is_member_scoped_and_ticket_edits_are_local(self):
        path = "/api/support/reply-email"
        self.auth.tokens["writer"] = {"uid": "writer1", "email": "writer@id.factaiwrite.web.app",
                                      "firebase": {"sign_in_provider": "password"}}
        signup = {**SIGNUP, "display_name": "회원 이름", "contact_email": "Writer@example.test"}
        self.assertEqual(self.call("POST", "/api/session", "writer", signup).status_code, 200)
        self.assertEqual(self.call("GET", path).status_code, 401)
        self.assertEqual(self.call("GET", path, "bob").json(), {"contact_email": None})
        response = self.call("GET", path, "writer")
        self.assertEqual(response.json(), {"contact_email": "writer@example.test"})
        self.assertIn("no-store", response.headers["cache-control"])
        fields = {"category": "other", "subject": "문의", "message": "문의 내용", "contact_email": "reply@example.test"}
        ticket = self.call("POST", "/api/support/tickets", "writer", fields)
        self.assertEqual(ticket.status_code, 201, ticket.text)
        self.assertEqual(ticket.json()["contact_email"], "reply@example.test")
        self.assertEqual(self.call("GET", path, "writer").json(), response.json())
        ref = self.db.collection("users").document("writer1")
        self.assertEqual(ref.get().get("recoveryEmailLower"), "writer@example.test")
        ref.update({"status": "suspended"})
        self.assertEqual(self.call("GET", path, "writer").status_code, 403)

    def test_support_ticket_flow(self):
        fields = {"category": "account", "subject": "로그인", "message": "로그인이 안 됩니다."}
        for extra in ({}, {"contact_email": ""}, {"contact_email": "bad@domain"}, {"contact_email": None}):
            self.assertEqual(self.call("POST", "/api/support/tickets", "alice", {**fields, **extra}).status_code, 422)
        r = self.call("POST", "/api/support/tickets", "alice", dict(fields, contact_email="Alice@example.test"))
        self.assertEqual(r.status_code, 201, r.text)
        ticket = r.json()
        self.assertNotIn("uid", ticket)
        self.assertEqual(self.call("GET", "/api/support/tickets", "bob").json()["tickets"], [])
        self.assertEqual(self.call("GET", "/api/admin/support/tickets", "alice").status_code, 403)
        admin_view = self.call("GET", "/api/admin/support/tickets?status=open", "admin").json()["tickets"]
        self.assertEqual(admin_view[0]["username"], "alice")
        self.assertEqual(ticket["contact_email"], "alice@example.test")
        self.assertEqual(admin_view[0]["contact_email"], ticket["contact_email"])
        endpoint = f"/api/admin/support/tickets/{ticket['id']}"
        self.assertEqual(self.call("POST", endpoint, "alice", {"status":"closed"}).status_code, 403)
        self.assertEqual(self.call("POST", endpoint, "admin", {"status":"answered"}).status_code, 422)
        self.assertEqual(self.call("POST", endpoint, "admin", {"status":"closed"}).json()["status"], "closed")
        mine = self.call("GET", "/api/support/tickets", "alice").json()["tickets"][0]
        self.assertEqual((mine["status"], mine["replies"], mine["message"]), ("closed", [], fields["message"]))
        self.db.collection("supportTickets").document(ticket["id"]).update({"status":"answered"})
        completed = self.call("GET", "/api/admin/support/tickets?status=closed", "admin").json()["tickets"]
        self.assertEqual(completed[0]["status"], "closed")
        self.assertEqual(self.call("POST", endpoint, "admin", {"status":"open"}).json()["status"], "open")
        for i in range(4):
            self.call("POST", "/api/support/tickets", "alice", {"category": "other", "contact_email": "alice@example.test", "subject": f"{i}", "message": "m"})
        self.assertEqual(self.call("POST", "/api/support/tickets", "alice",
                                   {"category": "other", "contact_email": "alice@example.test", "subject": "6", "message": "m"}).status_code, 429)

    # -- deletion ----------------------------------------------------------------
    def test_rejoin_id_email_and_deadline(self):
        self.db.collection("users").document("alice1").update({"recoveryEmailLower": "alice@example.test"})
        before = datetime.now(timezone.utc)
        result = self.call("DELETE", "/api/account", "alice", {"confirm": "회원 탈퇴"})
        self.assertEqual(result.status_code, 200, result.text)
        deadline = datetime.fromisoformat(result.json()["rejoin_at"])
        self.assertTrue(before <= deadline - timedelta(days=7) <= datetime.now(timezone.utc))
        holds = list(self.db.collection("rejoinBlocks").stream())
        self.assertEqual(len(holds), 2)
        for hold in holds:
            self.assertRegex(hold.id, "^[a-f0-9]{64}$")
            self.assertEqual(hold.to_dict(), {"expireAt": deadline})
        local = (deadline + timedelta(microseconds=999999)).astimezone(timezone(timedelta(hours=9)))
        expected = f"{local.year}년 {local.month}월 {local.day}일 {local:%H:%M:%S}부터 다시 가입할 수 있습니다. (한국 시간)"
        del self.auth.tokens["alice"]
        for kind, body in (("id", {"username": "alice"}), ("email", {"contact_email": "Alice@EXAMPLE.test"})):
            r = self.call("POST", f"/api/auth/{kind}-availability", None, body)
            self.assertEqual(r.status_code, 409, r.text)
            self.assertEqual(r.headers.get("X-Signup-Conflict"), "rejoin")
            self.assertEqual(r.json()["detail"], expected)
        def signup(name, email):
            self.auth.tokens["new"] = {"uid": "new1", "email": name+"@id.factaiwrite.web.app",
                                       "firebase": {"sign_in_provider": "password"}}
            return self.call("POST", "/api/session", "new", {**SIGNUP, "display_name": "가나다", "contact_email": email})
        self.assertEqual(signup("alice", "other@example.test").status_code, 409)
        self.assertEqual(signup("other", "Alice@example.test").status_code, 409)
        self.assertFalse(self.db.collection("users").document("new1").get().exists)
        self.assertEqual(self.call("POST", "/api/session", "bob", {}).status_code, 200)
        self.auth.tokens["social"] = {"uid":"new2", "email":"alice@example.test",
                                      "firebase":{"sign_in_provider":"google.com"}}
        self.assertEqual(self.call("POST", "/api/session", "social", SIGNUP).status_code, 409)
        # Distinct holds must use the later deadline regardless of digest order.
        later = datetime(deadline.year + 1, 12, 31, 15, 0, 42, tzinfo=timezone.utc)
        holds[1].reference.update({"expireAt": later})
        matched = signup("alice", "alice@example.test")
        self.assertEqual(matched.status_code, 409)
        self.assertEqual(matched.json()["detail"],
                         f"{later.year + 1}년 1월 1일 00:00:42부터 다시 가입할 수 있습니다. (한국 시간)")
        holds[1].reference.update({"expireAt": deadline})
        # At the exact deadline, even rows still pending TTL cleanup no longer block signup.
        with _retired_patch("web_starter.rejoin.datetime") as clock:
            clock.now.return_value = deadline - timedelta(microseconds=1)
            self.assertEqual(signup("alice", "alice@example.test").status_code, 409)
            clock.now.return_value = deadline
            self.assertEqual(signup("alice", "alice@example.test").status_code, 200)

    def test_rejoin_same_social_without_email(self):
        for provider in ("apple.com", "google.com", "kakao", "naver"):
            custom = provider in ("kakao", "naver")
            uid = "social" + provider
            token = {"uid":uid, "provider":provider, "auth_time":int(time.time()),
                     "firebase":{"sign_in_provider":"custom" if custom else provider,
                                 "identities":{provider:["same-subject"]}}}
            self.auth.tokens[uid] = token
            self.assertEqual(self.call("POST", "/api/session", uid, SIGNUP).status_code, 200)
            body = {"confirm":"회원 탈퇴"}
            if custom:
                body["withdrawal"] = "a"*32
            with _retired_patch("web_starter.members.MemberStore.withdrawal_proof", return_value=True), \
                    _retired_patch("web_starter.social.revoke_grant", return_value=True):
                r = self.call("DELETE", "/api/account", uid, body)
            self.assertEqual(r.status_code, 200, r.text)
            deadline = datetime.fromisoformat(r.json()["rejoin_at"])
            local = (deadline + timedelta(microseconds=999999)).astimezone(timezone(timedelta(hours=9)))
            if not custom:
                token["uid"] = "other" + uid
                token["subject"] = token["firebase"].pop("identities")[provider][0]
            for payload in ({}, SIGNUP):
                r = self.call("POST", "/api/session", uid, payload)
                self.assertEqual(r.status_code, 409, r.text)
                self.assertEqual(r.headers.get("X-Signup-Conflict"), "rejoin")
                self.assertIn(f"{local.year}년 {local.month}월 {local.day}일 {local:%H:%M:%S}부터", r.json()["detail"])
            self.assertFalse(self.db.collection("users").document(token["uid"]).get().exists)

    def test_account_deletion_removes_member_data(self):
        self.grant("alice", "document_storage")
        self.save()
        self.call("POST", "/api/support/tickets", "alice", {"category": "other", "contact_email": "alice@example.test", "subject": "s", "message": "m"})
        self.assertEqual(self.call("DELETE", "/api/account", "alice", {"confirm": "탈퇴"}).status_code, 422)
        r = self.call("DELETE", "/api/account", "alice", {"confirm": "회원 탈퇴"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["removed"]["documents"], 1)
        self.assertFalse(self.db.collection("users").document("alice1").get().exists)
        self.assertEqual(list(self.db.collection("users").document("alice1").collection("usage").stream()), [])
        self.assertEqual(r.json()["removed"]["support_ticket_links"], 1)
        inbox = "/api/admin/support/tickets"
        rows = self.call("GET", inbox+"?status=open", "admin").json()["tickets"]
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertTrue(row["withdrawn"])
        self.assertIsNone(row["uid"])
        self.assertIsNone(row["username"])
        self.assertEqual((row["subject"], row["message"], row["contact_email"]), ("s", "m", "alice@example.test"))
        self.assertEqual(self.call("GET", "/api/support/tickets", "bob").json()["tickets"], [])
        endpoint = inbox + "/" + row["id"]
        self.assertEqual(self.call("POST", endpoint, "admin", {"status":"closed"}).status_code, 200)
        self.assertEqual(self.call("POST", endpoint, "admin", {"status":"open"}).status_code, 422)
        saved = self.db.collection("supportTickets").document(row["id"]).get().to_dict()
        self.assertEqual(set(saved), {"withdrawn", "createdAt", "updatedAt", "category", "status"})
        self.assertEqual(saved["status"], "closed")
        self.assertEqual(self.auth.deleted, ["alice1"])
        self.assertTrue(self.db.collection("users").document("bob1").get().exists)

    def test_withdrawal_redacts_older_closed_tickets_and_preserves_other_users(self):
        from web_starter.members import MemberStore, Conflict
        from datetime import datetime, timezone
        tickets = self.db.collection("supportTickets")
        data = {"uid":"alice1", "username":"alice", "contactEmail":"alice@example.test",
                "status":"answered", "createdAt":datetime.now(timezone.utc), "category":"other",
                "subject":"private", "message":"text", "replies":[{"message":"reply"}]}
        batch = self.db.batch()
        for i in range(101):
            batch.set(tickets.document(f"old{i}"), {**data, "status":"closed" if i else "answered"})
        batch.set(tickets.document("other"), {**data, "uid":"bob1", "username":"bob"})
        batch.commit()
        store = MemberStore(self.db)
        self.assertEqual(store.delete_member("alice1")["support_ticket_links"], 101)
        self.assertEqual(store.delete_member("alice1")["support_ticket_links"], 0)
        with self.assertRaises(Conflict):
            store.create_ticket("alice1", "alice", {"subject":"late"})
        rows = store.list_tickets(status="closed", limit=110)
        self.assertEqual(len(rows), 102)
        self.assertEqual(len(store.list_tickets(uid="bob1")), 1)
        self.assertEqual(store.list_tickets(uid="alice1"), [])
        for row in rows:
            if row["id"] == "other":
                self.assertEqual(row["username"], "bob")
                continue
            self.assertTrue(row["withdrawn"])
            self.assertFalse(any(row[k] for k in ("uid","username","contact_email","subject","message","replies")))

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
