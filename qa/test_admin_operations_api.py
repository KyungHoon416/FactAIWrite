"""Admin operations API: pure helpers and route behaviour without Firestore
(Firestore-backed flows are in test_members_emulator)."""
import unittest

from fastapi.testclient import TestClient

from qa.test_accounts import FakeBackend, HOST, ORIGIN
from web_starter import app as service
from web_starter.accounts import _admin_row, build_router
from web_starter.config import Deployment
from web_starter.members import PolicyRequest, payment_status


class PaymentStatus(unittest.TestCase):
    def test_mapping(self):
        cases = [(None, "unpaid"), ({"status": "failed"}, "unpaid"), ({"status": "canceled"}, "unpaid"),
                 ({"status": "paid", "amount": 9900}, "paid"), ({"status": "refunded"}, "refunded"),
                 ({"status": "paid", "amount": 9900, "refundedAmount": 3000}, "partial_refund"),
                 ({"status": "paid", "amount": 9900, "refundedAmount": 9900}, "refunded"),
                 ({"status": "partially_refunded", "amount": 9900, "refundedAmount": 100}, "partial_refund")]
        for payment, expected in cases:
            with self.subTest(payment=payment):
                self.assertEqual(payment_status(payment), expected)


class AdminRow(unittest.TestCase):
    def test_stats_are_omitted_not_guessed_when_unavailable(self):
        row = _admin_row({"uid": "u1", "username": "kim"})
        self.assertNotIn("payment_status", row)
        self.assertNotIn("total_review_count", row)
        row = _admin_row({"uid": "u1"}, {"payment_status": "paid", "total_review_count": 4})
        self.assertEqual((row["payment_status"], row["total_review_count"]), ("paid", 4))


class PolicyValidation(unittest.TestCase):
    def test_kind_and_lengths(self):
        ok = PolicyRequest(kind="이용약관", title=" 약관 ", body=" 내용 ")
        self.assertEqual((ok.title, ok.body), ("약관", "내용"))
        for bad in ({"kind": "광고", "title": "a", "body": "b"}, {"kind": "이용약관", "title": " ", "body": "b"},
                    {"kind": "이용약관", "title": "a" * 121, "body": "b"},
                    {"kind": "이용약관", "title": "a", "body": "b" * 60001}):
            with self.subTest(bad=list(bad)), self.assertRaises(Exception):
                PolicyRequest(**bad)


class RoutesWithoutMemberStore(unittest.TestCase):
    """The fake account backend has no Firestore member store: lists still load,
    data-backed admin endpoints answer 503 instead of inventing numbers."""
    def setUp(self):
        self.backend = FakeBackend()
        deployment = Deployment(hosted=True, allowed_hosts=frozenset({HOST}), allowed_origins=frozenset({ORIGIN}),
                                accounts=True)
        self.app = service.create_app(deployment=deployment, account_router=build_router(lambda: self.backend))
        self.client = TestClient(self.app, client=("203.0.113.7", 5000))

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def get(self, path, token="admin"):
        return self.client.get(path, headers={"host": HOST, "origin": ORIGIN, "authorization": "Bearer " + token})

    def test_directory_profiles_require_admin_and_explicit_request(self):
        member = dict(uid="one", username="sample", signupAcknowledgement={"version": "2.2"},
                      recoveryEmailLower="User@example.test", marketingChoices={"email": False, "other": True})
        social = dict(uid="two", socialProvider="naver", emailLower="sns@example.test",
                      signupAcknowledgement={"privacy_agreed": True},
                      socialEmailChoice={"provider": "naver", "agreed": False})
        self.backend.search_users = lambda prefix, limit: [member, social]
        path = "/api/admin/accounts"
        self.assertNotIn("user@example.test", self.get(path).text.lower())
        path += "?include_profile=true"
        self.assertEqual(self.get(path, "good").status_code, 403)
        result = self.get(path)
        self.assertIn("no-store", result.headers["cache-control"])
        rows = result.json()["accounts"]
        self.assertEqual(rows[0]["member_profile"], {"login_provider": "username",
                         "registered_email": "user@example.test", "preferences": {"email": False}})
        self.assertNotIn("sns@example.test", result.text)
        social["socialEmailChoice"]["agreed"] = True
        self.assertEqual(self.get(path).json()["accounts"][1]["member_profile"]["registered_email"],
                         "sns@example.test")
        for changes in (dict(roleMirror="admin"), dict(deletedAt=True), dict(signupAcknowledgement=None),
                        dict(recoveryEmailLower="alias@id.factaiwrite.web.app")):
            self.backend.search_users = lambda prefix, limit: [{**member, **changes}]
            self.assertFalse(self.get(path).json()["accounts"][0]["member_profile"].get("registered_email"))

    def test_admin_only_and_unavailable_store(self):
        for path in ("/api/admin/revenue?days=7", "/api/admin/policies"):
            self.assertEqual(self.get(path, "good").status_code, 403, path)
            self.assertEqual(self.get(path).status_code, 503, path)

    def test_paths_are_registered(self):
        paths = set(self.app.openapi()["paths"])
        self.assertTrue({"/api/admin/revenue", "/api/admin/policies", "/api/admin/policies/{policy_id}",
                         "/api/admin/traffic", "/api/traffic/events"} <= paths)

    def test_traffic_off_by_default(self):
        self.assertFalse(self.client.get("/api/health", headers={"host": HOST}).json()["traffic_collection"])
        body = {"version": 1, "consent_version": 1, "event_id": "0aa1f668-6835-4763-9ae0-5af955127e69",
                "session_id": "65c58d01-0b2d-4250-9011-721b94b1af24", "kind": "page_view", "page": "home",
                "source": "direct_or_unknown"}
        r = self.client.post("/api/traffic/events", json=body, headers={"host": HOST, "origin": ORIGIN})
        self.assertEqual(r.status_code, 404)  # collection disabled: nothing is accepted or stored
        self.assertEqual(self.get("/api/admin/traffic?days=7", "good").status_code, 403)


class TrafficConfig(unittest.TestCase):
    def test_flag_validation(self):
        from web_starter.config import load_deployment
        self.assertFalse(load_deployment({}).traffic)
        self.assertTrue(load_deployment({"HWT_TRAFFIC": "on", "HWT_ACCOUNTS": "firebase"}).traffic)
        for env in ({"HWT_TRAFFIC": "on"}, {"HWT_TRAFFIC": "yes", "HWT_ACCOUNTS": "firebase"}):
            with self.subTest(env=env), self.assertRaises(ValueError):
                load_deployment(env)


if __name__ == "__main__":
    unittest.main()
