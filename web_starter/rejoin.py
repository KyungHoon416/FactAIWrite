"""Seven-day self-withdrawal holds. Only keyed digests and deadlines leave this module."""
from datetime import datetime, timedelta, timezone
import hmac
import secrets

from fastapi import HTTPException

KST = timezone(timedelta(hours=9))


def social_keys(provider, token, backend):
    if provider in ("kakao", "naver"):
        # Custom login UIDs are derived from the provider's stable member ID.
        return (f"{provider}:{token['uid']}",)
    if provider in ("google.com", "apple.com"):
        # A new Firebase user may have a different UID for the same provider account.
        identities = (token.get("firebase") or {}).get("identities") or {}
        subjects = identities.get(provider) or []
        if not subjects:
            subjects = [backend.provider_subject(token["uid"], provider)]
        return tuple(f"{provider}:{s}" for s in subjects)
    return ()


def identifiers(username=None, emails=(), social=()):
    keys = set(social)
    if username:
        keys.add("id:" + username.strip().lower())
    keys.update("email:" + email.strip().lower() for email in emails if email)
    return keys


def _refs(db, tx, keys, *, create=False):
    if not keys:
        return []
    # Server-only random key, created once atomically with the first withdrawal.
    secret = db.collection("serverKeys").document("rejoin")
    snapshot = secret.get(transaction=tx)
    if snapshot.exists:
        key = snapshot.get("key")
    elif create:
        key = secrets.token_bytes(32)
        tx.create(secret, {"key": key})
    else:
        return []
    blocks = db.collection("rejoinBlocks")
    return [blocks.document(hmac.digest(key, item.encode(), "sha256").hex()) for item in sorted(keys)]


def record_withdrawal(db, tx, profile, social):
    keys = identifiers(profile.get("username"), (profile.get("recoveryEmailLower"), profile.get("emailLower")), social)
    deadline = datetime.now(timezone.utc) + timedelta(days=7)
    for ref in _refs(db, tx, keys, create=True):
        tx.set(ref, {"expireAt": deadline})
    return deadline


def check_rejoin(db, keys, tx=None):
    now = datetime.now(timezone.utc)
    # When different identifiers match, signup opens only after the last hold.
    deadline = now
    for ref in _refs(db, tx, keys):
        block = ref.get(transaction=tx)
        # Physical TTL cleanup can lag. Never extend the hold because of it.
        if block.exists:
            deadline = max(deadline, block.get("expireAt"))
    if deadline > now:
        local = deadline.astimezone(KST)
        # Show the first whole second at which a retry can succeed.
        if local.microsecond:
            local += timedelta(microseconds=1_000_000 - local.microsecond)
        when = f"{local.year}년 {local.month}월 {local.day}일 {local:%H:%M:%S}"
        raise HTTPException(409, f"{when}부터 다시 가입할 수 있습니다. (한국 시간)",
                            headers={"X-Signup-Conflict": "rejoin"})
