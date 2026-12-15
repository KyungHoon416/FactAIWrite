"""Plan payments through Welcome Payments (웰컴페이먼츠), direct integration (no relay service).

Sources: PC Web manual v1.10.16, Mobile Web manual v1.10.8, PAYAPI manual v5.1.8 and the
vendor's Python sample. Field names, signatures and endpoints below follow those documents.

What runs where
  one-time pass (PC)     INIStdPay window -> POST /api/payments/welcome/return
                         -> approval API (authUrl) -> verify -> record (net-cancel on failure)
  one-time pass (mobile) /smart/wcard/ window -> /api/payments/welcome/mobile-return
                         -> approval (P_REQ_URL) -> verify -> record (PAYAPI cancel on failure)
  recurring              billing MID: /smart/wcard/ with card_bill=Y issues a billing key
                         (mobile-return, P_TYPE=BILL, P_CARD_BILLKEY) -> first charge with
                         PAYAPI /billing/billpay -> renewals by POST /api/payments/jobs/renew
                         (Cloud Scheduler, OIDC) -> billing key deleted on cancel/withdrawal.
  The server, not the PG, schedules renewals; the PG is only asked to charge.

Guarantees
  * Amounts come from Firestore plans; live mode refuses plans marked example or without taxType.
  * A browser return alone never marks an order paid: only a verified PG approval does.
  * Each order is claimed once in a transaction; external PG calls happen outside transactions.
  * Approval lost or record failed -> the documented cancel (net cancel / PAYAPI cancel). If that
    cancel also cannot be confirmed the order stays "confirming" for manual reconciliation; the
    PAYAPI has no approval-lookup service, so nothing is re-charged automatically.
  * Card data never reaches this API. Sign keys, billing keys and auth tokens are never returned,
    logged or exposed to admin statistics; billing keys are AES-GCM encrypted at rest.
  * Periods are Korean calendar dates (Asia/Seoul): a pass bought on 31 Jan runs to 27 Feb and
    renews on 28 Feb; the anchor day (31) is kept, so the next renewal is 31 Mar.
  * HWT_PAYMENTS=test records carry pgMode=test and never count as live revenue or as
    entitlements once the service is in live mode.
"""
from __future__ import annotations

import base64
import calendar
from dataclasses import dataclass
from datetime import date, datetime, time as dtime, timedelta, timezone
import hashlib
import json
import os
import re
import secrets
import sys
import time
from typing import Literal, Optional
from urllib.error import URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request as UrlRequest, urlopen
from zoneinfo import ZoneInfo

from fastapi import Depends, HTTPException, Path, Query, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr

KST = ZoneInfo("Asia/Seoul")

# Public test credentials printed in the manuals (test servers only).
TEST_MID, TEST_SIGN_KEY = "welcometst", "QjZXWDZDRmxYUXJPYnMvelEvSjJ5QT09"
TEST_BILLING_MID, TEST_BILLING_SIGN_KEY = "wpaybill01", "b3VGY2R5ZzI5M2xCZzhrT0paQ1oxQT09"
HOSTS = {
    "test": {"std": "tstdpay.paywelcome.co.kr", "mobile": "tmobile.paywelcome.co.kr", "api": "tpayapi.paywelcome.co.kr"},
    "live": {"std": "stdpay.paywelcome.co.kr", "mobile": "mobile.paywelcome.co.kr", "api": "payapi.paywelcome.co.kr"},
}
PG_HOST_SUFFIX = ".paywelcome.co.kr"
DEFAULT_ORIGIN = "https://factaiwrite.web.app"
RESULT_PAGE = "/pages/billing/#billing"
DEFAULT_NOTICE_VERSION = "2026-12-11"
ORDER_PATTERN = r"^[A-Za-z0-9_]{1,40}$"
KEY_PATTERN = r"^[A-Za-z0-9_-]{8,64}$"
HTTP_TIMEOUT = 15.0
APPROVAL_WINDOW = timedelta(minutes=30)
CYCLE_LABEL = {"monthly": "1개월", "yearly": "1년"}
CYCLE_MONTHS = {"monthly": 1, "yearly": 12}
BUYER_TEL_PLACEHOLDER = "010-0000-0000"   # PC form requires it; the service does not collect phone numbers
PUBLIC_STATUS = {"pending": "pending", "confirming": "confirming", "paid": "paid", "failed": "failed",
                 "cancelled": "cancelled", "refunded": "refunded", "expired": "failed"}
REASONS = {  # user-facing text per internal reason code
    "pg_declined": "카드사 또는 결제대행사에서 승인이 거절되었습니다.",
    "user_cancelled": "결제를 취소했습니다.",
    "expired": "결제 가능 시간이 지났습니다. 다시 시도해 주세요.",
    "verification_failed": "결제 결과를 확인하지 못해 결제를 취소했습니다.",
    "record_failed": "결제 처리 중 오류가 발생해 결제를 취소했습니다.",
    "approval_unreachable": "결제 결과를 확인하지 못해 결제를 취소했습니다.",
    "unconfirmed": "결제 결과를 확인하고 있습니다. 잠시 후 다시 확인해 주세요.",
    "reconciliation": "결제대행사의 승인·취소 결과가 확인되지 않았습니다. 결제 내역을 확인한 뒤 고객지원에 문의해 주세요.",
    "first_charge_failed": "카드 등록은 되었지만 첫 결제가 승인되지 않았습니다.",
    "billing_key_failed": "자동 결제용 카드 등록에 실패했습니다.",
    "renewal_failed": "자동 갱신 결제가 승인되지 않았습니다. 남은 기간까지 이용할 수 있습니다.",
}


