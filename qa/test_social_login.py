"""Kakao/Naver sign-in routes with mocked providers and an in-memory Firebase stand-in.

No network, no real keys. Synthetic client IDs and secrets only.
"""
import contextlib
import io
import logging
import re
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient

from qa.test_accounts import FakeBackend, HOST, ORIGIN
from web_starter import app as service
from web_starter import social
from web_starter.accounts import UID_PATTERN, build_router
from web_starter.config import Deployment

SECRET = "synthetic-secret-Q4W"
CONFIG = social.SocialConfig.from_env({
    "KAKAO_CLIENT_ID": "kakao-rest-key", "KAKAO_CLIENT_SECRET": SECRET,
    "NAVER_CLIENT_ID": "naver-client-id", "NAVER_CLIENT_SECRET": SECRET + "-n",
})
CODE = "synthetic-code-7Z"
ACCESS = "synthetic-access-token-7Z"


class SocialBackend(FakeBackend):
    def __init__(self):
        super().__init__()
        self.minted = []
        self.existing = True

    def has_member(self, uid):
        return self.existing

    def custom_token(self, uid, provider, email=None):
        self.minted.append((uid, provider))
        return f"header.payload-{len(self.minted)}.signature"


class Provider:
    """Records provider calls; answers like Kakao/Naver would."""

    def __init__(self, member=4242, naver_id="nv-AbC_9-x", fail=False):
        self.posts, self.gets, self.member, self.naver_id, self.fail = [], [], member, naver_id, fail

    def post_form(self, url, data):
        self.posts.append((url, dict(data)))
        if self.fail:
            raise social.SocialError("provider said no")
        return {"access_token": ACCESS, "token_type": "bearer"}

    def get_json(self, url, token):
        self.gets.append((url, token))
        if "kakao" in url:
            return {"id": self.member, "connected_at": "2026-12-10T00:00:00Z"}
        return {"resultcode": "00", "message": "success", "response": {"id": self.naver_id}}


