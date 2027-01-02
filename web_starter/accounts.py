"""Firebase-backed accounts: ID-token sessions, profile and plan catalogue.

Mounted only when HWT_ACCOUNTS=firebase. The browser signs in with Firebase
Auth and sends `Authorization: Bearer <ID token>`; this module verifies it with
the Admin SDK. Roles come from custom claims only, never from request bodies
or Firestore fields. No document text is stored here.
"""
from __future__ import annotations

from collections import deque
import hashlib
import re
import secrets
import threading
import time
import unicodedata
from typing import Annotated, Literal, Optional

from fastapi import Response, APIRouter, Depends, HTTPException, Path, Query, Request
from web_starter.plan_dates import active_grant
from web_starter.rejoin import check_rejoin, identifiers, social_keys
from pydantic import SecretStr, AfterValidator, BaseModel, ConfigDict, Field, StrictStr, field_validator, model_validator

DISPLAY_NAME_MAX = 40
HANGUL_JAMO = re.compile(r"[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\ud7b0-\ud7ff\uffa0-\uffdc]")
# Legacy ID accounts use <id>@ID_DOMAIN. New accounts use the registered email.
ID_DOMAIN = "id.factaiwrite.web.app"

ROLES = ("member", "admin")
TEMP_PASSWORD_ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
UID_PATTERN = r"^[A-Za-z0-9]{1,128}$"
SEARCH_PATTERN = re.compile(r"^[a-z0-9_]{0,20}$")
Username = Annotated[StrictStr, Field(pattern=r"^[a-z][a-z0-9_]{3,19}$")]


