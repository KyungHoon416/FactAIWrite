"""Kakao and Naver sign-in through the server, finished with a Firebase custom token.

Firebase Auth has no built-in Kakao or Naver provider, so the server runs the
OAuth 2.0 authorization-code flow and then signs a Firebase custom token for a
pseudonymous uid derived from the provider's member number. The browser signs
in with that token and continues with POST /api/session like any other member.
Google and Apple use Firebase's own providers in the browser and do not pass
through here.

Flow (every step stays on the user site's origin, behind Firebase Hosting):
  1. GET  /api/auth/{provider}/start     -> 302 to the provider; state in a cookie
  2. GET  /api/auth/{provider}/callback  -> state checked, code exchanged once on
     the server, member number read, custom token put in a short-lived cookie,
     302 back to /pages/login/#login?social=<provider>
  3. POST /api/auth/social/exchange      -> same-origin JSON call returns the
     custom token once and clears the cookie

Firebase Hosting forwards only the cookie named ``__session`` to Cloud Run, so
both steps use that one HttpOnly cookie, scoped to /api/auth. Both providers
may also supply a consented email address for the member profile. Codes,
tokens and member numbers are never logged, stored or put in a URL we build.

Configuration (all four absent = the routes answer 404):
  KAKAO_CLIENT_ID (REST API key), KAKAO_CLIENT_SECRET (Secret Manager)
  NAVER_CLIENT_ID, NAVER_CLIENT_SECRET (Secret Manager)
  HWT_PUBLIC_ORIGIN  origin registered as the redirect URI host
                     (default https://factaiwrite.web.app)
"""
from __future__ import annotations

from dataclasses import dataclass
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import sys
from typing import Callable, Optional
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request as UrlRequest, urlopen

from fastapi import HTTPException, Path, Request
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict

COOKIE = "__session"          # the only cookie Firebase Hosting passes to Cloud Run
COOKIE_PATH = "/api/auth"
STATE_SECONDS = 600
TOKEN_SECONDS = 120
LOGIN_PAGE = "/pages/login/#login"
DEFAULT_ORIGIN = "https://factaiwrite.web.app"
HTTP_TIMEOUT = 8.0
PROVIDER_PATTERN = r"^(kakao|naver)$"


@dataclass(frozen=True)
class Provider:
    name: str
    authorize_url: str
    token_url: str
    profile_url: str
    member_id: Callable[[dict], Optional[str]]


PROVIDERS = {
    "kakao": Provider(
        "kakao", "https://kauth.kakao.com/oauth/authorize", "https://kauth.kakao.com/oauth/token",
        "https://kapi.kakao.com/v2/user/me",
        lambda profile: str(profile["id"]) if isinstance(profile.get("id"), int) else None),
    "naver": Provider(
        "naver", "https://nid.naver.com/oauth2.0/authorize", "https://nid.naver.com/oauth2.0/token",
        "https://openapi.naver.com/v1/nid/me",
        lambda profile: (profile.get("response") or {}).get("id")
        if profile.get("resultcode") == "00" and isinstance((profile.get("response") or {}).get("id"), str)
        else None),
}


@dataclass(frozen=True)
class SocialConfig:
    origin: str
    clients: tuple  # ((provider, client_id, client_secret), ...)
    sites: tuple = ()   # every user-site origin; the redirect URI follows the one in use

    @classmethod
    def from_env(cls, environ=None):
        environ = os.environ if environ is None else environ
        clients = []
        for name in PROVIDERS:
            client_id = environ.get(f"{name.upper()}_CLIENT_ID", "").strip()
            secret = environ.get(f"{name.upper()}_CLIENT_SECRET", "").strip()
            if client_id and secret:
                clients.append((name, client_id, secret))
        from web_starter.config import site_origins
        origin, sites = site_origins(environ, DEFAULT_ORIGIN)
        return cls(origin=origin, clients=tuple(clients), sites=sites)

    def __repr__(self):  # never print secrets
        return f"SocialConfig(origin={self.origin!r}, providers={self.providers})"

    @property
    def providers(self):
        return tuple(name for name, _, _ in self.clients)

    def client(self, name):
        for provider, client_id, secret in self.clients:
            if provider == name:
                return client_id, secret
        return None

    def redirect_uri(self, name, origin=None):
        return f"{origin or self.origin}/api/auth/{name}/callback"

    def site(self, request):
        from web_starter.config import request_site
        return request_site(request.headers, self.origin, self.sites or (self.origin,))


