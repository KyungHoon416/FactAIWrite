"""Payment and grant dates. Stored end instants are exclusive."""
from datetime import date, datetime, timedelta, timezone
import os

from fastapi import HTTPException

KST = timezone(timedelta(hours=9))


def grant_end(plan, day):
    if plan == "free":
        return None
    try:
        selected = date.fromisoformat(day)
        if day != selected.isoformat() or selected < datetime.now(KST).date():
            raise ValueError()
        return datetime.combine(selected + timedelta(days=1), datetime.min.time(), KST)
    except (TypeError, ValueError, OverflowError):
        raise HTTPException(422, "만료일은 오늘부터 선택할 수 있습니다.") from None


def active_grant(user, now=None):
    end = user.get("grantExpiresAt")
    if end is not None and end <= (now or datetime.now(timezone.utc)):
        return "free"
    return user.get("planCode") or "free"


def payment_dates(payment, subscription, now=None):
    now = now or datetime.now(timezone.utc)
    paid = payment.get("paidAt") or payment.get("createdAt")
    sub = subscription or {}
    if sub.get("pgMode") == "test" and os.getenv("HWT_PAYMENTS") != "test":
        sub = {}
    end = sub.get("currentPeriodEnd")
    valid = bool(end and end > now and sub.get("status") in ("active", "past_due"))
    return {
        "paid_at": paid.isoformat() if isinstance(paid, datetime) else None,
        "paid_plan": payment.get("planCode"),
        "paid_cycle": payment.get("cycle"),
        "paid_test": payment.get("pgMode") == "test",
        "subscription_plan": sub.get("planCode"),
        "subscription_end": end.isoformat() if end else None,
        "subscription_state": ("active" if valid else "expired" if end and end <= now else "inactive"),
        "renewing": bool(valid and sub.get("autoRenew") and not sub.get("cancelAtPeriodEnd")),
    }
