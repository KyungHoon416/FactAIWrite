"""Account routes with an in-memory Firebase stand-in; no network or credentials."""
import importlib
import json
import unittest
import time
from types import SimpleNamespace
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient

service = importlib.import_module("web_starter.app")
from web_starter.accounts import AccountsUnavailable, InvalidToken, build_router
from web_starter.config import Deployment, load_deployment

ORIGIN = "https://factaiwrite.web.app"
HOST = "hwt-api-123.asia-northeast3.run.app"


class FakeBackend:
    def __init__(self):
        self.users = {}
        self.revoked = []
        self.tokens = {
            "good": {"uid": "u1", "email": "Writer@Example.test", "email_verified": False,
                     "firebase": {"sign_in_provider": "password"}},
            "admin": {"uid": "u2", "email": "a@example.test", "role": "admin", "email_verified": True},
            "forged-role": {"uid": "u3", "email": "f@example.test", "role": "superuser"},
            "id-user": {"uid": "u4", "email": "writer_01@id.factaiwrite.web.app",
                        "firebase": {"sign_in_provider": "password"}},
        }
        self.plan_docs = [
            {"code": "plus", "name": "Plus", "active": True, "sortOrder": 1, "prices": {"monthly": 9900}},
            {"code": "free", "name": "Free", "active": True, "sortOrder": 0, "prices": {"monthly": 0}},
            {"code": "old", "name": "Old", "active": False, "sortOrder": 2},
        ]
        self.down = False

    def verify(self, token):
        if self.down:
            raise AccountsUnavailable
        if token not in self.tokens:
            raise InvalidToken
        return self.tokens[token]

    def revoke(self, uid):
        self.revoked.append(uid)

    def upsert_user(self, uid, email, display_name, role, consent=None, social=False, social_ids=()):
        if uid in self.users:
            data = self.users[uid]
            if display_name and not data["displayName"]:
                data["displayName"] = display_name
            data["roleMirror"] = role
            return False, dict(data)
        from web_starter.accounts import split_identity
        username, real_email = split_identity(email)
        self.users[uid] = {"displayName": display_name, "username": username, "emailLower": real_email,
                           "status": "active", "roleMirror": role, "planCode": "free"}
        return True, dict(self.users[uid])

    def update_display_name(self, uid, display_name):
        self.users[uid]["displayName"] = display_name
        return dict(self.users[uid])

    def plans(self):
        return [dict(p) for p in self.plan_docs]