def _contact_email(value: str) -> str:
    # Knowing an address is never proof of ownership.
    local, _, domain = value.lower().partition("@")
    if (not re.fullmatch(r"[a-z0-9!#$%&'*+/=?^_\x60{|}~.-]{1,64}", local)
            or local.startswith(".") or local.endswith(".") or ".." in local
            or domain == ID_DOMAIN
            or not re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", domain)):
        raise ValueError("이메일 형식을 확인해 주세요.")
    return value.lower()


ContactEmail = Annotated[StrictStr, Field(max_length=254), AfterValidator(_contact_email)]


def _name(value: str) -> str:
    return unicodedata.normalize("NFC", value.strip())


def _validate_display_name(value: str) -> None:
    # Match signupNameError in auth.js without changing legacy account lookup.
    letters = 0
    after_letter = False
    for ch in _name(value):
        if ch.isalpha():
            letters += 1
            after_letter = True
        elif ch == " ":
            after_letter = False
        elif not after_letter or unicodedata.category(ch) not in ("Mn", "Mc"):
            raise HTTPException(422, "이름을 올바르게 입력해 주세요.")
    if HANGUL_JAMO.search(value) or letters < 2:
        raise HTTPException(422, "이름을 올바르게 입력해 주세요.")


class RecoveryLimits:
    """Separate small windows per instance, in addition to the gateway-wide limit."""
    windows = {"id": (40, 10), "email": (30, 8), "lookup": (15, 5), "ticket": (10, 3), "reset": (15, 4),
               "id_login": (60, 8)}

    def __init__(self):
        self.recent = {kind: deque() for kind in self.windows}
        self.key = secrets.token_bytes(32)
        self.lock = threading.Lock()

    def check(self, kind, value):
        total, per_value = self.windows[kind]
        key = hashlib.blake2s(value.encode(), key=self.key).digest()
        with self.lock:
            now = time.monotonic()
            attempts = self.recent[kind]
            while attempts and attempts[0][0] <= now - 60:
                attempts.popleft()
            if len(attempts) >= total or sum(k == key for _, k in attempts) >= per_value:
                raise HTTPException(429, "잠시 후 다시 시도해 주세요.", headers={"Retry-After": "60"})
            attempts.append((now, key))


def temporary_password(length=12):
    """Readable one-time password with at least one lowercase, uppercase and digit."""
    while True:
        value = "".join(secrets.choice(TEMP_PASSWORD_ALPHABET) for _ in range(length))
        if (any(c.islower() for c in value) and any(c.isupper() for c in value)
                and any(c.isdigit() for c in value)):
            return value


class NotFound(Exception):
    pass
PLAN_CACHE_SECONDS = 60


def split_identity(email):
    """Return (username, real_email); exactly one is set for an ID account."""
    email = (email or "").lower()
    local, _, domain = email.partition("@")
    if domain == ID_DOMAIN and local:
        return local, None
    return None, email or None


CUSTOM_EMAIL_CLAIMS = {"naver": "naver_email", "kakao": "kakao_email"}
SOCIAL_EMAIL_PROVIDERS = ("google.com", "apple.com", *CUSTOM_EMAIL_CLAIMS)


EMAIL_CHOICE_PROVIDERS = ("google.com", *CUSTOM_EMAIL_CLAIMS)


def _email_allowed(data, provider):
    choice = data.get("socialEmailChoice")
    if provider in EMAIL_CHOICE_PROVIDERS and choice is not None:
        return choice.get("provider") == provider and choice.get("agreed") is True
    return (data.get("signupAcknowledgement") or {}).get("privacy_agreed") is True


def _social_email(value):
    if not isinstance(value, str) or len(value) > 254:
        return None
    try:
        return _contact_email(value)
    except ValueError:
        return None


class AccountsUnavailable(RuntimeError):
    pass


class InvalidToken(Exception):
    pass


class FirebaseBackend:
    """Thin wrapper so tests can replace Firebase with an in-memory fake."""

    def __init__(self, auth=None, db=None):
        from firebase_admin import firestore
        if auth is None or db is None:
            import firebase_admin
            from firebase_admin import auth as firebase_auth
            if not firebase_admin._apps:
                # Application Default Credentials: the Cloud Run service account.
                firebase_admin.initialize_app()
            auth = auth or firebase_auth
            db = db or firestore.client()
        from web_starter.members import MemberStore
        self._auth = auth
        self._db = db
        self._server_time = firestore.SERVER_TIMESTAMP
        self.members = MemberStore(db)

    def delete_auth_user(self, uid):
        self._auth.delete_user(uid)

    def provider_subject(self, uid, provider):
        # Missing provider claims must not turn a stable SNS hold into a Firebase UID hold.
        account = self._auth.get_user(uid)
        return next(item.uid for item in account.provider_data if item.provider_id == provider and item.uid)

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

    def has_member(self, uid):
        # A Firebase identity can exist before the FactAI signup form is submitted.
        return self._db.collection("users").document(uid).get(field_paths=["status"]).exists

    def custom_token(self, uid, provider, email=None):
        """Firebase custom token for a Kakao/Naver member (see web_starter/social.py).

        On Cloud Run this signs through the IAM Credentials API, so the service
        account needs roles/iam.serviceAccountTokenCreator on itself.
        """
        claims = {"provider": provider}
        # A signed profile field only. Never bind it to a Firebase email login.
        if provider in CUSTOM_EMAIL_CLAIMS and (address := _social_email(email)):
            claims[CUSTOM_EMAIL_CLAIMS[provider]] = address
        token = self._auth.create_custom_token(uid, claims)
        return token.decode() if isinstance(token, bytes) else token

    def upsert_user(self, uid, email, display_name, role, consent=None, social_provider=None, contact_email=None,
                    email_choice=None, social_ids=(), signup_id=None, verified_email=False):
        from google.cloud import firestore
        ref = self._db.collection("users").document(uid)
        now = self._server_time
        social = social_provider in SOCIAL_EMAIL_PROVIDERS
        alias, real_email = (None, None) if social else split_identity(email)

        @firestore.transactional
        def save(tx):
            snap = ref.get(transaction=tx)
            existing = snap.to_dict() or {}
            username = existing.get("username") or alias or signup_id
            if signup_id and snap.exists and existing.get("username") != signup_id:
                raise HTTPException(409, "이미 등록된 계정입니다.")
            if existing.get("username") and social:
                raise HTTPException(403, "아이디와 비밀번호로 로그인해 주세요.")
            if signup_id and signup_id != username:
                raise HTTPException(409, "가입 아이디가 일치하지 않습니다.")
            values = {"lastLoginAt": now, "roleMirror": role, "username": username, "emailLower": real_email}
            if username:
                values["emailLower"] = None
            if snap.exists and existing.get("status") != "active":
                raise HTTPException(403, "이용이 제한된 계정입니다.")
            needs_receipt = not snap.exists or (social and not existing.get("signupAcknowledgement"))
            if needs_receipt and role != "admin":
                address = _social_email(email) if social else real_email
                check_rejoin(self._db, identifiers(username, (address, contact_email), social_ids), tx)
                if consent is None:
                    raise HTTPException(428, "가입 안내 확인이 필요합니다.",
                                        headers={"X-Social-Email": social_provider}
                                        if social_provider in EMAIL_CHOICE_PROVIDERS and _social_email(email) else None)
                if social_provider == "password" and real_email and not signup_id:
                    raise HTTPException(422, "가입 아이디와 이메일을 입력해 주세요.")
                values["signupAcknowledgement"] = {**consent.model_dump(), "recordedAt": now}
                values["marketingChoices"] = {**consent.active_choices().model_dump(), "updatedAt": now}
            if social:
                values["socialProvider"] = social_provider
                if email_choice is not None:
                    values["socialEmailChoice"] = {"provider": social_provider, "agreed": email_choice,
                                                   "version": "1.0", "recordedAt": now}
                if _email_allowed({**existing, **values}, social_provider):
                    values["emailLower"] = _social_email(email)
            if snap.exists:
                if (username and real_email and social_provider == "password"
                        and existing.get("recoveryEmailLower") != real_email):
                    if not verified_email or not _social_email(real_email):
                        raise HTTPException(403, "이메일 인증을 완료해 주세요.")
                    check_rejoin(self._db, identifiers(emails=(real_email,)), tx)
                    self._require_free_email(tx, real_email)
                    values["recoveryEmailLower"] = real_email
                    tx.delete(self._db.collection("passwordRecovery").document(uid))
                if display_name and not existing.get("displayName"):
                    values.update(displayName=display_name, updatedAt=now)
                tx.update(ref, values)
            else:
                gate = None
                if username:
                    bucket = hashlib.sha256(username.encode()).hexdigest()[:2]
                    gate = self._db.collection("signupIdLocks").document(bucket)
                    gate.get(transaction=tx)
                    if self.username_matches(username, tx):
                        raise HTTPException(409, "이미 사용 중인 아이디입니다.",
                                            headers={"X-Signup-Conflict": "username"})
                if username and not social and contact_email and role == "member":
                    self._require_free_email(tx, contact_email)
                    values["recoveryEmailLower"] = contact_email
                if gate is not None:
                    tx.set(gate, {"updatedAt": now})
                values.update(displayName=display_name, status="active", planCode="free",
                              documentStorageConsent=None, documentCount=0, createdAt=now,
                              updatedAt=now, deletedAt=None)
                tx.create(ref, values)
            return not snap.exists

        created = save(self._db.transaction())
        return created, ref.get().to_dict()

    def username_matches(self, username, tx=None):
        from google.cloud.firestore_v1.base_query import FieldFilter
        return self._db.collection("users").where(
            filter=FieldFilter("username", "==", username)).limit(2).get(transaction=tx)

    def id_available(self, username):
        check_rejoin(self._db, identifiers(username))
        if self.username_matches(username):
            return False
        # Auth also knows about signups that have not completed their first session.
        try:
            self._auth.get_user_by_email(f"{username}@{ID_DOMAIN}")
        except self._auth.UserNotFoundError:
            return True
        return False

    def email_available(self, email, transaction=None):
        from google.cloud.firestore_v1.base_query import FieldFilter
        if transaction is None:
            check_rejoin(self._db, identifiers(emails=(email,)))
        users = self._db.collection("users")
        # Include existing recovery addresses and consented social emails.
        # Only check existence; no profile fields leave the database.
        for field in ("recoveryEmailLower", "emailLower"):
            query = users.where(filter=FieldFilter(field, "==", email)).select([]).limit(1)
            if query.get(transaction=transaction):
                return False
        return True

    def _require_free_email(self, tx, email):
        # Two signups for an unused address initially match no user document.
        # Serialize the check and write on a shared bucket, without storing addresses.
        bucket = hashlib.sha256(email.encode()).hexdigest()[:2]
        gate = self._db.collection("signupEmailLocks").document(bucket)
        gate.get(transaction=tx)
        if not self.email_available(email, tx):
            raise HTTPException(409, "이미 사용 중인 이메일입니다.",
                                headers={"X-Signup-Conflict": "contact-email"})
        tx.set(gate, {"updatedAt": self._server_time})

    def find_username(self, display_name, email):
        from google.cloud.firestore_v1.base_query import FieldFilter
        users = self._db.collection("users")
        # Bound the reads for shared addresses. Never return a list or select an
        # arbitrary account if the supplied details are ambiguous.
        results = users.where(filter=FieldFilter("recoveryEmailLower", "==", email)).select(
            ["username", "displayName", "status", "roleMirror"]).limit(11)
        matches = []
        for index, doc in enumerate(results.stream()):
            if index == 10:
                return None
            data = doc.to_dict()
            username = data.get("username") or ""
            if (data.get("status") == "active" and data.get("roleMirror") == "member"
                    and _name(data.get("displayName") or "") == _name(display_name)
                    and re.fullmatch(r"[a-z][a-z0-9_]{3,19}", username)):
                matches.append(username)
        if len(matches) != 1:
            return None
        username = matches[0]
        return username[:min(3, len(username) - 2)] + "****"

    def password_member(self, username):
        try:
            account = self._auth.get_user_by_email(f"{username}@{ID_DOMAIN}")
        except self._auth.UserNotFoundError:
            return None
        if (account.disabled or (account.custom_claims or {}).get("role", "member") != "member"
                or not any(p.provider_id == "password" for p in account.provider_data)):
            return None
        return account

    def recovery_target(self, username, email):
        account = self.password_member(username)
        if not account:
            return None
        data = self._db.collection("users").document(account.uid).get().to_dict() or {}
        if (data.get("status") == "active" and data.get("roleMirror") == "member"
                and data.get("username") == username and data.get("recoveryEmailLower") == email):
            return account
        return None

    def issue_recovery(self, uid, username):
        data = self._db.collection("users").document(uid).get().to_dict() or {}
        email = data.get("recoveryEmailLower")
        account = email and self.recovery_target(username, email)
        if not account or account.uid != uid or data.get("mustChangePassword"):
            raise HTTPException(403, "계정에 복구 이메일을 등록한 후 다시 시도해 주세요.")
        code = secrets.token_hex(16)
        self._db.collection("passwordRecovery").document(uid).set({
            "digest": hashlib.sha256(code.encode()).hexdigest(),
            "validSince": account.tokens_valid_after_timestamp,
            "issuedAt": self._server_time,
        })
        return "-".join(code[i:i+4] for i in range(0, len(code), 4))

    def recover_password(self, username, email, code, password):
        from google.cloud import firestore
        account = self.recovery_target(username, email)
        if not account:
            return False
        uid = account.uid
        ref = self._db.collection("passwordRecovery").document(uid)
        profile = self._db.collection("users").document(uid)
        digest = hashlib.sha256(code.replace("-", "").lower().encode()).hexdigest()

        @firestore.transactional
        def consume(tx):
            row = ref.get(transaction=tx).to_dict() or {}
            data = profile.get(transaction=tx).to_dict() or {}
            if (not secrets.compare_digest(row.get("digest", ""), digest)
                    or row.get("validSince") != account.tokens_valid_after_timestamp
                    or data.get("status") != "active" or data.get("roleMirror") != "member"
                    or data.get("username") != username or data.get("recoveryEmailLower") != email):
                return False
            tx.delete(ref)
            return True

        if not consume(self._db.transaction()):
            return False
        self.finish_password_reset(uid, password)
        return True

    def finish_password_reset(self, uid, password):
        self._auth.update_user(uid, password=password)
        self._auth.revoke_refresh_tokens(uid)
        self._db.collection("users").document(uid).update({
            "mustChangePassword": False, "passwordResetAt": self._server_time,
            "updatedAt": self._server_time})

    def set_recovery_email(self, uid, username, contact):
        from google.cloud import firestore
        ref = self._db.collection("users").document(uid)

        @firestore.transactional
        def update(tx):
            user = ref.get(transaction=tx).to_dict() or {}
            if (user.get("username") != username or user.get("status") != "active"
                    or user.get("mustChangePassword")):
                raise HTTPException(403, "계정 상태를 확인해 주세요.")
            if user.get("recoveryEmailLower") != contact:
                check_rejoin(self._db, identifiers(emails=(contact,)), tx)
                self._require_free_email(tx, contact)
            tx.delete(self._db.collection("passwordRecovery").document(uid))
            tx.delete(self._db.collection("temporaryLogins").document(uid))
            tx.delete(self._db.collection("recoveryDevices").document(uid))
            tx.update(ref, {"recoveryEmailLower": contact, "updatedAt": self._server_time})

        update(self._db.transaction())

    def set_marketing(self, uid, choices):
        from google.cloud import firestore
        ref = self._db.collection("users").document(uid)

        @firestore.transactional
        def save(tx):
            current = ref.get(transaction=tx).to_dict() or {}
            if current.get("status") != "active":
                raise HTTPException(403, "계정 상태를 확인해 주세요.")
            record = {**choices.model_dump(), "updatedAt": self._server_time}
            tx.update(ref, {"marketingChoices": record})
        save(self._db.transaction())

    def update_display_name(self, uid, display_name):
        ref = self._db.collection("users").document(uid)
        ref.update({"displayName": display_name, "updatedAt": self._server_time})
        self._auth.update_user(uid, display_name=display_name)
        return ref.get().to_dict() or {}

    def plans(self):
        return [{**(doc.to_dict() or {}), "code": doc.id} for doc in self._db.collection("plans").stream()]

    def password_changed(self, uid):
        ref = self._db.collection("users").document(uid)
        self._db.collection("temporaryLogins").document(uid).delete()
        self._db.collection("recoveryDevices").document(uid).delete()
        ref.update({"mustChangePassword": False, "updatedAt": self._server_time})
        return ref.get().to_dict() or {}

    def search_users(self, prefix, limit, after=None):
        from google.cloud.firestore_v1.base_query import FieldFilter
        users = self._db.collection("users")
        if prefix:
            query = (users.where(filter=FieldFilter("username", ">=", prefix))
                     .where(filter=FieldFilter("username", "<", prefix + "\uf8ff"))
                     .order_by("username"))
        else:
            from google.cloud import firestore
            query = users.order_by("createdAt", direction=firestore.Query.DESCENDING)
        if after:
            cursor = users.document(after).get()
            if not cursor.exists or (prefix and not ((cursor.to_dict() or {}).get("username") or "").startswith(prefix)):
                raise HTTPException(409, "회원 목록이 변경되었습니다. 다시 검색해 주세요.")
            query = query.start_after(cursor)
        return [{**(doc.to_dict() or {}), "uid": doc.id} for doc in query.limit(limit).stream()]

    def reset_password(self, actor_uid, target_uid, password, reason):
        ref = self._db.collection("users").document(target_uid)
        snapshot = ref.get()
        if not snapshot.exists:
            raise NotFound
        self._auth.update_user(target_uid, password=password)
        self._auth.revoke_refresh_tokens(target_uid)
        now = self._server_time
        batch = self._db.batch()
        batch.delete(self._db.collection("temporaryLogins").document(target_uid))
        batch.delete(self._db.collection("recoveryDevices").document(target_uid))
        batch.update(ref, {"mustChangePassword": True, "passwordResetAt": now, "updatedAt": now})
        # The password itself is never written anywhere.
        batch.set(self._db.collection("adminAuditLogs").document(), {
            "actorUid": actor_uid, "targetUid": target_uid, "action": "password_reset",
            "reason": reason, "at": now})
        batch.commit()
        return snapshot.to_dict() or {}


class AdvertisingChannels(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    email: bool
    sms: bool
    kakao: bool
    app_push: bool


class MarketingChoices(AdvertisingChannels):
    version: Literal["1.0"]
    marketing: bool
    advertising: bool = False
    app_push: bool = False  # Earlier account settings had only three channels.

    @model_validator(mode="after")
    def channel_requires_consent(self):
        selected = self.email or self.sms or self.kakao or self.app_push
        if "advertising" not in self.model_fields_set:
            # Older clients expressed advertising consent through individual channels.
            self.advertising = selected
        if selected and not (self.marketing and self.advertising):
            raise ValueError("channel requires marketing and advertising permission")
        return self


class SignupConfirmations(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    age_15_or_older: bool
    terms_agreed: bool
    privacy_agreed: bool
    marketing: bool

    @field_validator("age_15_or_older", "terms_agreed")
    @classmethod
    def must_acknowledge(cls, value):
        if not value:
            raise ValueError("required signup confirmation missing")
        return value


class SignupAcknowledgement(SignupConfirmations):
    version: Literal["2.1", "2.2"]
    advertising: bool

    @model_validator(mode="after")
    def validate_advertising(self):
        if self.version == "2.2" and self.advertising and not self.marketing:
            raise ValueError("advertising requires marketing consent")
        return self

    def active_choices(self) -> MarketingChoices:
        # Only version 2.2 explicitly lists all four channels at signup.
        enabled = self.version == "2.2" and self.advertising and self.marketing
        return MarketingChoices(version="1.0", marketing=self.marketing, advertising=self.advertising,
                                email=enabled, sms=enabled, kakao=enabled, app_push=enabled)


class ChannelSignupAcknowledgement(SignupConfirmations):
    version: Literal["2.0"]
    channels: AdvertisingChannels

    def active_choices(self) -> MarketingChoices:
        # Preserve each signup checkbox in the receipt. Delivery needs both permissions.
        channels = {key: self.marketing and selected for key, selected in self.channels.model_dump().items()}
        return MarketingChoices(version="1.0", marketing=self.marketing, **channels)


class UsernameRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    username: Username


class ContactRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    contact_email: ContactEmail


class RecoveryCheck(UsernameRequest):
    email: ContactEmail


class RecoveryReset(RecoveryCheck):
    code: SecretStr = Field(min_length=32, max_length=39)
    password: SecretStr = Field(min_length=8, max_length=128)


class LookupRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    display_name: StrictStr = Field(min_length=1, max_length=DISPLAY_NAME_MAX, pattern=r"\S")
    email: ContactEmail


class SessionRequest(BaseModel):
    username: Optional[Username] = None
    social_email_agreed: Optional[bool] = None
    contact_email: Optional[ContactEmail] = None
    signup_acknowledgement: Optional[SignupAcknowledgement | ChannelSignupAcknowledgement] = Field(
        default=None, discriminator="version")
    model_config = ConfigDict(extra="forbid", strict=True)
    display_name: Optional[StrictStr] = Field(default=None, max_length=DISPLAY_NAME_MAX)

    @field_validator("signup_acknowledgement", mode="before")
    @classmethod
    def refresh_old_signup_form(cls, value):
        # A tab opened before rollout cannot confirm age or terms separately.
        if isinstance(value, dict) and value.get("version") == "1.0":
            raise HTTPException(428, "가입 안내가 변경되었습니다. 새로고침 후 필수 항목을 확인해 주세요.")
        return value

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


class ResetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    reason: StrictStr = Field(min_length=1, max_length=200)

    @field_validator("reason")
    @classmethod
    def not_blank(cls, value):
        value = value.strip()
        if not value:
            raise ValueError("blank")
        return value


def _timestamp(value):
    return value.isoformat() if hasattr(value, "isoformat") else None


def _admin_member_profile(data):
    if data.get("deletedAt") or data.get("status") == "deleted":
        return {}
    provider = data.get("socialProvider")
    signup = data.get("signupAcknowledgement") or {}
    address = None
    if data.get("username"):
        method = "username"
        # Only member signups use this field as their registered address.
        if signup.get("version") and data.get("roleMirror") != "admin":
            address = _social_email(data.get("recoveryEmailLower"))
    elif provider in SOCIAL_EMAIL_PROVIDERS:
        method = provider
        if _email_allowed(data, provider):
            address = _social_email(data.get("emailLower"))
    else:
        method = None
    saved = data.get("marketingChoices") or {}
    choices = {k: saved[k] for k in ("marketing", "advertising", "email", "sms", "kakao", "app_push")
               if isinstance(saved.get(k), bool)}
    return {"registered_email": address, "login_provider": method, "preferences": choices}


def _admin_row(data, stats=None):
    row = {"uid": data["uid"], "username": data.get("username"), "display_name": data.get("displayName") or "",
           "status": data.get("status") or "active", "role": data.get("roleMirror") or "member",
           "plan_code": active_grant(data),
           "grant_expires_at": _timestamp(data.get("grantExpiresAt")),
           "must_change_password": bool(data.get("mustChangePassword")),
           "created_at": _timestamp(data.get("createdAt")), "last_login_at": _timestamp(data.get("lastLoginAt"))}
    if (not row["username"] and data.get("socialProvider") in SOCIAL_EMAIL_PROVIDERS
            and _email_allowed(data, data["socialProvider"])):
        row["email"] = _social_email(data.get("emailLower"))
    # Omitted (not guessed) when member stats are unavailable; the console shows 미확인/미집계.
    if stats:
        row.update(payment_status=stats["payment_status"], total_review_count=stats["total_review_count"])
        row.update(stats.get("payment_dates", {}))
    return row


def _sign_in_provider(claims):
    provider = (claims.get("firebase") or {}).get("sign_in_provider")
    # Kakao/Naver members sign in with a server-made custom token that names the provider.
    if provider == "custom" and claims.get("provider") in ("kakao", "naver"):
        return claims["provider"]
    return provider


def _profile(claims, data, created=False):
    role = claims.get("role") if claims.get("role") in ROLES else "member"
    username, real_email = split_identity(claims.get("email"))
    username = data.get("username") or username
    return {
        "authenticated": True,
        "uid": claims["uid"],
        "username": username,
        "email": None if username else real_email,
        "reset_email_linked": bool(username and real_email and real_email == data.get("recoveryEmailLower")),
        "email_verified": bool(claims.get("email_verified")),
        "has_recovery_email": bool(username and data.get("recoveryEmailLower")),
        "display_name": data.get("displayName") or claims.get("name") or "",
        "role": role,
        "plan_code": active_grant(data),
        "status": data.get("status") or "active",
        "created": created,
        "marketing_choices": data.get("marketingChoices"),
        "sign_in_provider": _sign_in_provider(claims),
        "must_change_password": bool(data.get("mustChangePassword")),
    }


def build_router(backend_factory=FirebaseBackend, engine_accept=None, accept_model=None, enforce_quota=True,
                 traffic=False, social=None, payments=None):
    router = APIRouter()
    limits = RecoveryLimits()
    lock = threading.Lock()
    holder = {"backend": None, "plans": None, "plans_at": 0.0, "plans_generation": 0}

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

    @router.post("/api/auth/id-availability", summary="가입 아이디 중복 확인")
    def id_available(req: UsernameRequest):
        limits.check("id", req.username)
        try:
            return {"available": backend().id_available(req.username)}
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "중복 확인을 할 수 없습니다.") from None

    @router.post("/api/auth/email-availability", summary="가입 이메일 중복 확인")
    def email_available(req: ContactRequest):
        limits.check("email", req.contact_email)
        try:
            return {"available": backend().email_available(req.contact_email)}
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "이메일 중복 확인을 할 수 없습니다.") from None

    @router.post("/api/auth/recovery/id", summary="이름과 이메일로 가입 아이디 일부 확인")
    def lookup(req: LookupRequest):
        limits.check("lookup", req.email)
        try:
            return {"masked_username": backend().find_username(req.display_name, req.email)}
        except Exception:
            raise HTTPException(503, "아이디를 확인할 수 없습니다.") from None

    @router.post("/api/account/recovery-code", summary="본인 재인증 후 일회용 복구 코드 발급")
    def issue_code(req: EmptyRequest, response: Response, token=Depends(claims)):
        username, _ = split_identity(token.get("email"))
        if (not username or _sign_in_provider(token) != "password" or token.get("role") == "admin"
                or not 0 <= time.time() - token.get("auth_time", 0) <= 300):
            raise HTTPException(403, "현재 비밀번호로 다시 인증해 주세요.")
        limits.check("reset", token["uid"])
        response.headers["Cache-Control"] = "no-store"
        try:
            return {"code": backend().issue_recovery(token["uid"], username)}
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "복구 코드를 발급할 수 없습니다.") from None

    @router.post("/api/auth/recovery/check", summary="가입 정보 대조 (변경 권한 없음)")
    def recovery_check(req: RecoveryCheck):
        limits.check("lookup", req.email)
        try:
            return {"matched": bool(backend().recovery_target(req.username, req.email))}
        except Exception:
            raise HTTPException(503, "계정 정보를 확인할 수 없습니다.") from None

    @router.post("/api/auth/recovery/reset", summary="일회용 복구 코드 확인 후 비밀번호 변경")
    def recovery_reset(req: RecoveryReset):
        limits.check("reset", req.username)
        try:
            changed = backend().recover_password(req.username, req.email, req.code.get_secret_value(),
                                                 req.password.get_secret_value())
        except Exception:
            raise HTTPException(503, "변경 결과를 확인할 수 없습니다.") from None
        if not changed:
            raise HTTPException(403, "가입 정보와 복구 코드를 확인해 주세요.")
        return {"changed": True}

    @router.post("/api/account/recovery-email/check", summary="이메일 연결 전 중복·재가입 제한 확인")
    def check_link_email(req: ContactRequest, token=Depends(claims)):
        if (_sign_in_provider(token) != "password" or token.get("role") == "admin"
                or not 0 <= time.time() - token.get("auth_time", 0) <= 300):
            raise HTTPException(403, "현재 비밀번호로 다시 인증해 주세요.")
        try:
            store = backend()
            data = store._db.collection("users").document(token["uid"]).get().to_dict() or {}
            if (data.get("status") != "active" or data.get("roleMirror") != "member"
                    or not data.get("username") or data.get("socialProvider")):
                raise HTTPException(403, "아이디로 다시 로그인해 주세요.")
            if data.get("recoveryEmailLower") != req.contact_email and not store.email_available(req.contact_email):
                raise HTTPException(409, "이미 사용 중인 이메일입니다.")
            return {"available": True}
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "이메일을 확인하지 못했습니다.") from None

    @router.put("/api/account/recovery-email", summary="재인증 후 아이디 찾기용 이메일 등록·변경")
    def recovery_email(req: ContactRequest, token=Depends(claims)):
        username, _ = split_identity(token.get("email"))
        if (not username or _sign_in_provider(token) != "password" or token.get("role") == "admin"
                or not 0 <= time.time() - token.get("auth_time", 0) <= 300):
            raise HTTPException(403, "현재 비밀번호로 다시 인증해 주세요.")
        try:
            backend().set_recovery_email(token["uid"], username, req.contact_email)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "이메일을 저장하지 못했습니다.") from None
        return {"has_recovery_email": True}

    @router.post("/api/session", summary="로그인 세션 확인과 계정 문서 준비")
    def session(req: SessionRequest, token=Depends(claims)):
        name = req.display_name or token.get("name") or ""
        role = token.get("role") if token.get("role") in ROLES else "member"
        provider = _sign_in_provider(token)
        if req.signup_acknowledgement and role == "member" and provider == "password":
            _validate_display_name(req.display_name or "")
        try:
            contact = {}
            if provider in SOCIAL_EMAIL_PROVIDERS:
                contact["social_ids"] = social_keys(provider, token, backend())
            alias, auth_address = split_identity(token.get("email"))
            if req.username is not None:
                if (not req.contact_email or req.contact_email != auth_address
                        or provider != "password" or role != "member"):
                    raise HTTPException(422, "가입 이메일과 로그인 주소를 확인해 주세요.")
                contact["signup_id"] = req.username
            if provider == "password" and auth_address and token.get("email_verified") is True:
                contact["verified_email"] = True
            if req.contact_email is not None:
                if (not req.signup_acknowledgement or not req.display_name or role == "admin"
                        or not (alias or req.username) or provider != "password"):
                    raise HTTPException(422, "아이디 가입 정보를 확인해 주세요.")
                contact["contact_email"] = req.contact_email
            email = token.get(CUSTOM_EMAIL_CLAIMS.get(provider, "email"))
            if req.social_email_agreed is not None:
                if (provider not in EMAIL_CHOICE_PROVIDERS or role == "admin"
                        or (req.social_email_agreed and not _social_email(email))):
                    raise HTTPException(422, "SNS 이메일 제공 여부를 확인해 주세요.")
                contact["email_choice"] = req.social_email_agreed
            created, data = backend().upsert_user(token["uid"], email, name[:DISPLAY_NAME_MAX], role,
                                                  req.signup_acknowledgement, provider, **contact)
            members = getattr(backend(), "members", None)
            ent = members.write_entitlement(token["uid"]) if members is not None else None
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "계정 서비스를 사용할 수 없습니다.") from None
        profile = _profile(token, data, created)
        if provider in EMAIL_CHOICE_PROVIDERS and role != "admin":
            choice = data.get("socialEmailChoice") or {}
            allowed = _email_allowed(data, provider)
            profile["social_email"] = {"available": bool(_social_email(email)), "agreed": allowed,
                                       "ask": bool(_social_email(email)) and not allowed
                                       and choice.get("provider") != provider and not created}
        if isinstance(ent, dict) and ent.get("plan_code"):
            # The plan the member can use now: an unexpired purchase, else an admin grant, else free.
            profile.update(plan_code=ent["plan_code"], plan_source=ent.get("source"))
        return active(profile)

    @router.put("/api/account/marketing", summary="선택 마케팅 및 광고 수신 채널 변경")
    def marketing(req: MarketingChoices, token=Depends(claims)):
        backend().set_marketing(token["uid"], req)
        return req.model_dump()

    @router.post("/api/account/profile", summary="표시 이름 변경")
    def profile(req: ProfileRequest, token=Depends(claims)):
        _validate_display_name(req.display_name)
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

    @router.post("/api/account/password-changed", summary="임시 비밀번호 변경 완료 표시")
    def password_changed(req: EmptyRequest, token=Depends(claims)):
        try:
            data = backend().password_changed(token["uid"])
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "계정 서비스를 사용할 수 없습니다.") from None
        return active(_profile(token, data))

    def admin(token=Depends(claims)):
        # Only the verified custom claim grants admin; Firestore roleMirror is display-only.
        if token.get("role") != "admin":
            raise HTTPException(403, "관리자 권한이 필요합니다.")
        return token

    @router.get("/api/admin/accounts", summary="회원 검색 (관리자)")
    def admin_accounts(response: Response, include_profile: bool = Query(default=False),
                       q: str = Query(default="", max_length=20),
                       after: Optional[str] = Query(default=None, pattern=UID_PATTERN), token=Depends(admin)):
        prefix = q.strip().lower()
        if not SEARCH_PATTERN.match(prefix):
            raise HTTPException(422, "아이디는 영문 소문자·숫자·밑줄로 검색해 주세요.")
        try:
            rows = backend().search_users(prefix, 21, after) if after else backend().search_users(prefix, 21)
            next_cursor = rows[19]["uid"] if len(rows)>20 else None
            rows = rows[:20]
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "회원 정보를 불러오지 못했습니다.") from None
        stats = {}
        members = getattr(backend(), "members", None)
        if members is not None and rows:
            try:
                stats = members.account_stats([row["uid"] for row in rows])
            except Exception:
                stats = {}  # the list still loads; stats show as unavailable
        response.headers["Cache-Control"] = "private, no-store"
        accounts = [_admin_row(row, stats.get(row["uid"])) for row in rows]
        if include_profile:
            for account, row in zip(accounts, rows):
                account["member_profile"] = _admin_member_profile(row)
        return {"accounts": accounts, "next_cursor": next_cursor}

    @router.post("/api/admin/accounts/{uid}/password-reset", summary="임시 비밀번호 발급 (관리자)")
    def admin_reset(req: ResetRequest, uid: str = Path(pattern=UID_PATTERN), token=Depends(admin)):
        if uid == token["uid"]:
            raise HTTPException(400, "본인 비밀번호는 내 계정 화면에서 변경해 주세요.")
        password = temporary_password()
        try:
            data = backend().reset_password(token["uid"], uid, password, req.reason)
        except NotFound:
            raise HTTPException(404, "회원을 찾을 수 없습니다.") from None
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "비밀번호를 재설정하지 못했습니다.") from None
        return {"uid": uid, "username": data.get("username"), "temporary_password": password,
                "must_change_password": True, "sessions_revoked": True}

    @router.get("/api/plans", summary="요금제 목록")
    def plans():
        now = time.monotonic()
        with lock:
            generation = holder["plans_generation"]
            cached = holder["plans"] if now - holder["plans_at"] < PLAN_CACHE_SECONDS else None
        if cached is None:
            try:
                raw = backend().plans()
            except HTTPException:
                raise
            except Exception:
                raise HTTPException(503, "요금제 정보를 불러오지 못했습니다.") from None
            cached = sorted((p for p in raw if p.get("active")), key=lambda p: p.get("sortOrder", 0))
            public_fields = ("code", "name", "description", "currency", "prices", "limits",
                             "features", "example", "sortOrder", "kind", "units")
            cached = [{k: p[k] for k in public_fields if k in p} for p in cached]
            with lock:
                if generation == holder["plans_generation"]:
                    holder["plans"], holder["plans_at"] = cached, now
        return {"plans": cached}

    from types import SimpleNamespace
    from web_starter import members as member_routes
    ctx = SimpleNamespace(backend=backend, claims=claims, admin=admin, recovery_limits=limits, enforce_quota=enforce_quota,
                          engine_accept=engine_accept, accept_model=accept_model)
    member_routes.add_routes(router, ctx)
    from web_starter import email_reset
    email_reset.add_routes(router, ctx)
    from web_starter import published_policies
    published_policies.add_routes(router, ctx)
    def invalidate_plans():
        with lock:
            holder["plans"] = None
            holder["plans_generation"] += 1
        members = getattr(backend(), "members", None)
        if members is not None:
            members.invalidate_plans()

    from web_starter import admin_plans
    admin_plans.add_routes(router, ctx, invalidate_plans)
    from web_starter import member_prices
    member_prices.add_routes(router, ctx, plans)
    from web_starter import model_admin, traffic as traffic_routes
    model_admin.add_routes(router, ctx)
    traffic_routes.add_routes(router, ctx, enabled=traffic)
    from web_starter import social as social_routes
    social_routes.add_routes(router, ctx, social if social is not None else social_routes.SocialConfig.from_env())
    from web_starter import payments as payment_routes
    payment_routes.add_routes(router, ctx, payments)
    router.hwt_quota = member_routes.ReviewQuota(ctx)
    router.hwt_backend = backend
    return router
