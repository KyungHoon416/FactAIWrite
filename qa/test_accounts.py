"""Account routes with an in-memory Firebase stand-in; no network or credentials."""
import importlib
import json
import unittest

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

    def upsert_user(self, uid, email, display_name, role):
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
        self.post("/api/session")
        self.assertEqual(self.post("/api/account/profile", {"display_name": "   "}).status_code, 422)
        self.assertEqual(self.post("/api/account/profile", {"display_name": "가" * 41}).status_code, 422)
        r = self.post("/api/account/profile", {"display_name": "바뀐 이름"})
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
