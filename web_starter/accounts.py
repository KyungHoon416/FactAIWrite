"""Firebase-backed accounts: ID-token sessions, profile and plan catalogue.

Mounted only when HWT_ACCOUNTS=firebase. The browser signs in with Firebase
Auth and sends `Authorization: Bearer <ID token>`; this module verifies it with
the Admin SDK. Roles come from custom claims only, never from request bodies
or Firestore fields. No document text is stored here.
"""
from __future__ import annotations

import threading
import time
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StrictStr, field_validator

DISPLAY_NAME_MAX = 40
# ID + password accounts use <id>@ID_DOMAIN as their Firebase email (see auth.js).
ID_DOMAIN = "id.factaiwrite.web.app"

ROLES = ("member", "admin")
PLAN_CACHE_SECONDS = 60


def split_identity(email):
    """Return (username, real_email); exactly one is set for an ID account."""
    email = (email or "").lower()
    local, _, domain = email.partition("@")
    if domain == ID_DOMAIN and local:
        return local, None
    return None, email or None


class AccountsUnavailable(RuntimeError):
    pass


class InvalidToken(Exception):
    pass


class FirebaseBackend:
    """Thin wrapper so tests can replace Firebase with an in-memory fake."""

    def __init__(self):
        import firebase_admin
        from firebase_admin import auth, firestore
        if not firebase_admin._apps:
            # Application Default Credentials: the Cloud Run service account.
            firebase_admin.initialize_app()
        self._auth = auth
        self._db = firestore.client()
        self._server_time = firestore.SERVER_TIMESTAMP

    def verify(self, token):
        try:
            return self._auth.verify_id_token(token, check_revoked=True)
        except (ValueError, self._auth.InvalidIdTokenError, self._auth.ExpiredIdTokenError,
                self._auth.RevokedIdTokenError, self._auth.UserDisabledError):
            raise InvalidToken from None
        except self._auth.CertificateFetchError:
            raise AccountsUnavailable from None

    def revoke(self, uid):
        self._auth.revoke_refresh_tokens(uid)

    def upsert_user(self, uid, email, display_name, role):
        from google.api_core.exceptions import AlreadyExists
        ref = self._db.collection("users").document(uid)
        now = self._server_time
        username, real_email = split_identity(email)
        try:
            ref.create({
                "displayName": display_name, "username": username, "emailLower": real_email,
                "status": "active", "roleMirror": role, "planCode": "free",
                "documentStorageConsent": None, "documentCount": 0,
                "createdAt": now, "updatedAt": now, "lastLoginAt": now, "deletedAt": None,
            })
            created = True
        except AlreadyExists:
            changes = {"lastLoginAt": now, "roleMirror": role, "username": username, "emailLower": real_email}
            if display_name and not (ref.get(["displayName"]).to_dict() or {}).get("displayName"):
                # Sign-up sends the name right after the first, nameless session.
                changes.update(displayName=display_name, updatedAt=now)
            ref.update(changes)
            created = False
        data = ref.get().to_dict() or {}
        return created, data

    def update_display_name(self, uid, display_name):
        ref = self._db.collection("users").document(uid)
        ref.update({"displayName": display_name, "updatedAt": self._server_time})
        self._auth.update_user(uid, display_name=display_name)
        return ref.get().to_dict() or {}

    def plans(self):
        return [{"code": doc.id, **(doc.to_dict() or {})} for doc in self._db.collection("plans").stream()]


class SessionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    display_name: Optional[StrictStr] = Field(default=None, max_length=DISPLAY_NAME_MAX)

    @field_validator("display_name")
    @classmethod
    def strip_name(cls, value):
        if value is None:
            return None
        value = value.strip()
        return value or None


class ProfileRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    display_name: StrictStr = Field(min_length=1, max_length=DISPLAY_NAME_MAX)

    @field_validator("display_name")
    @classmethod
    def not_blank(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("blank")
        return value


class EmptyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


def _profile(claims, data, created=False):
    role = claims.get("role") if claims.get("role") in ROLES else "member"
    username, real_email = split_identity(claims.get("email"))
    return {
        "authenticated": True,
        "uid": claims["uid"],
        "username": username,
        "email": real_email,
        "email_verified": bool(claims.get("email_verified")),
        "display_name": data.get("displayName") or claims.get("name") or "",
        "role": role,
        "plan_code": data.get("planCode") or "free",
        "status": data.get("status") or "active",
        "created": created,
        "sign_in_provider": (claims.get("firebase") or {}).get("sign_in_provider"),
    }


def build_router(backend_factory=FirebaseBackend):
    router = APIRouter()
    lock = threading.Lock()
    holder = {"backend": None, "plans": None, "plans_at": 0.0}

    def backend():
        with lock:
            if holder["backend"] is None:
                try:
                    holder["backend"] = backend_factory()
                except Exception:
                    raise HTTPException(503, "계정 서비스를 사용할 수 없습니다.") from None
            return holder["backend"]

    def claims(request: Request):
        header = request.headers.get("authorization", "")
        scheme, _, token = header.partition(" ")
        if scheme.lower() != "bearer" or not token or len(token) > 4096:
            raise HTTPException(401, "로그인이 필요합니다.")
        try:
            return backend().verify(token.strip())
        except InvalidToken:
            raise HTTPException(401, "로그인이 만료되었습니다. 다시 로그인해 주세요.") from None
        except AccountsUnavailable:
            raise HTTPException(503, "계정 서비스를 사용할 수 없습니다.") from None

    def active(profile):
        if profile["status"] != "active":
            raise HTTPException(403, "이용이 제한된 계정입니다.")
        return profile

    @router.post("/api/session", summary="로그인 세션 확인과 계정 문서 준비")
    def session(req: SessionRequest, token=Depends(claims)):
        name = req.display_name or token.get("name") or ""
        role = token.get("role") if token.get("role") in ROLES else "member"
        try:
            created, data = backend().upsert_user(token["uid"], token.get("email"), name[:DISPLAY_NAME_MAX], role)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "계정 서비스를 사용할 수 없습니다.") from None
        return active(_profile(token, data, created))

    @router.post("/api/account/profile", summary="표시 이름 변경")
    def profile(req: ProfileRequest, token=Depends(claims)):
        try:
            data = backend().update_display_name(token["uid"], req.display_name)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "계정 서비스를 사용할 수 없습니다.") from None
        return active(_profile(token, data))

    @router.post("/api/auth/logout", summary="모든 기기의 로그인 세션 만료")
    def logout(req: EmptyRequest, token=Depends(claims)):
        try:
            backend().revoke(token["uid"])
        except Exception:
            raise HTTPException(503, "계정 서비스를 사용할 수 없습니다.") from None
        return {"signed_out": True}

    @router.get("/api/plans", summary="요금제 목록")
    def plans():
        now = time.monotonic()
        with lock:
            cached = holder["plans"] if now - holder["plans_at"] < PLAN_CACHE_SECONDS else None
        if cached is None:
            try:
                raw = backend().plans()
            except HTTPException:
                raise
            except Exception:
                raise HTTPException(503, "요금제 정보를 불러오지 못했습니다.") from None
            cached = sorted((p for p in raw if p.get("active")), key=lambda p: p.get("sortOrder", 0))
            cached = [{k: p.get(k) for k in ("code", "name", "description", "currency", "prices",
                                             "limits", "features", "example", "sortOrder")} for p in cached]
            with lock:
                holder["plans"], holder["plans_at"] = cached, now
        return {"plans": cached}

    return router
