"""Local-only Firebase link API checks. No real Firebase Auth calls."""
import os
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import uuid
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

from web_starter import email_reset as recovery
from web_starter.accounts import FirebaseBackend, build_router
from web_starter.app import create_app
from web_starter.config import Deployment

HOST = "factaiwrite.web.app"
ORIGIN = "https://" + HOST
LOGIN = {"username": "writer"}
INFO = {**LOGIN, "email": "Member@example.test"}


@unittest.skipUnless(os.getenv("FIRESTORE_EMULATOR_HOST", "").startswith("127.0.0.1:"),
                     "requires a local Firestore emulator")
class EmailReset(unittest.TestCase):
    def setUp(self):
        from google.cloud import firestore
        db = firestore.Client(project="demo-factai-temppw")
        self.addCleanup(db.close)
        self.uid = uuid.uuid4().hex
        self.ref = db.collection("resetMailLocks").document(self.uid)
        self.profile = db.collection("users").document(self.uid)
        self.profile.set({"status":"active", "roleMirror":"member", "username":"writer",
                          "recoveryEmailLower":"member@example.test"})
        self.account = SimpleNamespace(uid=self.uid, disabled=False, custom_claims={}, email=INFO["email"].lower(), email_verified=True,
                                       provider_data=[SimpleNamespace(provider_id="password")])
        self.auth = Mock()
        self.auth.get_user_by_email.return_value = self.account
        self.store = FirebaseBackend(auth=self.auth, db=db)
        self.claims = {"uid": self.uid, "email":"writer@id.factaiwrite.web.app",
                       "firebase":{"sign_in_provider":"password"}, "auth_time":int(time.time())}
        self.store.verify = lambda token: self.claims
        router = build_router(lambda: self.store)
        app = create_app(account_router=router, deployment=Deployment(
            hosted=True, allowed_hosts=frozenset({HOST}), allowed_origins=frozenset({ORIGIN}), accounts=True))
        self.addCleanup(app.state.engine_runner.executor.shutdown)
        self.client = TestClient(app, base_url=ORIGIN, headers={"origin":ORIGIN}, client=("203.0.113.7",5000))
        self.addCleanup(self.client.close)
        self.auth.get_user.return_value = self.account
        self.addCleanup(self.ref.delete)
        self.addCleanup(self.profile.delete)
        self.headers = {"Authorization": "Bearer synthetic"}
        self.http = self.enterContext(patch.object(recovery.requests, "post"))
        self.enterContext(patch.object(recovery, "web_key", return_value="local-only"))
        self.http.return_value.status_code = 200
        self.http.return_value.json.return_value = {}

    def link(self, body=INFO, status=200):
        response = self.client.post("/api/auth/recovery/email-link", json=body)
        self.assertEqual(response.status_code, status, response.text)
        self.assertIn("no-store", response.headers["cache-control"])
        return response.json()

    def test_link_cooldown(self):
        now = Mock(return_value=1000)
        with patch.object(recovery, "time", SimpleNamespace(time=now)):
            self.assertEqual(self.link(), {"sent": True, "retry_after": 180})
            self.assertTrue(self.http.call_args.args[0].endswith("/accounts:sendOobCode"))
            self.assertEqual(self.http.call_args.kwargs["json"],
                             {"requestType": "PASSWORD_RESET", "email": self.account.email})
            now.return_value = 1179
            self.assertEqual(self.link(), {"sent": False, "retry_after": 1})
            now.return_value = 1180
            self.assertTrue(self.link()["sent"])
        self.assertEqual(self.http.call_count, 2)
        self.auth.update_user.assert_not_called()

    def test_concurrent(self):
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(self.link, [INFO, INFO]))
        self.assertEqual(sum(result["sent"] for result in results), 1)
        self.http.assert_called_once()

    def test_do_not_dispatch(self):
        self.assertFalse(self.link({**INFO, "email": "another@example.test"})["sent"])
        self.account.disabled = True
        self.assertFalse(self.link()["sent"])
        self.account.disabled = False
        self.profile.update({"roleMirror": "admin"})
        self.assertFalse(self.link()["sent"])
        self.profile.update({"roleMirror": "member", "socialProvider": "google.com"})
        self.assertFalse(self.link()["sent"])
        self.http.assert_not_called()

    def test_legacy_address_requires_verified_link(self):
        self.account.email = self.claims["email"]
        self.assertFalse(self.link()["sent"])
        self.http.assert_not_called()
        check = self.client.post("/api/account/recovery-email/check",
            headers=self.headers, json={"contact_email": INFO["email"]})
        self.assertEqual(check.status_code, 200, check.text)
        self.assertEqual(self.profile.get().to_dict()["recoveryEmailLower"], INFO["email"].lower())
        self.account.email = "changed@example.test"
        self.claims["email"] = self.account.email
        self.assertEqual(self.client.post("/api/session", headers=self.headers, json={}).status_code, 403)
        self.claims["email_verified"] = True
        result = self.client.post("/api/session", headers=self.headers, json={})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()["username"], "writer")
        self.assertTrue(result.json()["reset_email_linked"])
        self.assertTrue(self.link({**LOGIN, "email": self.account.email})["sent"])

    def test_failed_dispatch(self):
        self.http.return_value.status_code = 500
        self.link(status=503)
        self.assertFalse(self.ref.get().exists)
        self.http.return_value.status_code = 200
        self.assertTrue(self.link()["sent"])

    def test_login_requires_firebase_proof(self):
        def login():
            return self.client.post("/api/auth/id-login", json={**LOGIN, "password": "local-only"})
        self.assertEqual(login().status_code, 401)
        proof = {"localId": "another", "idToken": "synthetic", "email": self.account.email}
        self.http.return_value.json.return_value = proof
        self.assertEqual(login().status_code, 401)
        proof["localId"] = self.uid
        self.assertEqual(login().json(), {"address": self.account.email})
        self.assertTrue(self.http.call_args.args[0].endswith("/accounts:signInWithPassword"))

    def test_signup_real_email_and_unique_id(self):
        self.profile.delete()
        self.claims["email"] = self.account.email
        signup = {**LOGIN, "contact_email": self.account.email, "display_name": "테스트",
                  "signup_acknowledgement": {"version": "2.2", "age_15_or_older": True,
                      "terms_agreed": True, "privacy_agreed": False, "marketing": False, "advertising": False}}
        def session(data):
            return self.client.post("/api/session", headers=self.headers, json=data)
        self.assertEqual(session({**signup, "contact_email":"other@example.test"}).status_code, 422)
        result = session(signup)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertTrue(result.json()["reset_email_linked"])
        self.assertEqual(session({}).json()["username"], LOGIN["username"])
        self.assertFalse(self.store.id_available(LOGIN["username"]))
        self.claims.update(uid=uuid.uuid4().hex, email="new@example.test")
        self.addCleanup(self.store._db.collection("users").document(self.claims["uid"]).delete)
        conflict = session({**signup, "contact_email": self.claims["email"]})
        self.assertEqual(conflict.status_code, 409, conflict.text)
        self.assertEqual(conflict.headers["X-Signup-Conflict"], "username")