class AccountRoutes(unittest.TestCase):
    def setUp(self):
        self.backend = FakeBackend()
        deployment = Deployment(hosted=True, allowed_hosts=frozenset({HOST}),
                                allowed_origins=frozenset({ORIGIN}), accounts=True)
        self.app = service.create_app(deployment=deployment,
                                      account_router=build_router(lambda: self.backend))
        self.client = TestClient(self.app, client=("203.0.113.7", 5000))
        self.headers = {"host": HOST, "origin": ORIGIN}

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def test_support_prefers_consented_current_provider_email(self):
        self.backend.members = Mock()
        user = self.backend.members._user.return_value.get.return_value
        headers = {**self.headers, "authorization": "Bearer sns"}

        def reply():
            res = self.client.get("/api/support/reply-email", headers=headers)
            self.assertEqual(res.status_code, 200, res.text)
            return res.json()["contact_email"]

        for provider in ("kakao", "naver", "google.com", "apple.com"):
            with self.subTest(provider=provider):
                custom = provider in ("kakao", "naver")
                token = {"uid": "sns1", "firebase": {"sign_in_provider": "custom" if custom else provider},
                         "provider": provider, "email": "unrelated@example.test"}
                claim = provider + "_email" if custom else "email"
                token[claim] = "Current@Example.test"
                self.backend.tokens["sns"] = token
                data = {"status": "active", "socialProvider": provider, "emailLower": "old@example.test",
                        "signupAcknowledgement": {"privacy_agreed": True}}
                user.to_dict.return_value = data
                self.assertEqual(reply(), "current@example.test")
                del token[claim]
                self.assertEqual(reply(), "old@example.test")
                data["emailLower"] = None
                self.assertIsNone(reply())
                token[claim] = "alias@id.factaiwrite.web.app"
                self.assertIsNone(reply())
                token[claim] = "current@example.test"
                data["socialProvider"] = "other"
                self.assertIsNone(reply())
                data["socialProvider"] = provider
                data["signupAcknowledgement"]["privacy_agreed"] = False
                self.assertIsNone(reply())
                if provider != "apple.com":
                    data["socialEmailChoice"] = {"provider": provider, "agreed": True}
                    self.assertEqual(reply(), "current@example.test")
                    data["socialEmailChoice"]["agreed"] = False
                    self.assertIsNone(reply())

    def post(self, path, body=None, token="good"):
        headers = dict(self.headers)
        if token:
            headers["authorization"] = "Bearer " + token
        return self.client.post(path, json=body if body is not None else {}, headers=headers)

    def test_health_reports_accounts(self):
        self.assertEqual(self.client.get("/api/health", headers={"host": HOST}).json()["accounts"], "firebase")

    def test_session_requires_valid_bearer(self):
        self.assertEqual(self.post("/api/session", token=None).status_code, 401)
        self.assertEqual(self.post("/api/session", token="bad").status_code, 401)
        r = self.client.post("/api/session", json={}, headers={**self.headers, "authorization": "Basic good"})
        self.assertEqual(r.status_code, 401)

    def test_recovery_requires_recent_login_to_issue_and_code_to_change(self):
        issue = "/api/account/recovery-code"
        self.assertEqual(self.post(issue, token=None).status_code, 401)
        self.assertEqual(self.post(issue, token="id-user").status_code, 403)
        self.backend.tokens["id-user"]["auth_time"] = int(time.time())
        self.backend.issue_recovery = Mock(return_value="b" * 32)
        result = self.post(issue, token="id-user")
        self.assertEqual(result.status_code, 200, result.text)
        self.assertIn("no-store", result.headers["cache-control"])
        info = {"username": "writer_01", "email": "Owner@example.test"}
        self.backend.recovery_target = Mock(return_value=True)
        self.assertEqual(self.post("/api/auth/recovery/check", info, None).json(), {"matched": True})
        self.backend.recovery_target.assert_called_once_with("writer_01", "owner@example.test")
        reset = "/api/auth/recovery/reset"
        self.backend.recover_password = Mock(return_value=False)
        response = self.post(reset, dict(info, password="new-example"), None)
        self.assertEqual(response.status_code, 422)
        self.assertNotIn("new-example", response.text)
        self.backend.recover_password.assert_not_called()
        body = dict(info, password="new-example", code="a" * 32)
        self.assertEqual(self.post(reset, body, None).status_code, 403)
        self.assertEqual(self.post(reset, dict(body, password="short"), None).status_code, 422)

    def test_recovery_code_is_bound_to_member_and_consumed_once(self):
        from web_starter.accounts import FirebaseBackend
        db, auth = Mock(), Mock()
        store = FirebaseBackend.__new__(FirebaseBackend)
        store._db, store._auth, store._server_time = db, auth, 1
        record = {"status":"active", "username":"writer_01", "roleMirror":"member",
                  "recoveryEmailLower":"owner@example.test"}
        profile, secret = Mock(), Mock()
        db.collection.side_effect = lambda name: {"users":Mock(document=lambda uid:profile),
            "passwordRecovery":Mock(document=lambda uid:secret)}[name]
        profile.get.return_value.to_dict.return_value = record
        saved = {}
        secret.set.side_effect = saved.update
        secret.get.return_value.to_dict.side_effect = saved.copy
        db.transaction.return_value.delete.side_effect = lambda ref:saved.clear()
        user = SimpleNamespace(uid="u4", disabled=False, custom_claims={}, tokens_valid_after_timestamp=12,
                               provider_data=[SimpleNamespace(provider_id="password")])
        auth.get_user_by_email.return_value = user
        fields = ("writer_01", "owner@example.test")
        code = store.issue_recovery("u4", fields[0])
        self.assertNotIn(code.replace("-", ""), str(saved))
        with patch("google.cloud.firestore.transactional", lambda f:f):
            user.custom_claims = {"role":"admin"}
            self.assertFalse(store.recover_password(*fields, code, "new-example"))
            user.custom_claims = {}
            self.assertFalse(store.recover_password(*fields, "wrong", "new-example"))
            auth.update_user.assert_not_called()
            self.assertTrue(store.recover_password(*fields, code, "new-example"))
            self.assertFalse(store.recover_password(*fields, code, "new-example"))
            auth.update_user.assert_called_once_with("u4", password="new-example")
            auth.revoke_refresh_tokens.assert_called_once_with("u4")

    def test_session_creates_then_reuses_user(self):
        first = self.post("/api/session", {"display_name": "  글쓴이  "})
        self.assertEqual(first.status_code, 200, first.text)
        body = first.json()
        self.assertTrue(body["created"])
        self.assertEqual(body["display_name"], "글쓴이")
        self.assertEqual(body["role"], "member")
        self.assertEqual(body["plan_code"], "free")
        self.assertFalse(body["email_verified"])
        self.assertEqual(self.backend.users["u1"]["emailLower"], "writer@example.test")
        second = self.post("/api/session")
        self.assertFalse(second.json()["created"])
        self.assertEqual(second.json()["display_name"], "글쓴이")

    def test_id_account_exposes_username_not_internal_email(self):
        body = self.post("/api/session", {"display_name": "작가"}, token="id-user").json()
        self.assertEqual(body["username"], "writer_01")
        self.assertIsNone(body["email"])
        self.assertNotIn("id.factaiwrite.web.app", json.dumps(body))
        self.assertEqual(self.backend.users["u4"]["username"], "writer_01")
        self.assertIsNone(self.backend.users["u4"]["emailLower"])

    def test_signup_name_fills_nameless_first_session(self):
        self.post("/api/session")
        self.assertEqual(self.post("/api/session", {"display_name": "새 이름"}).json()["display_name"], "새 이름")
        # An existing name is not overwritten by a later session call.
        self.assertEqual(self.post("/api/session", {"display_name": "다른 이름"}).json()["display_name"], "새 이름")

    def test_role_only_from_known_claims(self):
        self.assertEqual(self.post("/api/session", token="admin").json()["role"], "admin")
        self.assertEqual(self.post("/api/session", token="forged-role").json()["role"], "member")
        r = self.post("/api/session", {"role": "admin"})
        self.assertEqual(r.status_code, 422)

    def test_suspended_account_rejected(self):
        self.post("/api/session")
        self.backend.users["u1"]["status"] = "suspended"
        self.assertEqual(self.post("/api/session").status_code, 403)

    def test_profile_update_validation(self):
        self.post("/api/session", {"display_name": "기존 이름"})
        self.assertEqual(self.post("/api/account/profile", {"display_name": "   "}).status_code, 422)
        self.assertEqual(self.post("/api/account/profile", {"display_name": "가" * 41}).status_code, 422)
        for name in ("김", "  김  ", "ㅁOㅈ", "김ᅡ민", "홍길동1", "김２민", "홍@길동", "A_B", "김민😀"):
            with self.subTest(name=name):
                response = self.post("/api/account/profile", {"display_name": name})
                self.assertEqual(response.status_code, 422)
                self.assertEqual(response.json()["detail"], "이름을 올바르게 입력해 주세요.")
                self.assertEqual(self.backend.users["u1"]["displayName"], "기존 이름")
        r = self.post("/api/account/profile", {"display_name": "  바뀐 이름  "})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["display_name"], "바뀐 이름")

    def test_logout_revokes(self):
        self.assertEqual(self.post("/api/auth/logout").json(), {"signed_out": True})
        self.assertEqual(self.backend.revoked, ["u1"])
        self.assertEqual(self.post("/api/auth/logout", {"uid": "someone"}).status_code, 422)

    def test_plans_public_active_sorted(self):
        r = self.client.get("/api/plans", headers={"host": HOST})
        self.assertEqual(r.status_code, 200)
        self.assertEqual([p["code"] for p in r.json()["plans"]], ["free", "plus"])

    def test_backend_outage_is_503_without_detail_leak(self):
        self.backend.down = True
        r = self.post("/api/session")
        self.assertEqual(r.status_code, 503)
        self.assertNotIn("Traceback", r.text)

    def test_account_post_still_requires_origin(self):
        r = self.client.post("/api/session", json={}, headers={"host": HOST, "authorization": "Bearer good"})
        self.assertEqual(r.status_code, 403)