# -- configuration -------------------------------------------------------------------------------
@dataclass(frozen=True)
class PaymentConfig:
    mode: str                      # off | test | live
    mid: str = ""
    sign_key: str = ""
    billing_mid: str = ""
    billing_sign_key: str = ""
    billkey_key: bytes = b""
    origin: str = DEFAULT_ORIGIN
    sites: tuple = ()
    notice_version: str = DEFAULT_NOTICE_VERSION
    job_audience: str = ""
    scheduler_email: str = ""

    @classmethod
    def from_env(cls, environ=None):
        env = os.environ if environ is None else environ
        mode = env.get("HWT_PAYMENTS", "off").strip().lower()
        if mode not in ("off", "test", "live"):
            raise ValueError("HWT_PAYMENTS must be off, test or live")
        get = lambda name: env.get(name, "").strip()
        mid, key = get("WELCOME_MID"), get("WELCOME_SIGN_KEY")
        bmid, bkey = get("WELCOME_BILLING_MID"), get("WELCOME_BILLING_SIGN_KEY")
        raw_billkey_key = get("BILLKEY_ENCRYPTION_KEY")
        try:
            billkey_key = base64.b64decode(raw_billkey_key) if raw_billkey_key else b""
        except ValueError:
            billkey_key = b""
        if len(billkey_key) != 32:
            billkey_key = b""
        if mode == "test":
            mid, key = (mid, key) if mid and key else (TEST_MID, TEST_SIGN_KEY)
            bmid, bkey = (bmid, bkey) if bmid and bkey else (TEST_BILLING_MID, TEST_BILLING_SIGN_KEY)
            billkey_key = billkey_key or hashlib.sha256(b"factaiwrite-test-mode-billing-keys-only").digest()
        if mode == "live" and not (mid and key):
            mode = "off"               # never fall back to test credentials in live mode
        from web_starter.config import site_origins
        origin, sites = site_origins(env, DEFAULT_ORIGIN)
        return cls(mode=mode, mid=mid, sign_key=key, billing_mid=bmid, billing_sign_key=bkey,
                   billkey_key=billkey_key, origin=origin, sites=sites,
                   notice_version=get("PAYMENT_NOTICE_VERSION") or DEFAULT_NOTICE_VERSION,
                   job_audience=get("PAYMENTS_JOB_AUDIENCE"), scheduler_email=get("PAYMENTS_SCHEDULER_SA"))

    def __repr__(self):  # never print secrets
        return f"PaymentConfig(mode={self.mode!r}, mid={self.mid!r}, billing_mid={self.billing_mid!r})"

    @property
    def enabled(self):
        return self.mode in ("test", "live")

    @property
    def recurring_enabled(self):
        return self.enabled and bool(self.billing_mid and self.billing_sign_key and self.billkey_key)

    def host(self, kind):
        return HOSTS[self.mode][kind]

    def mkey(self, billing=False):
        return sha256(self.billing_sign_key if billing else self.sign_key)


class PaymentError(Exception):
    """args[0] is a fixed reason code; never PG free text."""


# -- primitives ------------------------------------------------------------------------------------
def sha256(text):
    return hashlib.sha256(text.encode()).hexdigest()


def signature(params):
    """PC web: key=value sorted by key, joined with & (manual 3.1.3)."""
    return sha256("&".join(f"{k}={params[k]}" for k in sorted(params)))


def ordered_signature(pairs):
    """Mobile and PAYAPI: key=value in the documented order (fixed, not sorted)."""
    return sha256("&".join(f"{k}={v}" for k, v in pairs))


def auth_signature(mid, tstamp, moid, tot_price):
    """Expected authSignature of a PC approval result (sample PayUtils.make_signature_auth)."""
    forms = {
        "1": f"MOID={moid}&mid={mid}&tstamp={tstamp}", "2": f"MOID={moid}&tstamp={tstamp}&mid={mid}",
        "3": f"mid={mid}&MOID={moid}&tstamp={tstamp}", "4": f"mid={mid}&tstamp={tstamp}&MOID={moid}",
        "5": f"tstamp={tstamp}&mid={mid}&MOID={moid}", "6": f"tstamp={tstamp}&MOID={moid}&mid={mid}",
        "7": f"TotPrice={tot_price}&mid={mid}&tstamp={tstamp}", "8": f"TotPrice={tot_price}&tstamp={tstamp}&mid={mid}",
        "9": f"TotPrice={tot_price}&MOID={moid}&tstamp={tstamp}", "0": f"TotPrice={tot_price}&tstamp={tstamp}&MOID={moid}",
    }
    return sha256(forms[str(tstamp)[-1]])


def ms_timestamp():
    return str(int(time.time() * 1000))


def api_timestamp():
    return datetime.now(KST).strftime("%Y%m%d%H%M%S")


def pg_url(url):
    """Only HTTPS addresses on the PG's own domain may be called (no SSRF through PG input)."""
    try:
        parts = urlsplit(url or "")
        port = parts.port
    except ValueError:
        return False
    host = (parts.hostname or "").lower()
    return parts.scheme == "https" and (host == PG_HOST_SUFFIX[1:] or host.endswith(PG_HOST_SUFFIX)) \
        and not parts.username and port in (None, 443)