class SocialLoginTests(unittest.TestCase):
    def setUp(self):
        self.backend = SocialBackend()
        self.provider = Provider()
        self.patches = [patch.object(social, "post_form", self.provider.post_form),
                        patch.object(social, "get_json", self.provider.get_json)]
        for p in self.patches:
            p.start()
        self.app = self.make_app(CONFIG)
        self.client = TestClient(self.app, base_url="https://" + HOST, client=("203.0.113.7", 5000),
                                 follow_redirects=False)

    def make_app(self, config):
        deployment = Deployment(hosted=True, allowed_hosts=frozenset({HOST}),
                                allowed_origins=frozenset({ORIGIN}), accounts=True)
        return service.create_app(deployment=deployment,
                                  account_router=build_router(lambda: self.backend, social=config))

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def start(self, provider="kakao"):
        r = self.client.get(f"/api/auth/{provider}/start")
        self.assertEqual(r.status_code, 302, r.text)
        return r, parse_qs(urlsplit(r.headers["location"]).query)["state"][0]

    def exchange(self, origin=ORIGIN):
        headers = {"content-type": "application/json"}
        if origin:
            headers["origin"] = origin
        return self.client.post("/api/auth/social/exchange", content=b"{}", headers=headers)

    def test_not_configured_is_404_and_health_lists_nothing(self):
        app = self.make_app(social.SocialConfig.from_env({}))
        client = TestClient(app, base_url="https://" + HOST, follow_redirects=False)
        try:
            self.assertEqual(client.get("/api/auth/kakao/start").status_code, 404)
            self.assertEqual(client.get("/api/auth/naver/callback?code=x&state=y").status_code, 404)
            self.assertEqual(client.get("/api/health").json()["social_login"], [])
        finally:
            app.state.engine_runner.executor.shutdown(wait=True)
        self.assertEqual(self.client.get("/api/health").json()["social_login"], ["kakao", "naver"])
        self.assertIs(self.client.get("/api/health").json()["document_storage"], False)
        self.assertEqual(self.client.get("/api/auth/google/start").status_code, 422)

    def test_start_redirects_with_state_cookie(self):
        r, state = self.start("kakao")
        target = urlsplit(r.headers["location"])
        query = parse_qs(target.query)
        self.assertEqual(f"{target.scheme}://{target.netloc}{target.path}", "https://kauth.kakao.com/oauth/authorize")
        self.assertEqual(query["client_id"], ["kakao-rest-key"])
        self.assertEqual(query["prompt"], ["login"])
        self.assertEqual(query["redirect_uri"], ["https://factaiwrite.web.app/api/auth/kakao/callback"])
        self.assertEqual(query["response_type"], ["code"])
        self.assertGreaterEqual(len(state), 40)
        cookie = r.headers["set-cookie"]
        for part in (f"__session=st.kakao.{state}", "HttpOnly", "Max-Age=600", "Path=/api/auth",
                     "SameSite=lax", "Secure"):
            self.assertIn(part, cookie)
        self.assertNotIn(SECRET, r.headers["location"] + cookie)
        self.assertEqual(r.headers["cache-control"], "no-store")
        second, other = self.start("kakao")
        self.assertEqual(parse_qs(urlsplit(second.headers["location"]).query)["prompt"], ["login"])
        self.assertNotEqual(state, other)

    def test_first_signup_consent_before_token(self):
        self.backend.existing = False
        for provider in ("kakao", "naver"):
            for outcome in ("accepted", "optional_declined", "cancelled", "changed", "stale"):
                with self.subTest(provider=provider, outcome=outcome):
                    self.backend.minted.clear()
                    _, state = self.start(provider)
                    base = f"/api/auth/{provider}/callback?"
                    first = ({"id": 42, "kakao_account": {"email_needs_agreement": True}}
                             if provider == "kakao" else {"resultcode": "00", "response": {"id": "42"}})
                    with patch.object(social, "get_json", return_value=first):
                        r = self.client.get(base + f"code={CODE}&state={state}")
                    target = urlsplit(r.headers["location"])
                    self.assertEqual(target.hostname, "kauth.kakao.com" if provider == "kakao" else "nid.naver.com")
                    query = parse_qs(target.query)
                    if provider == "kakao":
                        self.assertEqual(query["scope"], ["account_email"])
                        self.assertNotIn("prompt", query)
                    else:
                        self.assertEqual(query["auth_type"], ["reprompt"])
                    fresh = query["state"][0]
                    self.assertNotEqual(state, fresh)
                    self.assertNotIn(social.social_uid(provider, "42"), target.query)
                    self.assertFalse(self.backend.minted)
                    member = 99 if outcome == "changed" else 42
                    email = "member@example.test"
                    final = ({"id": member, "kakao_account": {"email": email}}
                             if provider == "kakao" else {"resultcode": "00", "response": {"id": str(member), "email": email}})
                    params = "error=access_denied" if outcome == "cancelled" else "code=second"
                    with patch.object(social, "get_json", return_value=first if outcome == "optional_declined" else final):
                        r = self.client.get(base + params + "&state=" + (state if outcome == "stale" else fresh))
                    if outcome in ("accepted", "optional_declined"):
                        self.assertEqual(r.headers["location"], "/pages/login/#login?social=" + provider)
                        self.assertEqual(self.exchange().json()["provider"], provider)
                    else:
                        self.assertIn("social_error=", r.headers["location"])
                        self.assertFalse(self.backend.minted)

    def test_kakao_full_flow_and_one_time_exchange(self):
        _, state = self.start("kakao")
        r = self.client.get(f"/api/auth/kakao/callback?code={CODE}&state={state}")
        self.assertEqual(r.status_code, 302)
        self.assertEqual(r.headers["location"], "/pages/login/#login?social=kakao")
        url, data = self.provider.posts[0]
        self.assertEqual(url, "https://kauth.kakao.com/oauth/token")
        self.assertEqual(data, {"grant_type": "authorization_code", "client_id": "kakao-rest-key",
                                "client_secret": SECRET, "code": CODE,
                                "redirect_uri": "https://factaiwrite.web.app/api/auth/kakao/callback"})
        self.assertEqual(self.provider.gets, [("https://kapi.kakao.com/v2/user/me", ACCESS)])
        uid, provider = self.backend.minted[0]
        self.assertEqual((uid, provider), (social.social_uid("kakao", "4242"), "kakao"))
        self.assertRegex(uid, UID_PATTERN)
        self.assertNotIn("4242", uid)
        self.assertIn("ct.kakao.header.payload-1.signature", r.headers["set-cookie"])
        self.assertIn("Max-Age=120", r.headers["set-cookie"])
        for secret in (CODE, ACCESS, SECRET, "4242", "payload-1"):
            self.assertNotIn(secret, r.headers["location"])

        self.assertEqual(self.exchange(origin=None).status_code, 403)   # same-origin JSON only
        got = self.exchange()
        self.assertEqual(got.status_code, 200, got.text)
        self.assertEqual(got.json(), {"provider": "kakao", "custom_token": "header.payload-1.signature"})
        self.assertIn('__session=""', got.headers["set-cookie"])
        self.assertEqual(self.exchange().status_code, 401)               # once only

    def test_naver_flow_sends_state_and_reads_string_id(self):
        _, state = self.start("naver")
        r = self.client.get(f"/api/auth/naver/callback?code={CODE}&state={state}")
        self.assertEqual(r.headers["location"], "/pages/login/#login?social=naver")
        url, data = self.provider.posts[0]
        self.assertEqual(url, "https://nid.naver.com/oauth2.0/token")
        self.assertEqual(data["state"], state)
        self.assertEqual(data["client_secret"], SECRET + "-n")
        self.assertNotIn("redirect_uri", data)
        self.assertEqual(self.backend.minted, [(social.social_uid("naver", "nv-AbC_9-x"), "naver")])
        self.assertEqual(self.exchange().json()["provider"], "naver")

    def test_kakao_email_is_optional_and_bound_to_signed_provider(self):
        from unittest.mock import Mock
        from web_starter.accounts import FirebaseBackend
        auth = Mock()
        auth.create_custom_token.return_value = b"header.payload.signature"
        backend = FirebaseBackend(auth=auth, db=Mock())
        address = "reader@kakao.com"
        for account, allowed in (
                ({"email": address, "is_email_valid": True, "email_needs_agreement": False}, True),
                ({"email": address, "email_needs_agreement": True}, False),
                ({"email": address, "is_email_valid": False}, False),
                ({"email": "member@id.factaiwrite.web.app"}, False),
                ({"email": "broken"}, False), (None, False)):
            with self.subTest(account=account):
                _, state = self.start("kakao")
                profile = {"id": 4242, "kakao_account": account}
                with patch.object(social, "get_json", return_value=profile), patch.object(
                        self.backend, "custom_token", backend.custom_token):
                    response = self.client.get(f"/api/auth/kakao/callback?code={CODE}&state={state}")
                self.assertEqual(response.headers["location"], "/pages/login/#login?social=kakao")
                claims = {"provider": "kakao"}
                if allowed:
                    claims["kakao_email"] = address
                auth.create_custom_token.assert_called_with(social.social_uid("kakao", "4242"), claims)
                self.assertEqual(self.exchange().json()["provider"], "kakao")

    def test_naver_email_only_in_signed_profile_claim(self):
        from unittest.mock import Mock
        from web_starter.accounts import FirebaseBackend
        auth = Mock()
        auth.create_custom_token.return_value = b"header.payload.signature"
        backend = FirebaseBackend(auth=auth, db=Mock())
        for supplied, expected in (("Reader@Example.test", "reader@example.test"),
                                   ("reader@id.factaiwrite.web.app", None), (None, None), ("broken", None)):
            _, state = self.start("naver")
            profile = {"resultcode": "00", "response": {"id": "member", "email": supplied}}
            with patch.object(social, "get_json", return_value=profile), patch.object(
                    self.backend, "custom_token", backend.custom_token):
                response = self.client.get(f"/api/auth/naver/callback?code={CODE}&state={state}")
            self.assertEqual(response.headers["location"], "/pages/login/#login?social=naver")
            claims = {"provider": "naver"}
            if expected:
                claims["naver_email"] = expected
            auth.create_custom_token.assert_called_with(social.social_uid("naver", "member"), claims)
            self.assertNotIn("email", self.exchange().text)

    def test_naver_account_switch_reauthenticates_each_time(self):
        kakao, _ = self.start("kakao")
        self.assertNotIn("auth_type", parse_qs(urlsplit(kakao.headers["location"]).query))
        for member_id in ("first-account", "second-account"):
            self.provider.naver_id = member_id
            start, state = self.start("naver")
            query = parse_qs(urlsplit(start.headers["location"]).query)
            self.assertEqual(query["auth_type"], ["reauthenticate"])
            self.assertNotIn("prompt", query)
            self.client.get(f"/api/auth/naver/callback?code={CODE}&state={state}")
            self.assertEqual(self.exchange().json()["provider"], "naver")
            self.assertEqual(self.backend.minted[-1], (social.social_uid("naver", member_id), "naver"))
        self.assertNotEqual(self.backend.minted[0], self.backend.minted[1])

    def test_withdrawal_does_not_sign_in_or_switch_accounts(self):
        from unittest.mock import Mock
        self.backend.members = Mock()
        nonce = "b" * 32
        for provider, member in (("kakao", "4242"), ("naver", self.provider.naver_id)):
            for ok in (True, False):
                proof = self.backend.members.withdrawal_proof
                proof.return_value = ok
                start = self.client.get(f"/api/auth/{provider}/start?withdraw={nonce}")
                state = parse_qs(urlsplit(start.headers["location"]).query)["state"][0]
                callback = self.client.get(f"/api/auth/{provider}/callback?code={CODE}&state={state}")
                proof.assert_called_with(social.social_uid(provider, member), provider, nonce)
                self.assertNotIn(ACCESS, str(callback.headers))
                if ok:
                    self.assertIn("Path=/api/account", callback.headers["set-cookie"])
                    from http.cookies import SimpleCookie
                    sealed = SimpleCookie(callback.headers.get_list("set-cookie")[-1])["__session"].value
                    uid = social.social_uid(provider, member)
                    self.assertEqual(social.withdrawal_cipher(CONFIG, provider, uid, nonce).decrypt(
                        sealed.encode(), ttl=300), ACCESS.encode())
                else:
                    self.assertNotIn("Path=/api/account", callback.headers["set-cookie"])
                self.assertIn("result=" + ("ok" if ok else "mismatch"), callback.headers["location"])
                self.assertEqual(self.exchange().status_code, 401)
            self.client.get(f"/api/auth/{provider}/start?withdraw={nonce}")
            proof.reset_mock()
            self.client.get(f"/api/auth/{provider}/callback?code={CODE}&state=forged")
            proof.assert_not_called()
        self.assertFalse(self.backend.minted)

    def test_revoke_grant_only_to_matching_provider(self):
        from cryptography.fernet import InvalidToken
        nonce = "b" * 32
        uid = social.social_uid("kakao", "4242")
        sealed = social.withdrawal_cipher(CONFIG, "kakao", uid, nonce).encrypt(ACCESS.encode()).decode()
        with patch.object(social, "_read_json", return_value={"id": 4242}) as send:
            with self.assertRaises(InvalidToken):
                social.revoke_grant(CONFIG, "kakao", "other", nonce, sealed, {}, None, "")
            send.assert_not_called()
            self.assertTrue(social.revoke_grant(CONFIG, "kakao", uid, nonce, sealed, {}, None, ""))
            self.assertEqual(send.call_args.args[0].full_url, "https://kapi.kakao.com/v1/user/unlink")
        with patch.object(social, "urlopen") as send:
            res = send.return_value.__enter__.return_value
            res.status = 200
            claims = {"firebase": {"identities": {"google.com": ["123"]}}}
            with patch.object(social, "get_json", return_value={"sub": "other"}):
                self.assertFalse(social.revoke_grant(CONFIG, "google.com", uid, None, ACCESS, claims, None, ""))
            send.assert_not_called()
            for provider, endpoint in (("naver", "https://nid.naver.com/oauth2.0/revoke"),
                                       ("google.com", "https://oauth2.googleapis.com/revoke"),
                                       ("apple.com", "https://identitytoolkit.googleapis.com/v2/accounts:revokeToken")):
                credential = ACCESS
                if provider == "naver":
                    credential = social.withdrawal_cipher(CONFIG, provider, uid, nonce).encrypt(ACCESS.encode()).decode()
                res.geturl.return_value = endpoint
                with patch.object(social, "get_json", return_value={"sub": "123"}):
                    self.assertTrue(social.revoke_grant(CONFIG, provider, uid, nonce, credential, claims, "test", "id"))
                request = send.call_args.args[0]
                self.assertEqual(request.full_url, endpoint)
                self.assertIn(ACCESS.encode(), request.data)

    def test_account_deletion_proof_is_bound_fresh_and_single_use(self):
        from time import time
        from unittest.mock import Mock
        from web_starter.members import MemberStore
        store = object.__new__(MemberStore)
        store.fs, store.db = Mock(), Mock()
        store.fs.transactional = lambda fn: fn
        doc = store.db.collection.return_value.document.return_value
        data = {"status": "active"}
        doc.get.return_value.to_dict.side_effect = lambda: data.copy()
        doc.update.side_effect = data.update
        def write(ref, patch):
            if "withdrawal" in patch:
                self.assertIs(patch["withdrawal"], store.fs.DELETE_FIELD)
                del data["withdrawal"]
            else:
                data["withdrawal"]["verified"] = True
        store.db.transaction.return_value.update.side_effect = write
        self.backend.members = store
        self.backend.delete_auth_user = Mock()
        store.delete_member = Mock(return_value={})
        headers = {"origin": ORIGIN, "authorization": "Bearer good"}
        claims = self.backend.tokens["good"]
        def remove(**params):
            return self.client.request("DELETE", "/api/account", headers=headers,
                                       json={"confirm": "회원 탈퇴", **params}).status_code
        for provider in ["password", "google.com", "apple.com"]:
            claims.update(firebase={"sign_in_provider": provider}, auth_time=int(time())-360)
            self.assertEqual(remove(), 403)
        claims.update(firebase={"sign_in_provider": "custom"}, provider="kakao")
        r = self.client.post("/api/account/withdrawal", headers=headers, json={})
        self.assertEqual(r.status_code, 200, r.text)
        nonce = r.json()["nonce"]
        self.assertEqual(remove(), 403)
        self.assertEqual(remove(withdrawal=nonce), 403)
        self.assertFalse(store.withdrawal_proof("u1", "naver", nonce))
        self.assertTrue(store.withdrawal_proof("u1", "kakao", nonce))
        data["withdrawal"]["started"] -= 360
        self.assertEqual(remove(withdrawal=nonce), 403)
        self.backend.delete_auth_user.assert_not_called()
        data["withdrawal"]["started"] = time()
        with patch.object(social, "revoke_grant", side_effect=TimeoutError) as unlink:
            result = self.client.request("DELETE", "/api/account", headers=headers,
                                         json={"confirm": "회원 탈퇴", "withdrawal": nonce})
            self.assertEqual(result.status_code, 200)
            self.assertFalse(result.json()["unlinked"])
            self.assertEqual(remove(withdrawal=nonce), 403)
            unlink.assert_called_once()
        self.backend.delete_auth_user.assert_called_once_with("u1")

    def test_state_must_match_before_any_provider_call(self):
        _, state = self.start("kakao")
        cases = [f"/api/auth/kakao/callback?code={CODE}&state=forged",
                 f"/api/auth/kakao/callback?code={CODE}",
                 f"/api/auth/naver/callback?code={CODE}&state={state}"]   # cookie made for kakao
        for path in cases:
            with self.subTest(path=path):
                self.client.cookies.set("__session", f"st.kakao.{state}", domain=HOST, path="/api/auth")
                r = self.client.get(path)
                self.assertEqual(r.headers["location"], "/pages/login/#login?social_error=failed")
        self.client.cookies.clear()
        r = self.client.get(f"/api/auth/kakao/callback?code={CODE}&state={state}")   # no cookie
        self.assertEqual(r.headers["location"], "/pages/login/#login?social_error=failed")
        self.assertEqual((self.provider.posts, self.backend.minted), ([], []))

    def test_cancel_and_provider_failures(self):
        _, state = self.start("kakao")
        r = self.client.get(f"/api/auth/kakao/callback?error=access_denied&state={state}")
        self.assertEqual(r.headers["location"], "/pages/login/#login?social_error=cancelled")
        self.provider.fail = True
        _, state = self.start("kakao")
        r = self.client.get(f"/api/auth/kakao/callback?code={CODE}&state={state}")
        self.assertEqual(r.headers["location"], "/pages/login/#login?social_error=failed")
        self.assertEqual(self.backend.minted, [])
        self.assertEqual(self.exchange().status_code, 401)
        self.provider.fail = False
        for member in ("4242", None):          # Kakao ids are numbers
            self.provider.member = member
            _, state = self.start("kakao")
            r = self.client.get(f"/api/auth/kakao/callback?code={CODE}&state={state}")
            self.assertEqual(r.headers["location"], "/pages/login/#login?social_error=failed")
        self.assertEqual(self.backend.minted, [])

    def test_member_session_reports_provider_without_email_or_username(self):
        uid = social.social_uid("kakao", "4242")
        self.backend.tokens["kakao-user"] = {"uid": uid, "provider": "kakao",
                                             "firebase": {"sign_in_provider": "custom"}}
        r = self.client.post("/api/session", json={}, headers={"origin": ORIGIN, "authorization": "Bearer kakao-user"})
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual((body["sign_in_provider"], body["username"], body["email"], body["uid"]),
                         ("kakao", None, None, uid))
        self.backend.tokens["other-custom"] = {"uid": "x1", "provider": "evil",
                                               "firebase": {"sign_in_provider": "custom"}}
        r = self.client.post("/api/session", json={}, headers={"origin": ORIGIN, "authorization": "Bearer other-custom"})
        self.assertEqual(r.json()["sign_in_provider"], "custom")

    def test_nothing_sensitive_is_logged_or_printed(self):
        out = io.StringIO()
        handler = logging.StreamHandler(out)
        logging.getLogger().addHandler(handler)
        try:
            with contextlib.redirect_stderr(out), contextlib.redirect_stdout(out):
                _, state = self.start("kakao")
                self.client.get(f"/api/auth/kakao/callback?code={CODE}&state={state}")
                self.exchange()
                self.provider.fail = True
                _, state = self.start("naver")
                self.client.get(f"/api/auth/naver/callback?code={CODE}&state={state}")
        finally:
            logging.getLogger().removeHandler(handler)
        for value in (CODE, ACCESS, SECRET, "payload-1", "4242", "provider said no"):
            self.assertNotIn(value, out.getvalue())
        self.assertNotIn(SECRET, repr(CONFIG))

    def test_failure_reason_codes_are_logged_without_values(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            self.client.cookies.clear()
            self.client.get(f"/api/auth/kakao/callback?code={CODE}&state=abc")            # no cookie
            _, state = self.start("kakao")
            self.client.get(f"/api/auth/kakao/callback?code={CODE}&state=forged")          # mismatch
            _, state = self.start("kakao")
            self.provider.fail = True
            self.client.get(f"/api/auth/kakao/callback?code={CODE}&state={state}")         # token call failed
            self.provider.fail = False
            _, state = self.start("naver")
            self.client.get(f"/api/auth/naver/callback?error=access_denied&state={state}")
            _, state = self.start("kakao")
            with patch.object(self.backend, "custom_token", side_effect=PermissionError("iam says no")):
                self.client.get(f"/api/auth/kakao/callback?code={CODE}&state={state}")
        self.assertEqual(err.getvalue().splitlines(), [
            "social_login_failed provider=kakao reason=state:no_cookie",
            "social_login_failed provider=kakao reason=state:mismatch",
            "social_login_failed provider=kakao reason=token:error",          # free text is not logged
            "social_login_failed provider=naver reason=provider_error:access_denied",
            "social_login_failed provider=kakao reason=signing:PermissionError"])
        for value in (CODE, ACCESS, SECRET, "iam says no", "forged"):
            self.assertNotIn(value, err.getvalue())

    def test_provider_error_codes_are_sanitised(self):
        self.assertEqual(social._provider_code({"error": "invalid_client", "error_code": "KOE010",
                                                "error_description": "Bad client credentials"}),
                         "invalid_client/KOE010")
        self.assertEqual(social._provider_code({"error": "has space <script>"}), "")

    def test_redirect_uri_follows_the_site_domain(self):
        cfg = social.SocialConfig.from_env({
            "KAKAO_CLIENT_ID": "kakao-rest-key", "KAKAO_CLIENT_SECRET": SECRET,
            "HWT_PUBLIC_ORIGIN": "https://factai.co.kr",
            "HWT_SITE_ORIGINS": "https://factai.co.kr,https://factaiwrite.web.app"})
        app = self.make_app(cfg)
        client = TestClient(app, base_url="https://" + HOST, follow_redirects=False)
        try:
            def uri(headers):
                r = client.get("/api/auth/kakao/start", headers=headers)
                return parse_qs(urlsplit(r.headers["location"]).query)["redirect_uri"][0], r
            self.assertEqual(uri({"x-fh-requested-host": "factaiwrite.web.app"})[0],
                             "https://factaiwrite.web.app/api/auth/kakao/callback")
            self.assertEqual(uri({"x-forwarded-host": "factai.co.kr"})[0], "https://factai.co.kr/api/auth/kakao/callback")
            self.assertEqual(uri({"x-fh-requested-host": "evil.example"})[0], "https://factai.co.kr/api/auth/kakao/callback")
            self.assertEqual(uri({})[0], "https://factai.co.kr/api/auth/kakao/callback")
            # the token request repeats the redirect URI of the domain the member came back to
            _, r = uri({"x-fh-requested-host": "factaiwrite.web.app"})
            state = parse_qs(urlsplit(r.headers["location"]).query)["state"][0]
            client.get(f"/api/auth/kakao/callback?code={CODE}&state={state}",
                       headers={"x-fh-requested-host": "factaiwrite.web.app"})
            self.assertEqual(self.provider.posts[-1][1]["redirect_uri"], "https://factaiwrite.web.app/api/auth/kakao/callback")
        finally:
            app.state.engine_runner.executor.shutdown(wait=True)

    def test_uid_and_config_helpers(self):
        a, b = social.social_uid("kakao", "1"), social.social_uid("naver", "1")
        self.assertNotEqual(a, b)
        self.assertEqual(a, social.social_uid("kakao", "1"))
        self.assertTrue(re.fullmatch(UID_PATTERN, b))
        only_id = social.SocialConfig.from_env({"KAKAO_CLIENT_ID": "x"})
        self.assertEqual(only_id.providers, ())
        local = social.SocialConfig.from_env({"NAVER_CLIENT_ID": "i", "NAVER_CLIENT_SECRET": "s",
                                              "HWT_PUBLIC_ORIGIN": "http://127.0.0.1:8000/"})
        self.assertEqual(local.redirect_uri("naver"), "http://127.0.0.1:8000/api/auth/naver/callback")


if __name__ == "__main__":
    unittest.main()