class AccountsOffByDefault(unittest.TestCase):
    def test_local_default_has_no_account_routes(self):
        self.assertFalse(load_deployment({}).accounts)
        app = service.create_app(deployment=Deployment())
        try:
            client = TestClient(app)
            self.assertEqual(client.get("/api/plans").status_code, 404)
            self.assertEqual(client.get("/api/health").json()["accounts"], "off")
        finally:
            app.state.engine_runner.executor.shutdown(wait=True)

    def test_invalid_accounts_value(self):
        with self.assertRaises(ValueError):
            load_deployment({"HWT_ACCOUNTS": "yes"})


if __name__ == "__main__":
    unittest.main()


class AdminRoutes(unittest.TestCase):
    """Admin search/reset with the fake backend; the role claim gates every call."""

    def setUp(self):
        self.backend = FakeBackend()
        self.backend.tokens["member2"] = {"uid": "u5", "email": "reader@id.factaiwrite.web.app"}
        self.backend.audit = []
        self.backend.passwords = {}

        def search_users(prefix, limit):
            rows = [{"uid": uid, **data} for uid, data in self.backend.users.items()
                    if (data.get("username") or "").startswith(prefix)]
            return rows[:limit]

        def reset_password(actor, target, password, reason):
            from web_starter.accounts import NotFound
            if target not in self.backend.users:
                raise NotFound
            self.backend.passwords[target] = password
            self.backend.revoked.append(target)
            self.backend.users[target]["mustChangePassword"] = True
            self.backend.audit.append({"actor": actor, "target": target, "reason": reason})
            return dict(self.backend.users[target])

        def password_changed(uid):
            self.backend.users[uid]["mustChangePassword"] = False
            return dict(self.backend.users[uid])

        self.backend.search_users = search_users
        self.backend.reset_password = reset_password
        self.backend.password_changed = password_changed
        deployment = Deployment(hosted=True, allowed_hosts=frozenset({HOST}),
                                allowed_origins=frozenset({ORIGIN}), accounts=True)
        self.app = service.create_app(deployment=deployment, account_router=build_router(lambda: self.backend))
        self.client = TestClient(self.app, client=("203.0.113.7", 5000))
        for token in ("id-user", "member2", "admin"):
            self.call("POST", "/api/session", token, {})

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def call(self, method, path, token, body=None):
        headers = {"host": HOST, "origin": ORIGIN}
        if token:
            headers["authorization"] = "Bearer " + token
        if method == "GET":
            return self.client.get(path, headers=headers)
        return self.client.post(path, json=body, headers=headers)

    def test_member_and_anonymous_are_rejected(self):
        self.assertEqual(self.call("GET", "/api/admin/accounts", None).status_code, 401)
        self.assertEqual(self.call("GET", "/api/admin/accounts", "id-user").status_code, 403)
        self.assertEqual(self.call("POST", "/api/admin/accounts/u5/password-reset", "forged-role",
                                   {"reason": "x"}).status_code, 403)
        self.assertEqual(self.backend.passwords, {})

    def test_search_by_id_prefix(self):
        r = self.call("GET", "/api/admin/accounts?q=writ", "admin")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual([a["username"] for a in r.json()["accounts"]], ["writer_01"])
        self.assertNotIn("password", r.text.lower().replace("must_change_password", ""))
        self.assertEqual(self.call("GET", "/api/admin/accounts?q=a%27b", "admin").status_code, 422)

    def test_reset_issues_one_time_password_revokes_and_audits(self):
        r = self.call("POST", "/api/admin/accounts/u4/password-reset", "admin", {"reason": "  회원 요청  "})
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        password = body["temporary_password"]
        self.assertEqual(len(password), 12)
        self.assertTrue(any(c.isdigit() for c in password) and any(c.isupper() for c in password))
        self.assertEqual(self.backend.passwords["u4"], password)
        self.assertIn("u4", self.backend.revoked)
        self.assertEqual(self.backend.audit, [{"actor": "u2", "target": "u4", "reason": "회원 요청"}])
        self.assertNotIn(password, json.dumps(self.backend.audit))
        session = self.call("POST", "/api/session", "id-user", {}).json()
        self.assertTrue(session["must_change_password"])
        cleared = self.call("POST", "/api/account/password-changed", "id-user", {}).json()
        self.assertFalse(cleared["must_change_password"])

    def test_reset_validation(self):
        self.assertEqual(self.call("POST", "/api/admin/accounts/u4/password-reset", "admin", {"reason": " "}).status_code, 422)
        self.assertEqual(self.call("POST", "/api/admin/accounts/u4/password-reset", "admin", {}).status_code, 422)
        self.assertEqual(self.call("POST", "/api/admin/accounts/nope/password-reset", "admin", {"reason": "x"}).status_code, 404)
        self.assertEqual(self.call("POST", "/api/admin/accounts/u2/password-reset", "admin", {"reason": "x"}).status_code, 400)
        self.assertIn(self.call("POST", "/api/admin/accounts/bad%2Fid/password-reset", "admin", {"reason": "x"}).status_code, (404, 405))
        self.assertEqual(self.call("POST", "/api/admin/accounts/bad-id/password-reset", "admin", {"reason": "x"}).status_code, 422)
        self.assertEqual(self.backend.passwords, {})

    def test_reset_requires_origin(self):
        r = self.client.post("/api/admin/accounts/u4/password-reset", json={"reason": "x"},
                             headers={"host": HOST, "authorization": "Bearer admin"})
        self.assertEqual(r.status_code, 403)
        self.assertEqual(self.backend.passwords, {})


class HealthReportsConsentBasedStorage(unittest.TestCase):
    def test_flags_follow_accounts_mode(self):
        for accounts in (False, True):
            app = service.create_app(deployment=Deployment(accounts=accounts),
                                     account_router=build_router(FakeBackend) if accounts else None)
            try:
                body = TestClient(app).get("/api/health").json()
                # New documents stay in the browser, so the server never reports document storage.
                self.assertEqual((body["document_storage"], body["feedback_collection"]), (False, accounts))
            finally:
                app.state.engine_runner.executor.shutdown(wait=True)