def _http(url, data):
    request = UrlRequest(url, data=urlencode(data).encode(), method="POST", headers={
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"})
    try:
        with urlopen(request, timeout=HTTP_TIMEOUT) as response:
            return response.read(64 * 1024)
    except (URLError, TimeoutError, OSError) as error:
        # urllib wraps connection timeouts, DNS and TLS errors. Never log URLs,
        # approval tokens or the exception message.
        cause = error.reason if isinstance(error, URLError) and isinstance(error.reason, OSError) else error
        raise PaymentError("network:" + type(cause).__name__) from None


def post_form(url, data):
    """PG call answering JSON (PC approval, PAYAPI). Raises PaymentError."""
    body = _http(url, data)
    try:
        result = json.loads(body.decode("utf-8", "replace"))
    except ValueError:
        raise PaymentError("pg:not_json") from None
    if not isinstance(result, dict):
        raise PaymentError("pg:not_object")
    return result


def post_nvp(url, data):
    """Mobile approval (P_REQ_URL) answers name=value&...; UTF-8 when P_CHARSET=utf8, else EUC-KR."""
    body = _http(url, data)
    try:
        text = body.decode("utf-8")
    except UnicodeDecodeError:
        text = body.decode("euc-kr", "replace")
    return {k: v[0] for k, v in parse_qs(text.strip(), keep_blank_values=True).items()}


_CODE = re.compile(r"^[A-Za-z0-9_.:+-]{1,40}$")


def code_of(value):
    value = str(value or "")
    return value if _CODE.match(value) else "other"


def log_failure(stage, reason):
    print(f"payment_failed stage={stage} reason={code_of(reason)}", file=sys.stderr, flush=True)


def encrypt_billkey(key, billkey):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    nonce = secrets.token_bytes(12)
    return base64.b64encode(nonce + AESGCM(key).encrypt(nonce, billkey.encode(), b"factai-billkey")).decode()


def decrypt_billkey(key, sealed):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    raw = base64.b64decode(sealed)
    return AESGCM(key).decrypt(raw[:12], raw[12:], b"factai-billkey").decode()


# -- Korean calendar periods -------------------------------------------------------------------
def add_months_date(day, months, anchor=None):
    month = day.month - 1 + months
    year, month = day.year + month // 12, month % 12 + 1
    return date(year, month, min(anchor or day.day, calendar.monthrange(year, month)[1]))


def add_months(moment, months):
    """Calendar months later for an aware datetime (31 Jan + 1 = 28/29 Feb)."""
    shifted = add_months_date(moment.date(), months)
    return datetime(shifted.year, shifted.month, shifted.day, moment.hour, moment.minute, moment.second,
                    moment.microsecond, tzinfo=moment.tzinfo or timezone.utc)


def kst_midnight(day):
    return datetime.combine(day, dtime(0), KST)


def kst_date(moment):
    return moment.astimezone(KST).date() if isinstance(moment, datetime) else None


def period(start_day, cycle, anchor=None):
    """(start, last day of use, next charge/renewal day) for a period starting on start_day (KST)."""
    nxt = add_months_date(start_day, CYCLE_MONTHS[cycle], anchor)
    return start_day, nxt - timedelta(days=1), nxt


def iso_day(day):
    return day.isoformat() if isinstance(day, date) else None


# -- request models --------------------------------------------------------------------------------
class Consent(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    agreed: Literal[True]
    amount: StrictInt
    cycle: Literal["monthly", "yearly"]
    notice_version: StrictStr = Field(max_length=40)


class OrderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    plan_code: Literal["plus", "team"]
    cycle: Literal["monthly", "yearly"]
    mode: Literal["one_time", "recurring"]
    expected_amount: StrictInt = Field(description="사용자가 결제 전 확인한 금액(원). 서버 금액과 다르면 409 price_changed")
    idempotency_key: StrictStr = Field(pattern=KEY_PATTERN, description="한 번의 결제 시도마다 새 값. 재시도에는 같은 값")
    auto_renew_consent: Optional[Consent] = Field(default=None, description="mode=recurring일 때 필수")


class EmptyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


def conflict(code, detail, **extra):
    return JSONResponse({"detail": detail, "code": code, **extra}, status_code=409)


# -- Firestore -----------------------------------------------------------------------------------
class PaymentStore:
    """All Firestore access. Transactions never call the PG."""

    def __init__(self, db, fs, members):
        self.db, self.fs, self.members = db, fs, members

    def _orders(self):
        return self.db.collection("paymentOrders")

    def plan(self, code):
        return self.members.plan(code)

    def user(self, uid):
        snap = self.db.collection("users").document(uid).get()
        return snap.to_dict() if snap.exists else None

    def subscription(self, uid):
        snap = self.db.collection("subscriptions").document(uid).get()
        return snap.to_dict() if snap.exists else None

    def order(self, oid):
        snap = self._orders().document(oid).get()
        return snap.to_dict() if snap.exists else None

    def create_order(self, uid, key, oid, data):
        """Idempotent on (uid, key): returns (oid, data, created)."""
        key_ref = self.db.collection("paymentOrderKeys").document(f"{uid}_{key}")
        order_ref = self._orders().document(oid)

        @self.fs.transactional
        def run(tx):
            existing = key_ref.get(transaction=tx)
            if existing.exists:
                old = existing.to_dict()["orderId"]
                return old, self._orders().document(old).get(transaction=tx).to_dict(), False
            now = datetime.now(timezone.utc)
            tx.create(order_ref, {**data, "createdAt": now, "updatedAt": now})
            tx.create(key_ref, {"uid": uid, "orderId": oid, "createdAt": now})
            return oid, {**data, "createdAt": now}, True
        return run(self.db.transaction())

    def claim(self, oid):
        """pending -> confirming exactly once; returns the order or None."""
        ref = self._orders().document(oid)

        @self.fs.transactional
        def run(tx):
            snap = ref.get(transaction=tx)
            data = snap.to_dict() if snap.exists else None
            if not data or data.get("status") != "pending":
                return None
            tx.update(ref, {"status": "confirming", "updatedAt": datetime.now(timezone.utc)})
            return data
        return run(self.db.transaction())

    def mark(self, oid, status, reason=None, **fields):
        update = {"status": status, "updatedAt": datetime.now(timezone.utc), **fields}
        if reason:
            update["reason"] = reason
        self._orders().document(oid).update(update)

    def record_paid(self, oid, order, tid, pay_method, now, billing=None):
        """Payment + plan period (+ billing key for recurring) in one transaction. Returns the period end."""
        uid = order["uid"]
        sub_ref = self.db.collection("subscriptions").document(uid)
        pay_ref = self.db.collection("payments").document(tid)
        order_ref = self._orders().document(oid)
        key_ref = self.db.collection("billingKeys").document(uid)

        @self.fs.transactional
        def run(tx):
            sub = sub_ref.get(transaction=tx)
            current = sub.to_dict() if sub.exists else {}
            today = kst_date(now)
            end = current.get("currentPeriodEnd")
            extend = (order["mode"] == "one_time" and current.get("status") == "active"
                      and current.get("mode") == "one_time" and current.get("planCode") == order["planCode"]
                      and current.get("pgMode") == order.get("pgMode")
                      and isinstance(end, datetime) and end > now)
            start_day = kst_date(end) if extend else today
            anchor = current.get("anchorDay") if extend else start_day.day
            start_day, last_day, next_day = period(start_day, order["cycle"], anchor)
            tx.create(pay_ref, {
                "uid": uid, "orderId": oid, "tid": tid, "amount": order["amount"], "currency": order["currency"],
                "status": "paid", "planCode": order["planCode"], "cycle": order["cycle"], "mode": order["mode"],
                "kind": order.get("kind", "pass"), "payMethod": code_of(pay_method)[:20], "pg": "welcomepayments",
                "pgMode": order.get("pgMode"), "paidAt": now, "createdAt": now})
            sub_doc = {
                "uid": uid, "status": "active", "planCode": order["planCode"], "planName": order.get("planName"),
                "cycle": order["cycle"], "mode": order["mode"], "amount": order["amount"],
                "currency": order["currency"], "anchorDay": anchor, "pgMode": order.get("pgMode"),
                "currentPeriodStart": current.get("currentPeriodStart") if extend else kst_midnight(start_day),
                "currentPeriodEnd": kst_midnight(next_day), "lastPaymentId": tid, "updatedAt": now,
                "autoRenew": order["mode"] == "recurring", "cancelAtPeriodEnd": False,
                "nextChargeAt": kst_midnight(next_day) if order["mode"] == "recurring" else None,
                "periodIndex": 1 if order["mode"] == "recurring" else current.get("periodIndex", 0),
                "renewalInFlight": None, "renewalFailed": False}
            if order["mode"] == "recurring":
                sub_doc.update(subscriptionId=order["subscriptionId"], consent=order.get("consent"),
                               startedAt=now)
            tx.set(sub_ref, sub_doc)
            if billing:
                tx.set(key_ref, {**billing, "uid": uid, "subscriptionId": order.get("subscriptionId"),
                                 "pgMode": order.get("pgMode"), "createdAt": now})
            tx.update(order_ref, {"status": "paid", "tid": tid, "paidAt": now, "updatedAt": now,
                                  "periodStart": kst_midnight(start_day), "periodEnd": kst_midnight(next_day)})
            return kst_midnight(next_day)
        end = run(self.db.transaction())
        self.members.write_entitlement(uid)
        return end

    # recurring ----------------------------------------------------------------------------------
    def billing_key(self, uid):
        snap = self.db.collection("billingKeys").document(uid).get()
        return snap.to_dict() if snap.exists else None

    def delete_billing_key(self, uid):
        self.db.collection("billingKeys").document(uid).delete()

    def due(self, now, limit):
        return [d.id for d in self.db.collection("subscriptions")
                .where(filter=self.members._eq("autoRenew", True))
                .where(filter=_field_filter("nextChargeAt", "<=", now)).limit(limit).stream()]

    def claim_renewal(self, uid, now):
        """Creates the renewal order for the next period exactly once. Returns (oid, order) or None."""
        sub_ref = self.db.collection("subscriptions").document(uid)
        user_ref = self.db.collection("users").document(uid)

        @self.fs.transactional
        def run(tx):
            sub = sub_ref.get(transaction=tx)
            s = sub.to_dict() if sub.exists else None
            user = user_ref.get(transaction=tx)
            if (not s or s.get("mode") != "recurring" or not s.get("autoRenew") or s.get("status") != "active"
                    or not isinstance(s.get("nextChargeAt"), datetime) or s["nextChargeAt"] > now
                    or s.get("renewalInFlight")):
                return None
            if not user.exists or (user.to_dict() or {}).get("status") not in (None, "active"):
                tx.update(sub_ref, {"autoRenew": False, "nextChargeAt": None, "status": "closed", "updatedAt": now})
                return None
            index = int(s.get("periodIndex", 1)) + 1
            oid = f"{s['subscriptionId']}_{index}"
            order_ref = self._orders().document(oid)
            if order_ref.get(transaction=tx).exists:
                return None
            start_day = kst_date(s["currentPeriodEnd"])
            start_day, last_day, next_day = period(start_day, s["cycle"], s.get("anchorDay"))
            order = {"uid": uid, "kind": "renewal", "planCode": s["planCode"], "planName": s.get("planName"),
                     "cycle": s["cycle"], "mode": "recurring", "amount": s["amount"], "currency": s["currency"],
                     "status": "confirming", "pgMode": s.get("pgMode"), "subscriptionId": s["subscriptionId"],
                     "periodIndex": index, "periodStart": kst_midnight(start_day),
                     "periodEnd": kst_midnight(next_day), "createdAt": now, "updatedAt": now}
            tx.create(order_ref, order)
            tx.update(sub_ref, {"renewalInFlight": oid, "updatedAt": now})
            return oid, order
        return run(self.db.transaction())

    def record_renewal(self, oid, order, tid, now):
        uid = order["uid"]
        sub_ref = self.db.collection("subscriptions").document(uid)

        @self.fs.transactional
        def run(tx):
            s = sub_ref.get(transaction=tx).to_dict() or {}
            tx.create(self.db.collection("payments").document(tid), {
                "uid": uid, "orderId": oid, "tid": tid, "amount": order["amount"], "currency": order["currency"],
                "status": "paid", "planCode": order["planCode"], "cycle": order["cycle"], "mode": "recurring",
                "kind": "renewal", "payMethod": "billing", "pg": "welcomepayments", "pgMode": order.get("pgMode"),
                "paidAt": now, "createdAt": now})
            still = bool(s.get("autoRenew"))
            tx.update(sub_ref, {"currentPeriodEnd": order["periodEnd"], "periodIndex": order["periodIndex"],
                                "lastPaymentId": tid, "renewalInFlight": None, "updatedAt": now,
                                "nextChargeAt": order["periodEnd"] if still else None})
            tx.update(self._orders().document(oid), {"status": "paid", "tid": tid, "paidAt": now, "updatedAt": now})
            return still
        still = run(self.db.transaction())
        self.members.write_entitlement(uid)
        return still

    def renewal_failed(self, oid, uid, status, reason, now):
        """No paid period is added. Auto-renew stops; the member keeps the already paid days."""
        sub_ref = self.db.collection("subscriptions").document(uid)

        @self.fs.transactional
        def run(tx):
            tx.update(self._orders().document(oid), {"status": status, "reason": reason, "updatedAt": now})
            if status == "failed":
                tx.update(sub_ref, {"renewalInFlight": None, "autoRenew": False, "nextChargeAt": None,
                                    "renewalFailed": True, "updatedAt": now})
        run(self.db.transaction())

    def cancel(self, uid, now):
        """Stops future charges. Returns the subscription after the change (or None)."""
        sub_ref = self.db.collection("subscriptions").document(uid)

        @self.fs.transactional
        def run(tx):
            snap = sub_ref.get(transaction=tx)
            s = snap.to_dict() if snap.exists else None
            if not s or s.get("mode") != "recurring":
                return s
            if s.get("autoRenew"):
                tx.update(sub_ref, {"autoRenew": False, "cancelAtPeriodEnd": True, "nextChargeAt": None,
                                    "canceledAt": now, "updatedAt": now})
                s = {**s, "autoRenew": False, "cancelAtPeriodEnd": True, "nextChargeAt": None}
            return s
        return run(self.db.transaction())

    def history(self, uid, limit, cursor=None):
        query = (self._orders().where(filter=self.members._eq("uid", uid))
                 .order_by("createdAt", direction=self.fs.Query.DESCENDING))
        if cursor:
            snap = self._orders().document(cursor).get()
            if not snap.exists or (snap.to_dict() or {}).get("uid") != uid:
                raise KeyError
            query = query.start_after(snap)
        rows, last = [], None
        for doc in query.limit(limit * 3 + 1).stream():
            last = doc.id
            d = doc.to_dict() or {}
            if d.get("status") in ("pending", "expired"):
                continue
            rows.append((doc.id, d))
            if len(rows) == limit:
                break
        more = len(rows) == limit and last is not None
        return rows, (rows[-1][0] if more else None)


# -- views ------------------------------------------------------------------------------------------
def order_view(oid, d):
    status = PUBLIC_STATUS.get(d.get("status"), "pending")
    start, end = d.get("periodStart"), d.get("periodEnd")
    view = {"order_id": oid, "status": status, "plan_code": d.get("planCode"), "name": d.get("planName"),
            "cycle": d.get("cycle"), "mode": d.get("mode"), "kind": d.get("kind", "pass"),
            "amount": d.get("amount"), "currency": d.get("currency", "KRW"),
            "paid_at": d["paidAt"].isoformat() if isinstance(d.get("paidAt"), datetime) else None,
            "start": iso_day(kst_date(start)), "end": iso_day(kst_date(end) - timedelta(days=1)) if end else None,
            "next": iso_day(kst_date(end)) if end and d.get("mode") == "recurring" else None,
            "reason": REASONS.get(d.get("reason")) if status in ("failed", "cancelled", "confirming") else None}
    if status == "confirming":
        # A failed approval attempt is not proof that the subsequent cancellation succeeded.
        view["reason"] = REASONS["reconciliation" if d.get("needsReconciliation") else "unconfirmed"]
    return view


def subscription_view(s, now):
    if not s or s.get("status") not in ("active", "past_due"):
        return None
    end = s.get("currentPeriodEnd")
    if not isinstance(end, datetime) or end <= now:
        return None
    recurring = s.get("mode") == "recurring"
    cancelled = recurring and not s.get("autoRenew")
    return {"plan_code": s.get("planCode"), "name": s.get("planName"), "mode": s.get("mode"),
            "cycle": s.get("cycle"), "status": "cancel_scheduled" if cancelled else "active",
            "start": iso_day(kst_date(s.get("currentPeriodStart"))), "end": iso_day(kst_date(end) - timedelta(days=1)),
            "next": iso_day(kst_date(s["nextChargeAt"])) if recurring and s.get("autoRenew") and s.get("nextChargeAt") else None,
            "amount": s.get("amount"), "currency": s.get("currency", "KRW"), "cancelled": bool(cancelled),
            "renewal_failed": bool(s.get("renewalFailed")), "test": s.get("pgMode") == "test"}


# -- routes -----------------------------------------------------------------------------------------
def add_routes(router, ctx, config: PaymentConfig):
    router.hwt_payments = config.mode

    def store():
        backend = ctx.backend()
        from firebase_admin import firestore
        return PaymentStore(backend._db, firestore, backend.members)

    def enabled():
        if not config.enabled:
            raise HTTPException(404, "결제를 사용할 수 없습니다.")

    def back(oid, result):
        query = f"payment={oid}&result={result}" if oid else f"result={result}"
        return RedirectResponse(f"{RESULT_PAGE}?{query}", status_code=303)

    async def in_thread(fn, *args):
        import asyncio
        return await asyncio.get_running_loop().run_in_executor(None, fn, *args)

    # ---- orders -------------------------------------------------------------------------------
    @router.post("/api/payments/orders", summary="결제 주문 생성 (금액은 서버가 요금제에서 결정)")
    async def create_order(req: OrderRequest, request: Request, token=Depends(ctx.claims)):
        enabled()
        from web_starter.config import request_site
        site = request_site(request.headers, config.origin, config.sites or (config.origin,))
        return await in_thread(make_order, req, token["uid"], site)

    def make_order(req, uid, site=None):
        s = store()
        if req.mode == "recurring" and not config.recurring_enabled:
            raise HTTPException(501, "정기결제는 아직 사용할 수 없습니다.")
        plan = s.plan(req.plan_code)
        prices = (plan or {}).get("prices") or {}
        amount = prices.get(req.cycle)
        if (not plan or not plan.get("active") or not isinstance(amount, int) or isinstance(amount, bool)
                or amount <= 0):
            raise HTTPException(409, "선택한 요금제를 결제할 수 없습니다.")
        if config.mode == "live" and (plan.get("example") or not plan.get("taxType")):
            return conflict("price_not_final", "요금제 가격이 아직 확정되지 않아 결제할 수 없습니다.")
        if req.expected_amount != amount:
            return conflict("price_changed", "가격이 변경되었습니다. 새 금액을 확인한 뒤 다시 결제해 주세요.", amount=amount)
        consent = None
        if req.mode == "recurring":
            c = req.auto_renew_consent
            if c is None:
                raise HTTPException(422, "자동 결제 동의가 필요합니다.")
            if c.amount != amount or c.cycle != req.cycle or c.notice_version != config.notice_version:
                return conflict("consent_mismatch", "동의한 결제 조건이 현재 조건과 다릅니다. 다시 확인해 주세요.",
                                amount=amount, notice_version=config.notice_version)
            consent = {"agreed": True, "amount": c.amount, "cycle": c.cycle, "noticeVersion": c.notice_version,
                       "recordedAt": datetime.now(timezone.utc)}
        now = datetime.now(timezone.utc)
        current = s.subscription(uid)
        live_sub = subscription_view(current, now) if current and current.get("pgMode") == config.mode else None
        if live_sub:
            if live_sub["mode"] == "recurring" and not live_sub["cancelled"]:
                return conflict("already_subscribed", "이미 자동 갱신 구독 중입니다. 플랜 변경은 해지 후 남은 기간이 끝난 뒤 가능합니다.")
            if live_sub["plan_code"] != req.plan_code or req.mode == "recurring" or live_sub["mode"] == "recurring":
                return conflict("plan_active", f"{live_sub['end']}까지 이용 중인 플랜이 있습니다. 같은 플랜 이용권만 연장할 수 있습니다.",
                                end=live_sub["end"])
        user = s.user(uid) or {}
        timestamp = ms_timestamp()
        mid = config.billing_mid if req.mode == "recurring" else config.mid
        oid = f"{mid}_{timestamp}{secrets.token_hex(3)}"
        name = plan.get("name") or req.plan_code
        kind = "billing_setup" if req.mode == "recurring" else "pass"
        goodname = f"FactAi {name} {CYCLE_LABEL[req.cycle]} " + ("자동결제" if req.mode == "recurring" else "이용권")
        data = {"uid": uid, "kind": kind, "planCode": req.plan_code, "planName": name, "cycle": req.cycle,
                "mode": req.mode, "amount": amount, "currency": "KRW", "taxType": plan.get("taxType"),
                "priceVersion": plan.get("version", 0), "noticeVersion": config.notice_version,
                "status": "pending", "pgMode": config.mode, "goodname": goodname, "consent": consent,
                "idempotencyKey": req.idempotency_key}
        if req.mode == "recurring":
            data["subscriptionId"] = "sub" + secrets.token_hex(10)
        oid, order, created = s.create_order(uid, req.idempotency_key, oid, data)
        same = (order.get("planCode"), order.get("cycle"), order.get("mode"), order.get("amount")) == \
               (req.plan_code, req.cycle, req.mode, amount)
        if not same:
            return conflict("idempotency_conflict", "같은 결제 요청 키로 다른 주문이 이미 있습니다.")
        today = kst_date(now)
        start, last, nxt = period(today, req.cycle)
        body = {"order_id": oid, "status": PUBLIC_STATUS.get(order["status"], "pending"), "amount": amount,
                "currency": "KRW", "mode": req.mode, "plan_code": req.plan_code, "name": name, "cycle": req.cycle,
                "start": iso_day(start), "end": iso_day(last), "next": iso_day(nxt) if req.mode == "recurring" else None,
                "notice_version": config.notice_version, "test": config.mode == "test", "pg": None}
        if order["status"] == "pending":
            body["pg"] = pg_fields(oid, order, user.get("displayName") or "FactAi 회원", site or config.origin)
        return body

    def pg_fields(oid, order, buyer, origin):
        """origin: the user-site domain the member is on, so the PG returns them there (same login)."""
        buyer = buyer[:15]
        amount = str(order["amount"])
        recurring = order["mode"] == "recurring"
        mid = config.billing_mid if recurring else config.mid
        mkey = config.mkey(billing=recurring)
        ts = ms_timestamp()
        mobile = {
            "action": f"https://{config.host('mobile')}/smart/wcard/", "accept_charset": "EUC-KR",
            "form": {"P_MID": mid, "P_OID": oid, "P_AMT": amount, "P_UNAME": buyer, "P_GOODS": order["goodname"],
                     "P_NEXT_URL": f"{origin}/api/payments/welcome/mobile-return", "P_NOTI": oid,
                     "P_TIMESTAMP": ts, "P_CHARSET": "utf8",
                     "P_SIGNATURE": ordered_signature([("mkey", mkey), ("P_AMT", amount), ("P_OID", oid), ("P_TIMESTAMP", ts)]),
                     "P_RESERVED": ("card_bill=Y&" if recurring else "") + "twotrs_isp=Y&",
                     **({"P_OFFER_PERIOD": "M2" if order["cycle"] == "monthly" else "Y2"} if recurring else {})}}
        out = {"provider": "welcomepayments", "env": config.mode, "mobile": mobile, "pc": None}
        if not recurring:   # the PC window has no card billing-key option in the PC manual
            out["pc"] = {
                "script_url": f"https://{config.host('std')}/stdjs/INIStdPay.js",
                "close_script_url": f"https://{config.host('std')}/stdjs/INIStdPay_close.js",
                "form": {"version": "1.0", "mid": mid, "oid": oid, "goodname": order["goodname"], "price": amount,
                         "currency": "WON", "buyername": buyer, "buyertel": BUYER_TEL_PLACEHOLDER, "timestamp": ts,
                         "mKey": mkey, "signature": signature({"mKey": mkey, "oid": oid, "price": amount, "timestamp": ts}),
                         "returnUrl": f"{origin}/api/payments/welcome/return",
                         "closeUrl": f"{origin}/payments/close.html", "gopaymethod": "Card",
                         "acceptmethod": "", "payViewType": "overlay", "charset": "UTF-8"}}
        return out

    @router.get("/api/payments/orders/{oid}", summary="결제 주문 상태 (본인만, 서버가 검증한 상태)")
    async def get_order(oid: str = Path(pattern=ORDER_PATTERN), token=Depends(ctx.claims)):
        enabled()
        data = await in_thread(lambda: store().order(oid))
        if not data or data.get("uid") != token["uid"]:
            raise HTTPException(404, "주문을 찾을 수 없습니다.")
        return order_view(oid, data)

    @router.get("/api/payments/history", summary="내 결제 내역 (최신순, 배열. 다음 페이지는 X-Next-Cursor)")
    async def history(response: Response, limit: int = Query(default=20, ge=1, le=50),
                      cursor: Optional[str] = Query(default=None, pattern=ORDER_PATTERN), token=Depends(ctx.claims)):
        enabled()
        try:
            rows, nxt = await in_thread(lambda: store().history(token["uid"], limit, cursor))
        except KeyError:
            raise HTTPException(404, "목록 위치를 찾을 수 없습니다.") from None
        if nxt:
            response.headers["X-Next-Cursor"] = nxt
        out = []
        for oid, d in rows:
            v = order_view(oid, d)
            out.append({**v, "date": iso_day(kst_date(d.get("paidAt") or d.get("createdAt"))),
                        "start": v["start"] or iso_day(kst_date(d.get("createdAt"))),
                        "kind": {"pass": "pass", "billing_setup": "first", "renewal": "renewal"}.get(d.get("kind"), "pass")})
        return out

    @router.get("/api/payments/subscription", summary="현재 구매 플랜 (없으면 null)")
    async def get_subscription(token=Depends(ctx.claims)):
        enabled()
        s = await in_thread(lambda: store().subscription(token["uid"]))
        if s and s.get("pgMode") != config.mode:
            return None
        return subscription_view(s, datetime.now(timezone.utc))

    @router.post("/api/payments/subscription/cancel", summary="자동 갱신 해지 (남은 기간은 이용)")
    async def cancel(req: EmptyRequest, token=Depends(ctx.claims)):
        enabled()
        uid = token["uid"]
        now = datetime.now(timezone.utc)
        s = await in_thread(lambda: store().cancel(uid, now))
        view = subscription_view(s, now) if s and s.get("pgMode") == config.mode else None
        if not view or view["mode"] != "recurring":
            raise HTTPException(409, "해지할 자동 갱신 구독이 없습니다.")
        if not s.get("renewalInFlight"):
            await in_thread(release_billing_key, uid)
        return {"cancelled": True, "end": view["end"], "next": None, "next_amount": None,
                "renewal_in_progress": bool(s.get("renewalInFlight"))}

    def release_billing_key(uid):
        """Delete the billing key at the PG and here. Best effort at the PG; always removed here."""
        s = store()
        rec = s.billing_key(uid)
        if not rec:
            return
        try:
            billkey = decrypt_billkey(config.billkey_key, rec["sealed"])
            ts = api_timestamp()
            result = post_form(f"https://{config.host('api')}/billing/billkey/delete", {
                "mid": config.billing_mid, "billkey": billkey, "timestamp": ts,
                "signature": ordered_signature([("mid", config.billing_mid), ("mkey", config.mkey(True)), ("timestamp", ts)])})
            if str(result.get("ResultCode")) != "00":
                log_failure("billkey_delete", "result_" + code_of(result.get("ResultCode")))
        except Exception as error:
            log_failure("billkey_delete", type(error).__name__)
        s.delete_billing_key(uid)

    router.hwt_release_billing = release_billing_key
    ctx.release_billing = release_billing_key       # used by account deletion (members.delete_account)

    # ---- PC return --------------------------------------------------------------------------------
    @router.post("/api/payments/welcome/return", summary="웰컴페이먼츠 PC 인증 결과 수신 (PG 전용)",
                 status_code=303, response_class=RedirectResponse)
    async def welcome_return(request: Request):
        enabled()
        form = await read_form(request)
        oid = form.get("orderNumber", "")
        if not re.match(ORDER_PATTERN, oid):
            log_failure("return", "bad_order_number")
            return back("", "failed")
        return await in_thread(complete_pc, oid, form)

    async def read_form(request):
        try:
            raw = (await request.body()).decode("utf-8")
        except UnicodeDecodeError:
            raw = ""
        if request.method == "GET":
            raw = request.url.query
        return {k: v[0] for k, v in parse_qs(raw, keep_blank_values=True).items()}

    def precheck(s, oid, ok, mid_ok, urls):
        order = s.order(oid)
        if not order:
            log_failure("return", "unknown_order")
            return None, back("", "failed")
        if order.get("status") in ("paid", "confirming", "failed", "cancelled", "expired"):
            return None, back(oid, PUBLIC_STATUS[order["status"]])            # repeated or late delivery
        if not ok:
            s.mark(oid, "failed", "pg_declined")
            return None, back(oid, "failed")
        if not mid_ok or not all(pg_url(u) for u in urls):
            log_failure("return", "untrusted_result")
            return None, back(oid, "failed")
        created = order.get("createdAt")
        if isinstance(created, datetime) and datetime.now(timezone.utc) - created > APPROVAL_WINDOW:
            s.mark(oid, "expired", "expired")
            return None, back(oid, "failed")
        claimed = s.claim(oid)
        if claimed is None:
            return None, back(oid, "confirming")
        return claimed, None

    def complete_pc(oid, form):
        s = store()
        order, early = precheck(s, oid, form.get("resultCode") == "0000", form.get("mid") == config.mid,
                                (form.get("authUrl"), form.get("netCancelUrl")))
        if early:
            return early
        ts = ms_timestamp()
        auth_map = {"mid": config.mid, "authToken": form.get("authToken", ""), "price": str(order["amount"]),
                    "timestamp": ts, "signature": signature({"authToken": form.get("authToken", ""), "timestamp": ts}),
                    "charset": "UTF-8", "format": "JSON"}
        try:
            result = post_form(form["authUrl"], auth_map)
        except PaymentError as error:
            log_failure("approve", error.args[0])
            return undo(s, oid, "approval_unreachable", lambda: net_cancel(form["netCancelUrl"], auth_map))
        if str(result.get("resultCode")) != "0000":
            s.mark(oid, "failed", "pg_declined", pgCode=code_of(result.get("resultCode")))
            return back(oid, "failed")
        expected = auth_signature(config.mid, ts, result.get("MOID", ""), result.get("TotPrice", ""))
        tid = result.get("tid")
        valid = (result.get("MOID") == oid and str(result.get("TotPrice")) == str(order["amount"])
                 and result.get("authSignature") == expected and isinstance(tid, str)
                 and re.match(r"^[A-Za-z0-9_-]{1,64}$", tid))
        if not valid:
            log_failure("approve", "verification_failed")
            return undo(s, oid, "verification_failed", lambda: net_cancel(form["netCancelUrl"], auth_map))
        try:
            s.record_paid(oid, order, tid, result.get("payMethod"), datetime.now(timezone.utc))
        except Exception as error:
            log_failure("record", type(error).__name__)
            return undo(s, oid, "record_failed", lambda: net_cancel(form["netCancelUrl"], auth_map))
        return back(oid, "paid")

    def undo(s, oid, reason, cancel_call):
        """Documented cancel after an approval that cannot be kept. Unknown outcome stays confirming."""
        cancelled = cancel_call()
        try:
            s.mark(oid, "cancelled" if cancelled else "confirming", reason, needsReconciliation=not cancelled)
        except Exception as error:
            log_failure("mark", type(error).__name__)
        return back(oid, "failed" if cancelled else "confirming")

    def net_cancel(url, auth_map):
        try:
            result = post_form(url, auth_map)
        except PaymentError as error:
            log_failure("net_cancel", error.args[0])
            return False
        ok = str(result.get("resultCode")) == "0000"
        if not ok:
            log_failure("net_cancel", "result_" + code_of(result.get("resultCode")))
        return ok

    def payapi_cancel(tid, amount, mobile_auth=False, billing=False):
        mid = config.billing_mid if billing else config.mid
        ts = api_timestamp()
        data = {"payType": "card", "mid": mid, "tid": tid, "price": str(amount), "currency": "WON", "timestamp": ts,
                "signature": ordered_signature([("mid", mid), ("mkey", config.mkey(billing)), ("timestamp", ts)])}
        if mobile_auth:
            data["cancelType"] = "C"
        try:
            result = post_form(f"https://{config.host('api')}/cancel/cancel", data)
        except PaymentError as error:
            log_failure("cancel", error.args[0])
            return False
        ok = str(result.get("ResultCode")) == "00"
        if not ok:
            log_failure("cancel", "result_" + code_of(result.get("ResultCode")))
        return ok

    # ---- mobile return (one-time on mobile + billing-key issuance) -------------------------------
    @router.get("/api/payments/welcome/mobile-return", status_code=303, response_class=RedirectResponse,
                summary="웰컴페이먼츠 모바일 인증 결과 수신 (PG 전용, GET)")
    async def mobile_return_get(request: Request):
        return await mobile_return(request)

    @router.post("/api/payments/welcome/mobile-return", status_code=303, response_class=RedirectResponse,
                 summary="웰컴페이먼츠 모바일 인증 결과 수신 (PG 전용, POST)")
    async def mobile_return(request: Request):
        enabled()
        form = await read_form(request)
        # The auth result carries P_STATUS, P_TID, P_REQ_URL, P_AMT and P_NOTI (echoed as sent: the order id).
        oid = form.get("P_NOTI") or form.get("P_OID", "")
        if not re.match(ORDER_PATTERN, oid):
            log_failure("mobile_return", "bad_order_number")
            return back("", "failed")
        return await in_thread(complete_mobile, oid, form)

    def complete_mobile(oid, form):
        s = store()
        peek = s.order(oid) or {}
        billing = peek.get("mode") == "recurring"
        mid = config.billing_mid if billing else config.mid
        status = form.get("P_STATUS", "")
        order, early = precheck(s, oid, status == "00", form.get("P_MID", mid) == mid, (form.get("P_REQ_URL"),))
        if early:
            return early
        auth_tid = form.get("P_TID", "")
        try:
            result = post_nvp(form["P_REQ_URL"], {"P_TID": auth_tid, "P_MID": mid})
        except PaymentError as error:
            log_failure("mobile_approve", error.args[0])
            return undo(s, oid, "approval_unreachable",
                        lambda: payapi_cancel(auth_tid, order["amount"], mobile_auth=True, billing=billing))
        if result.get("P_STATUS") != "00":
            s.mark(oid, "failed", "billing_key_failed" if billing else "pg_declined",
                   pgCode=code_of(result.get("P_STATUS")))
            return back(oid, "failed")
        tid = result.get("P_TID", "")
        same = (result.get("P_OID") == oid and result.get("P_MID") == mid
                and re.match(r"^[A-Za-z0-9_-]{1,64}$", tid or ""))
        if billing:
            billkey = result.get("P_CARD_BILLKEY", "")
            if not same or result.get("P_TYPE") != "BILL" or not re.match(r"^[A-Za-z0-9+/=_-]{8,64}$", billkey):
                log_failure("billkey", "verification_failed")
                s.mark(oid, "failed", "billing_key_failed", needsReconciliation=result.get("P_TYPE") != "BILL")
                return back(oid, "failed")
            return first_charge(s, oid, order, billkey)
        if not same or str(result.get("P_AMT")) != str(order["amount"]):
            log_failure("mobile_approve", "verification_failed")
            return undo(s, oid, "verification_failed", lambda: payapi_cancel(tid or auth_tid, order["amount"]))
        try:
            s.record_paid(oid, order, tid, result.get("P_TYPE"), datetime.now(timezone.utc))
        except Exception as error:
            log_failure("record", type(error).__name__)
            return undo(s, oid, "record_failed", lambda: payapi_cancel(tid, order["amount"]))
        return back(oid, "paid")

    def billpay(oid, order, billkey, buyer="FactAi 회원"):
        """One PAYAPI billing charge. Returns ("paid", tid) | ("failed", code) | ("unknown", code)."""
        ts = api_timestamp()
        price = str(order["amount"])
        data = {"mid": config.billing_mid, "oid": oid, "goodsName": f"FactAi {order.get('planName') or order['planCode']}",
                "price": price, "buyerName": buyer[:15], "billkey": billkey, "timestamp": ts,
                "signature": ordered_signature([("mid", config.billing_mid), ("mkey", config.mkey(True)), ("oid", oid),
                                                ("price", price), ("timestamp", ts)])}
        try:
            result = post_form(f"https://{config.host('api')}/billing/billpay", data)
        except PaymentError as error:
            return "unknown", error.args[0]
        code = str(result.get("ResultCode"))
        tid = result.get("tid")
        if code != "00":
            return "failed", code_of(code)
        if str(result.get("Price")) != price or not isinstance(tid, str) or not re.match(r"^[A-Za-z0-9_-]{1,64}$", tid):
            return "mismatch", tid if isinstance(tid, str) else ""
        return "paid", tid

    def first_charge(s, oid, order, billkey):
        sealed = {"sealed": encrypt_billkey(config.billkey_key, billkey)}
        outcome, value = billpay(f"{oid}_1", order, billkey)
        if outcome == "failed":
            s.mark(oid, "failed", "first_charge_failed", pgCode=value)
            delete_issued_key(billkey)
            return back(oid, "failed")
        if outcome == "unknown":
            log_failure("first_charge", value)
            s.mark(oid, "confirming", "unconfirmed", needsReconciliation=True, chargeOid=f"{oid}_1")
            return back(oid, "confirming")
        if outcome == "mismatch":
            log_failure("first_charge", "verification_failed")
            cancelled = bool(value) and payapi_cancel(value, order["amount"], billing=True)
            s.mark(oid, "cancelled" if cancelled else "confirming", "verification_failed",
                   needsReconciliation=not cancelled)
            delete_issued_key(billkey)
            return back(oid, "failed" if cancelled else "confirming")
        try:
            s.record_paid(oid, order, value, "billing", datetime.now(timezone.utc), billing=sealed)
        except Exception as error:
            log_failure("record", type(error).__name__)
            cancelled = payapi_cancel(value, order["amount"], billing=True)
            s.mark(oid, "cancelled" if cancelled else "confirming", "record_failed", needsReconciliation=not cancelled)
            delete_issued_key(billkey)
            return back(oid, "failed" if cancelled else "confirming")
        return back(oid, "paid")

    def delete_issued_key(billkey):
        ts = api_timestamp()
        try:
            post_form(f"https://{config.host('api')}/billing/billkey/delete", {
                "mid": config.billing_mid, "billkey": billkey, "timestamp": ts,
                "signature": ordered_signature([("mid", config.billing_mid), ("mkey", config.mkey(True)), ("timestamp", ts)])})
        except PaymentError as error:
            log_failure("billkey_delete", error.args[0])

    # ---- renewals (Cloud Scheduler) ------------------------------------------------------------
    def scheduler(request: Request):
        if not (config.recurring_enabled and config.job_audience and config.scheduler_email):
            raise HTTPException(404, "갱신 작업을 사용할 수 없습니다.")
        scheme, _, token = request.headers.get("authorization", "").partition(" ")
        if scheme.lower() != "bearer" or not token:
            raise HTTPException(401, "인증이 필요합니다.")
        try:
            claims = verify_oidc(token, config.job_audience)
        except Exception:
            raise HTTPException(401, "인증이 필요합니다.") from None
        if claims.get("email") != config.scheduler_email or not claims.get("email_verified"):
            raise HTTPException(403, "허용되지 않은 호출입니다.")
        return claims

    @router.post("/api/payments/jobs/renew", summary="자동 갱신 청구 (Cloud Scheduler 전용, OIDC)")
    async def renew_job(req: EmptyRequest, _=Depends(scheduler)):
        return await in_thread(run_renewals, datetime.now(timezone.utc), 50)

    def run_renewals(now, limit):
        s = store()
        summary = {"due": 0, "paid": 0, "failed": 0, "unconfirmed": 0, "skipped": 0}
        for uid in s.due(now, limit):
            summary["due"] += 1
            claimed = s.claim_renewal(uid, now)
            if not claimed:
                summary["skipped"] += 1
                continue
            oid, order = claimed
            rec = s.billing_key(uid)
            if not rec:
                s.renewal_failed(oid, uid, "failed", "renewal_failed", now)
                summary["failed"] += 1
                continue
            outcome, value = billpay(oid, order, decrypt_billkey(config.billkey_key, rec["sealed"]))
            if outcome == "paid":
                try:
                    still = s.record_renewal(oid, order, value, now)
                except Exception as error:
                    log_failure("renewal_record", type(error).__name__)
                    cancelled = payapi_cancel(value, order["amount"], billing=True)
                    s.renewal_failed(oid, uid, "failed" if cancelled else "confirming", "record_failed", now)
                    summary["unconfirmed" if not cancelled else "failed"] += 1
                    continue
                summary["paid"] += 1
                if not still:
                    release_billing_key(uid)        # cancelled while this charge was in flight
            elif outcome == "failed":
                log_failure("renewal", "result_" + value)
                s.renewal_failed(oid, uid, "failed", "renewal_failed", now)
                summary["failed"] += 1
            else:                                  # unknown or mismatch: never re-charge automatically
                log_failure("renewal", outcome)
                s.renewal_failed(oid, uid, "confirming", "unconfirmed", now)
                summary["unconfirmed"] += 1
        return summary

    router.hwt_run_renewals = run_renewals


def _field_filter(field, op, value):
    from google.cloud.firestore_v1.base_query import FieldFilter
    return FieldFilter(field, op, value)


def verify_oidc(token, audience):
    from google.auth.transport import requests as google_requests
    from google.oauth2 import id_token
    return id_token.verify_oauth2_token(token, google_requests.Request(), audience=audience)
