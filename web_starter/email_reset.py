"""Firebase password accounts: keep the public ID separate from the Auth email."""
from functools import lru_cache
import math
import os
import secrets
import time

from fastapi import HTTPException, Response
from pydantic import Field, SecretStr
import requests

from web_starter.accounts import RecoveryCheck, UsernameRequest, _social_email

WAIT = 180


class PasswordLogin(UsernameRequest):
    password: SecretStr = Field(min_length=1, max_length=4096)


@lru_cache(maxsize=1)
def web_key():
    # A client must never choose the project in which its password is checked.
    import firebase_admin
    key = os.getenv("HWT_FIREBASE_WEB_API_KEY")
    if key:
        return key
    project = firebase_admin.get_app().project_id
    if project != "factaiwrite":
        raise ValueError("Configure HWT_FIREBASE_WEB_API_KEY for this project")
    response = requests.get("https://factaiwrite.web.app/__/firebase/init.json",
                            timeout=4, allow_redirects=False)
    config = response.json()
    if response.status_code != 200 or config["projectId"] != project:
        raise ValueError("Firebase configuration mismatch")
    return config["apiKey"]


def firebase(action, payload):
    result = requests.post("https://identitytoolkit.googleapis.com/v1/accounts:" + action,
                           headers={"X-Goog-Api-Key": web_key(), "X-Firebase-Locale": "ko"},
                           json=payload, timeout=7, allow_redirects=False)
    if result.status_code == 200:
        return result.json()
    reason = result.json().get("error", {}).get("message", "")
    if result.status_code == 429 or reason.startswith("TOO_MANY_ATTEMPTS"):
        raise HTTPException(429, "시도가 많습니다. 잠시 후 다시 시도해 주세요.")
    if action == "signInWithPassword" and reason in (
            "INVALID_LOGIN_CREDENTIALS", "INVALID_PASSWORD", "EMAIL_NOT_FOUND", "USER_DISABLED"):
        return {}
    raise ValueError("Firebase Auth unavailable")


def identity(store, username):
    matches = store.username_matches(username)
    if len(matches) != 1:
        return None
    doc = matches[0]
    profile = doc.to_dict()
    if (profile.get("roleMirror") != "member" or profile.get("status") != "active"
            or profile.get("socialProvider")):
        return None
    user = store._auth.get_user(doc.id)
    if (user.disabled or (user.custom_claims or {}).get("role", "member") != "member"
            or not any(p.provider_id == "password" for p in user.provider_data)):
        return None
    address = _social_email(user.email)
    if not address or (address != profile.get("recoveryEmailLower") and not user.email_verified):
        return None
    return doc, address


def send_reset(store, req):
    from google.cloud import firestore
    found = identity(store, req.username)
    if not found or found[1] != req.email:
        return {"sent": False, "retry_after": 0}
    doc, address = found
    # Keep the cooldown in a server-only collection, shared across processes/tabs.
    ref = store._db.collection("resetMailLocks").document(doc.id)
    reservation = secrets.token_hex(16)

    @firestore.transactional
    def reserve(tx):
        profile = doc.reference.get(transaction=tx).to_dict() or {}
        if (profile.get("username") != req.username or profile.get("status") != "active"
                or profile.get("roleMirror") != "member" or profile.get("socialProvider")
                or profile.get("recoveryEmailLower") != address):
            return -1
        lock = ref.get(transaction=tx).to_dict() or {}
        now = time.time()
        left = math.ceil(lock.get("until", 0) - now)
        if left > 0:
            return left
        tx.set(ref, {"until": now + WAIT, "reservation": reservation})
        return 0

    @firestore.transactional
    def complete(tx, success):
        lock = ref.get(transaction=tx).to_dict() or {}
        if lock.get("reservation") == reservation:
            if success:
                tx.set(ref, {"until": time.time() + WAIT})
            else:
                tx.delete(ref)

    delay = reserve(store._db.transaction())
    if delay:
        return {"sent": False, "retry_after": max(0, delay)}
    try:
        # The recipient must still belong to this exact UID. Never rebind an account
        # based on a public forgot-password request.
        if store._auth.get_user_by_email(address).uid != doc.id:
            raise ValueError("Email changed")
        firebase("sendOobCode", {"requestType": "PASSWORD_RESET", "email": address})
    except Exception:
        complete(store._db.transaction(), False)
        raise
    complete(store._db.transaction(), True)
    return {"sent": True, "retry_after": WAIT}


def add_routes(router, ctx):
    @router.post("/api/auth/recovery/email-link", summary="가입 이메일로 Firebase 비밀번호 재설정 링크 발송")
    def request_link(req: RecoveryCheck, response: Response):
        response.headers["Cache-Control"] = "no-store"
        ctx.recovery_limits.check("reset", req.username)
        try:
            return send_reset(ctx.backend(), req)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "재설정 메일을 보내지 못했습니다. 잠시 후 다시 시도해 주세요.") from None

    @router.post("/api/auth/id-login", summary="비밀번호 확인 후 아이디에 연결된 Firebase 로그인 주소 확인")
    def login(req: PasswordLogin, response: Response):
        response.headers["Cache-Control"] = "no-store"
        ctx.recovery_limits.check("id_login", req.username)
        try:
            found = identity(ctx.backend(), req.username)
            if found:
                doc, address = found
                proof = firebase("signInWithPassword", {"email": address,
                    "password": req.password.get_secret_value(), "returnSecureToken": True})
                if (proof.get("localId") == doc.id and proof.get("idToken") and
                        proof.get("email", "").lower() == address and not proof.get("mfaPendingCredential")):
                    # Leave session creation, token persistence and reauthentication to the Web SDK.
                    return {"address": address}
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "로그인할 수 없습니다. 잠시 후 다시 시도해 주세요.") from None
        raise HTTPException(401, "아이디 또는 비밀번호가 올바르지 않습니다.")