class SocialError(Exception):
    """A provider failure. args[0], when present, is a fixed reason code (never provider text)."""


_CODE = re.compile(r"^[A-Za-z0-9_.-]{1,40}$")


def _provider_code(body):
    """The provider's own error identifiers (e.g. invalid_client/KOE010), or ''. Nothing else."""
    if not isinstance(body, dict):
        return ""
    parts = [str(body.get(k)) for k in ("error", "error_code") if body.get(k) is not None]
    return "/".join(p for p in parts if _CODE.match(p))


_REASON = re.compile(r"^[A-Za-z0-9_.:/+-]{1,120}$")


def _reason(error, prefix):
    """prefix + the inner reason code, only if it looks like a code; never free text."""
    inner = error.args[0] if isinstance(error, SocialError) and error.args else ""
    return prefix + (inner if isinstance(inner, str) and _REASON.match(inner) else "error")


def log_failure(provider, reason):
    """One line on stderr (Cloud Run logs) with a reason code only: no code, token, state or member number."""
    reason = reason if _REASON.match(reason) else "unknown"
    print(f"social_login_failed provider={provider} reason={reason}", file=sys.stderr, flush=True)


def social_uid(provider, member_id):
    """Pseudonymous Firebase uid; matches accounts.UID_PATTERN (letters and digits only)."""
    digest = hashlib.sha256(f"{provider}:{member_id}".encode()).hexdigest()[:32]
    return provider + digest


def _read_json(request):
    from urllib.error import HTTPError
    try:
        with urlopen(request, timeout=HTTP_TIMEOUT) as response:
            if response.status != 200:
                raise SocialError(f"http_{response.status}")
            return json.loads(response.read(64 * 1024))
    except HTTPError as error:
        try:
            code = _provider_code(json.loads(error.read(4096)))
        except (ValueError, OSError):
            code = ""
        raise SocialError(f"http_{error.code}" + (f":{code}" if code else "")) from None
    except (URLError, TimeoutError, ValueError, OSError) as error:
        raise SocialError("network:" + type(error).__name__) from None


def post_form(url, data):
    body = urlencode(data).encode()
    return _read_json(UrlRequest(url, data=body, method="POST", headers={
        "Content-Type": "application/x-www-form-urlencoded;charset=utf-8", "Accept": "application/json"}))


def get_json(url, access_token):
    return _read_json(UrlRequest(url, method="GET", headers={
        "Authorization": "Bearer " + access_token, "Accept": "application/json"}))


def exchange_code(provider, config, code, state, origin=None, *, withdrawal=False):
    """For withdrawal return the verified member and token only to the server."""
    client_id, secret = config.client(provider.name)
    data = {"grant_type": "authorization_code", "client_id": client_id, "client_secret": secret, "code": code}
    if provider.name == "kakao":
        data["redirect_uri"] = config.redirect_uri(provider.name, origin)
    else:
        data["state"] = state
    try:
        token = post_form(provider.token_url, data)
    except SocialError as error:
        raise SocialError(_reason(error, "token:")) from None
    access = token.get("access_token") if isinstance(token, dict) else None
    if not isinstance(access, str) or not access or len(access) > 4096:
        code = _provider_code(token)
        raise SocialError("token:no_access_token" + (f":{code}" if code else ""))
    try:
        profile = get_json(provider.profile_url, access)
    except SocialError as error:
        raise SocialError(_reason(error, "profile:")) from None
    member_id = provider.member_id(profile)
    if not member_id or len(member_id) > 256:
        raise SocialError("profile:no_member_id")
    if withdrawal:
        return member_id, access
    email = None
    needs_consent = False
    if provider.name == "naver":
        email = profile["response"].get("email")
        needs_consent = not email
    elif provider.name == "kakao":
        account = profile.get("kakao_account")
        needs_consent = isinstance(account, dict) and account.get("email_needs_agreement") is True
        if (isinstance(account, dict) and not account.get("email_needs_agreement")
                and account.get("is_email_valid") is not False):
            email = account.get("email")
    return member_id, email, needs_consent


def withdrawal_cipher(config, provider, uid, nonce):
    # Bind the encrypted, short-lived cookie to the same one-use Firestore proof.
    from cryptography.fernet import Fernet
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    client_id, secret = config.client(provider)
    context = json.dumps(["withdrawal-v1", provider, client_id, uid, nonce]).encode()
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=context).derive(secret.encode())
    return Fernet(base64.urlsafe_b64encode(key))