@unittest.skipUnless(os.getenv("FIREBASE_AUTH_EMULATOR_HOST", "").startswith("127.0.0.1:")
                     and os.getenv("FIRESTORE_EMULATOR_HOST", "").startswith("127.0.0.1:")
                     and os.getenv("GCLOUD_PROJECT") == "demo-factai-temppw", "requires local Auth and Firestore")
class LinkIntegration(unittest.TestCase):
    def test_reset_and_sign_in(self):
        import firebase_admin
        from firebase_admin import auth
        from google.cloud import firestore
        import requests

        project = os.environ["GCLOUD_PROJECT"]
        origin = "http://" + os.environ["FIREBASE_AUTH_EMULATOR_HOST"]
        target = origin + "/identitytoolkit.googleapis.com/v1/accounts:"
        app = firebase_admin.initialize_app(options={"projectId": project}, name="local-mail-test")
        self.addCleanup(firebase_admin.delete_app, app)
        db = firestore.Client(project=project)
        self.addCleanup(db.close)
        address = uuid.uuid4().hex + "@example.test"
        username = "local" + uuid.uuid4().hex[:10]
        user = auth.create_user(email=address, password="before-local", app=app)
        self.addCleanup(auth.delete_user, user.uid, app=app)
        profile = db.collection("users").document(user.uid)
        profile.set({"status":"active", "roleMirror":"member", "username":username, "recoveryEmailLower":address})
        self.addCleanup(profile.delete)
        self.addCleanup(db.collection("resetMailLocks").document(user.uid).delete)
        store = FirebaseBackend(auth=SimpleNamespace(
            get_user=lambda uid: auth.get_user(uid, app=app),
            get_user_by_email=lambda email: auth.get_user_by_email(email, app=app)), db=db)
        from fastapi import FastAPI
        api = FastAPI()
        api.include_router(build_router(lambda: store))
        client = self.enterContext(TestClient(api))
        def local_post(url, **kwargs):
            action = url.rsplit(":", 1)[1]
            return requests.post(target + action, params={"key":"demo"}, **kwargs)
        self.enterContext(patch.object(recovery, "requests", SimpleNamespace(post=local_post)))
        self.enterContext(patch.object(recovery, "web_key", return_value="demo"))
        result = client.post("/api/auth/recovery/email-link", json={"username":username, "email":address})
        self.assertEqual(result.status_code, 200)
        self.assertTrue(result.json()["sent"])
        mailbox = requests.get(origin + "/emulator/v1/projects/" + project + "/oobCodes", timeout=5).json()
        code, = [m["oobCode"] for m in mailbox["oobCodes"] if m["email"] == address]
        result = requests.post(target + "resetPassword", params={"key":"demo"},
                               json={"oobCode":code, "newPassword":"after-local"}, timeout=5)
        self.assertEqual(result.status_code, 200)
        def login(password):
            return client.post("/api/auth/id-login", json={"username":username, "password":password})
        self.assertEqual(login("before-local").status_code, 401)
        self.assertEqual(login("after-local").json(), {"address":address})