def revoke_grant(config, provider, uid, nonce, credential, claims, firebase_key, id_token):
    """Run only after the member has confirmed deletion and subscription checks passed."""
    if not credential:
        return False
    if provider in PROVIDERS:
        access = withdrawal_cipher(config, provider, uid, nonce).decrypt(credential.encode(), ttl=300).decode()
        if provider == "kakao":
            result = _read_json(UrlRequest("https://kapi.kakao.com/v1/user/unlink", data=b"",
                                         headers={"Authorization": "Bearer " + access,
                                                  "Content-Type": "application/x-www-form-urlencoded"}))
            return social_uid(provider, str(result.get("id"))) == uid
        client_id, secret = config.client(provider)
        req = UrlRequest("https://nid.naver.com/oauth2.0/revoke", data=urlencode({
            "client_id": client_id, "client_secret": secret, "token": access,
            "token_type_hint": "access_token"}).encode())
    elif provider == "google.com":
        identities = claims.get("firebase", {}).get("identities", {}).get(provider, [])
        profile = get_json("https://openidconnect.googleapis.com/v1/userinfo", credential)
        if not profile.get("sub") or profile["sub"] not in identities:
            return False
        req = UrlRequest("https://oauth2.googleapis.com/revoke", data=urlencode({"token": credential}).encode())
    elif provider == "apple.com" and firebase_key:
        req = UrlRequest("https://identitytoolkit.googleapis.com/v2/accounts:revokeToken",
                         headers={"Content-Type": "application/json", "X-Goog-Api-Key": firebase_key},
                         data=json.dumps({"tokenType": "ACCESS_TOKEN", "providerId": provider,
                                          "token": credential, "idToken": id_token}).encode())
    else:
        return False
    with urlopen(req, timeout=HTTP_TIMEOUT) as response:
        return response.status == 200 and response.geturl() == req.full_url


class EmptyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


def add_routes(router, ctx, config: SocialConfig):
    """The backend checks membership and signs the final login token."""
    router.hwt_social = config.providers
    ctx.social_config = config

    def configured(provider):
        if provider not in config.providers:
            raise HTTPException(404, "지원하지 않는 로그인 방식입니다.")
        return PROVIDERS[provider]

    def cookie(response, value, max_age, secure):
        response.set_cookie(COOKIE, value, max_age=max_age, path=COOKIE_PATH, httponly=True,
                            secure=secure, samesite="lax")

    def clear(response, secure):
        response.delete_cookie(COOKIE, path=COOKIE_PATH, httponly=True, secure=secure, samesite="lax")

    def back(result):
        # Relative and fixed: always the user site's own login page, never a supplied URL.
        return RedirectResponse(f"{LOGIN_PAGE}?{result}", status_code=302)

    def secure(request):
        return config.site(request).startswith("https://")

    def authorize(request, provider, consent_uid=None):
        spec = configured(provider)
        client_id, _ = config.client(provider)
        state = secrets.token_urlsafe(32)
        if not consent_uid and "withdraw" in request.query_params:
            nonce = request.query_params["withdraw"]
            if not re.fullmatch("[a-f0-9]{32}", nonce):
                raise HTTPException(400, "잘못된 인증 요청입니다.")
            state = f"withdraw.{nonce}.{state}"
        query = {"response_type": "code", "client_id": client_id,
                 "redirect_uri": config.redirect_uri(provider, config.site(request)), "state": state}
        # Initial login uses the provider's configured consent screen. A second
        # authorization must keep that account and must never repeat itself.
        if consent_uid:
            if provider == "naver":
                query["auth_type"] = "reprompt"
            else:
                query["scope"] = "account_email"
        elif provider == "naver":
            query["auth_type"] = "reauthenticate"
        elif provider == "kakao":
            query["prompt"] = "login"
        response = RedirectResponse(spec.authorize_url + "?" + urlencode(query), status_code=302)
        binding = f"consent.{provider}.{state}.{consent_uid}" if consent_uid else f"st.{provider}.{state}"
        cookie(response, binding, STATE_SECONDS, secure(request))
        return response

    @router.get("/api/auth/{provider}/start", summary="카카오·네이버 로그인 시작 (공급자 화면으로 이동)",
                status_code=302, response_class=RedirectResponse)
    def start(request: Request, provider: str = Path(pattern=PROVIDER_PATTERN)):
        return authorize(request, provider)

    @router.get("/api/auth/{provider}/callback", summary="카카오·네이버 로그인 완료 (로그인 화면으로 복귀)",
                status_code=302, response_class=RedirectResponse)
    def callback(request: Request, provider: str = Path(pattern=PROVIDER_PATTERN)):
        spec = configured(provider)
        params = request.query_params
        stored = request.cookies.get(COOKIE, "")
        kind, _, rest = stored.partition(".")
        saved_provider, _, saved_state = rest.partition(".")
        consent_uid = ""
        if kind == "consent":
            saved_state, _, consent_uid = saved_state.partition(".")
        state = params.get("state", "")
        if not stored:
            state_problem = "state:no_cookie"
        elif kind != "st" and not (kind == "consent" and consent_uid):
            state_problem = "state:cookie_not_state"
        elif saved_provider != provider:
            state_problem = "state:other_provider"
        elif not state or len(state) > 128:
            state_problem = "state:missing_param"
        elif not saved_state or not hmac.compare_digest(saved_state, state):
            state_problem = "state:mismatch"
        else:
            state_problem = ""
        valid_state = not state_problem
        if state.startswith("withdraw.") or saved_state.startswith("withdraw."):
            # Never issue a login token or switch the main session during withdrawal.
            nonce = saved_state.split(".")[1] if saved_state.startswith("withdraw.") else ""
            result = "failed"
            code = params.get("code", "")
            if valid_state and params.get("error"):
                result = "cancelled"
            elif valid_state and code and len(code) <= 1024:
                try:
                    member_id, access = exchange_code(spec, config, code, state, config.site(request), withdrawal=True)
                    uid = social_uid(provider, member_id)
                    sealed = withdrawal_cipher(config, provider, uid, nonce).encrypt(access.encode()).decode()
                    if len(sealed) > 3800:
                        raise SocialError("withdrawal:credential_size")
                    result = "ok" if ctx.backend().members.withdrawal_proof(uid, provider, nonce) else "mismatch"
                except Exception:
                    log_failure(provider, "withdrawal:verification_failed")
            response = back(urlencode({"withdraw": nonce, "result": result}))
            clear(response, secure(request))
            if result == "ok":
                response.set_cookie(COOKIE, sealed, max_age=300, path="/api/account", httponly=True,
                                    secure=secure(request), samesite="strict")
            return response
        if params.get("error"):
            provider_error = params.get("error", "")
            log_failure(provider, "provider_error:" + (provider_error if _CODE.match(provider_error) else "other")
                        + ("" if valid_state else "+" + state_problem))
            result = "social_error=cancelled" if valid_state else "social_error=failed"
            response = back(result)
            clear(response, secure(request))
            return response
        code = params.get("code", "")
        if not valid_state or not code or len(code) > 1024:
            log_failure(provider, state_problem or "code:missing")
            response = back("social_error=failed")
            clear(response, secure(request))
            return response
        try:
            member_id, email, needs_consent = exchange_code(spec, config, code, state, config.site(request))
            uid = social_uid(provider, member_id)
            if consent_uid:
                if consent_uid != uid:
                    raise SocialError("consent:account_changed")
            elif needs_consent and not ctx.backend().has_member(uid):
                return authorize(request, provider, uid)
        except Exception as error:  # provider failure; only the reason code is logged
            log_failure(provider, _reason(error, "") if isinstance(error, SocialError)
                        else "exchange:" + type(error).__name__)
            response = back("social_error=failed")
            clear(response, secure(request))
            return response
        try:
            token = ctx.backend().custom_token(uid, provider, email)
        except HTTPException:
            raise
        except Exception as error:  # signing failure (IAM, credentials); class name only
            log_failure(provider, "signing:" + type(error).__name__)
            response = back("social_error=failed")
            clear(response, secure(request))
            return response
        response = back(f"social={provider}")
        cookie(response, f"ct.{provider}.{token}", TOKEN_SECONDS, secure(request))
        return response

    @router.post("/api/auth/social/exchange", summary="카카오·네이버 로그인 토큰 1회 수령")
    def exchange(req: EmptyRequest, request: Request):
        stored = request.cookies.get(COOKIE, "")
        kind, _, rest = stored.partition(".")
        provider, _, token = rest.partition(".")
        response_body = {"provider": provider, "custom_token": token}
        if kind != "ct" or provider not in config.providers or not token:
            response = JSONResponse({"detail": "로그인을 다시 시작해 주세요."}, status_code=401)
        else:
            response = JSONResponse(response_body)
        clear(response, secure(request))
        return response
