"""One-time plan payments through Welcome Payments (웰컴페이먼츠) web standard checkout.

Flow (PC Web manual v1.10.16, Python sample):
  1. POST /api/payments/orders {plan_code, cycle, mode:"one_time"} (member)
     The server fixes the amount from Firestore plans, stores paymentOrders/{oid}
     and returns the checkout form fields with the SHA-256 signature and mKey.
     The sign key never leaves the server.
  2. The browser opens the PG window (INIStdPay.pay); the card is entered only there.
  3. The PG posts the authentication result (form-urlencoded, cross-site) to
     POST /api/payments/welcome/return. The server calls the PG approval API
     (authUrl, which must be a paywelcome.co.kr HTTPS address) with price and a
     fresh signature, checks resultCode, MOID, TotPrice and authSignature, then
     records payments/{tid} and the plan period in subscriptions/{uid}. If
     anything fails after approval it calls the PG net-cancel API, so no member
     is charged without the plan. The browser is sent (303) to the billing page.
  4. GET /api/payments/orders/{oid} lets the page show the server's final state.

Off unless HWT_PAYMENTS=test|live. test uses the PG test servers and, unless
overridden, the public test MID from the manual (welcometst). live requires
WELCOME_MID and WELCOME_SIGN_KEY (Secret Manager). Recurring billing is a
separate contract and MID and is not implemented here (501).
No card data, auth tokens or sign keys are stored or logged.
"""
from __future__ import annotations

import calendar
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
import re
import secrets
import sys
import time
from typing import Literal
from urllib.error import URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request as UrlRequest, urlopen

from fastapi import Depends, HTTPException, Path, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict

# Public test credentials printed in the Welcome Payments manuals and samples.
TEST_MID = "welcometst"
TEST_SIGN_KEY = "QjZXWDZDRmxYUXJPYnMvelEvSjJ5QT09"
HOSTS = {"test": "tstdpay.paywelcome.co.kr", "live": "stdpay.paywelcome.co.kr"}
PG_HOST_SUFFIX = ".paywelcome.co.kr"
DEFAULT_ORIGIN = "https://factaiwrite.web.app"
RESULT_PAGE = "/pages/billing/#billing"
ORDER_PATTERN = r"^[A-Za-z0-9_]{1,40}$"
HTTP_TIMEOUT = 15.0
APPROVAL_WINDOW = timedelta(minutes=30)   # PG requires approval within 5 min of auth; orders older than this are stale
CYCLE_LABEL = {"monthly": "1개월", "yearly": "1년"}
BUYER_TEL_PLACEHOLDER = "010-0000-0000"    # required by the PG form; the service does not collect phone numbers


@dataclass(frozen=True)
class PaymentConfig:
    mode: str                 # off | test | live
    mid: str
    sign_key: str
    origin: str

    @classmethod
    def from_env(cls, environ=None):
        environ = os.environ if environ is None else environ
        mode = environ.get("HWT_PAYMENTS", "off").strip().lower()
        if mode not in ("off", "test", "live"):
            raise ValueError("HWT_PAYMENTS must be off, test or live")
        mid = environ.get("WELCOME_MID", "").strip()
        key = environ.get("WELCOME_SIGN_KEY", "").strip()
        if mode == "test" and not (mid and key):
            mid, key = TEST_MID, TEST_SIGN_KEY
        if mode == "live" and not (mid and key):
            mode = "off"       # never fall back to test credentials in live mode
        origin = environ.get("HWT_PUBLIC_ORIGIN", DEFAULT_ORIGIN).strip().rstrip("/") or DEFAULT_ORIGIN
        return cls(mode=mode, mid=mid, sign_key=key, origin=origin)

    def __repr__(self):  # never print the sign key
        return f"PaymentConfig(mode={self.mode!r}, mid={self.mid!r})"

    @property
    def enabled(self):
        return self.mode in ("test", "live")

    @property
    def script_url(self):
        return f"https://{HOSTS[self.mode]}/stdjs/INIStdPay.js"

    @property
    def close_script_url(self):
        return f"https://{HOSTS[self.mode]}/stdjs/INIStdPay_close.js"

    @property
    def mkey(self):
        return sha256(self.sign_key)


class PaymentError(Exception):
    """args[0] is a fixed reason code; never PG free text."""


def sha256(text):
    return hashlib.sha256(text.encode()).hexdigest()


def signature(params):
    """SHA-256 of key=value pairs sorted by key, joined with & (manual 3.1.3)."""
    return sha256("&".join(f"{k}={params[k]}" for k in sorted(params)))


def auth_signature(mid, tstamp, moid, tot_price):
    """Expected authSignature of an approval result (sample PayUtils.make_signature_auth)."""
    forms = {
        "1": f"MOID={moid}&mid={mid}&tstamp={tstamp}", "2": f"MOID={moid}&tstamp={tstamp}&mid={mid}",
        "3": f"mid={mid}&MOID={moid}&tstamp={tstamp}", "4": f"mid={mid}&tstamp={tstamp}&MOID={moid}",
        "5": f"tstamp={tstamp}&mid={mid}&MOID={moid}", "6": f"tstamp={tstamp}&MOID={moid}&mid={mid}",
        "7": f"TotPrice={tot_price}&mid={mid}&tstamp={tstamp}", "8": f"TotPrice={tot_price}&tstamp={tstamp}&mid={mid}",
        "9": f"TotPrice={tot_price}&MOID={moid}&tstamp={tstamp}", "0": f"TotPrice={tot_price}&tstamp={tstamp}&MOID={moid}",
    }
    return sha256(forms[str(tstamp)[-1]])


def pg_url(url):
    """Only HTTPS addresses on the PG's own domain may be called (no SSRF through the PG form)."""
    try:
        parts = urlsplit(url or "")
    except ValueError:
        return False
    host = (parts.hostname or "").lower()
    return parts.scheme == "https" and (host == PG_HOST_SUFFIX[1:] or host.endswith(PG_HOST_SUFFIX)) \
        and not parts.username and parts.port in (None, 443)


def post_form(url, data):
    """POST form data to the PG; JSON response as dict. Raises PaymentError."""
    request = UrlRequest(url, data=urlencode(data).encode(), method="POST", headers={
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "Accept": "application/json"})
    try:
        with urlopen(request, timeout=HTTP_TIMEOUT) as response:
            body = response.read(64 * 1024)
    except (URLError, TimeoutError, OSError) as error:
        raise PaymentError("network:" + type(error).__name__) from None
    try:
        result = json.loads(body.decode("utf-8", "replace"))
    except ValueError:
        raise PaymentError("pg:not_json") from None
    if not isinstance(result, dict):
        raise PaymentError("pg:not_object")
    return result


_CODE = re.compile(r"^[A-Za-z0-9_.:+-]{1,40}$")


def log_failure(stage, reason):
    reason = reason if _CODE.match(reason or "") else "unknown"
    print(f"payment_failed stage={stage} reason={reason}", file=sys.stderr, flush=True)


def add_months(moment, months):
    """Calendar months later (31 Jan + 1 = 28/29 Feb). Accepts Firestore's datetime subclass."""
    month = moment.month - 1 + months
    year, month = moment.year + month // 12, month % 12 + 1
    day = min(moment.day, calendar.monthrange(year, month)[1])
    return datetime(year, month, day, moment.hour, moment.minute, moment.second, moment.microsecond,
                    tzinfo=moment.tzinfo or timezone.utc)


def plan_price(plan, cycle):
    prices = (plan or {}).get("prices") or {}
    amount = prices.get(cycle)
    return amount if isinstance(amount, int) and not isinstance(amount, bool) and amount > 0 else None


class OrderRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    plan_code: Literal["plus", "team"]
    cycle: Literal["monthly", "yearly"]
    mode: Literal["one_time", "recurring"]


def _iso(value):
    return value.isoformat() if hasattr(value, "isoformat") else None


def order_view(oid, data):
    return {"order_id": oid, "status": data.get("status"), "amount": data.get("amount"),
            "currency": "KRW", "plan_code": data.get("planCode"), "cycle": data.get("cycle"),
            "mode": data.get("mode"), "paid_at": _iso(data.get("paidAt")),
            "period_end": _iso(data.get("periodEnd"))}


class PaymentStore:
    """Firestore side. Kept small so tests can swap in a fake."""

    def __init__(self, db, fs, members):
        self.db, self.fs, self.members = db, fs, members

    def plan(self, code):
        return self.members.plan(code)

    def display_name(self, uid):
        return (self.db.collection("users").document(uid).get().to_dict() or {}).get("displayName") or ""

    def create_order(self, oid, data):
        self.db.collection("paymentOrders").document(oid).create(
            {**data, "createdAt": self.fs.SERVER_TIMESTAMP, "updatedAt": self.fs.SERVER_TIMESTAMP})

    def order(self, oid):
        snap = self.db.collection("paymentOrders").document(oid).get()
        return snap.to_dict() if snap.exists else None

    def claim(self, oid):
        """created -> approving exactly once; returns the order or None if already taken."""
        ref = self.db.collection("paymentOrders").document(oid)

        @self.fs.transactional
        def run(transaction):
            snap = ref.get(transaction=transaction)
            data = snap.to_dict() if snap.exists else None
            if not data or data.get("status") != "created":
                return None
            transaction.update(ref, {"status": "approving", "updatedAt": self.fs.SERVER_TIMESTAMP})
            return data
        return run(self.db.transaction())

    def mark(self, oid, status, **fields):
        self.db.collection("paymentOrders").document(oid).update(
            {"status": status, "updatedAt": self.fs.SERVER_TIMESTAMP, **fields})

    def record_paid(self, oid, order, result, now):
        """payments/{tid} + plan period, in one transaction. Returns the period end."""
        uid, tid = order["uid"], result["tid"]
        sub_ref = self.db.collection("subscriptions").document(uid)
        pay_ref = self.db.collection("payments").document(tid)
        order_ref = self.db.collection("paymentOrders").document(oid)

        @self.fs.transactional
        def run(transaction):
            sub = sub_ref.get(transaction=transaction)
            current = sub.to_dict() if sub.exists else {}
            end = current.get("currentPeriodEnd")
            start = end if (current.get("status") == "active" and current.get("planCode") == order["planCode"]
                            and isinstance(end, datetime) and end > now) else now
            period_end = add_months(start, 1 if order["cycle"] == "monthly" else 12)
            transaction.create(pay_ref, {
                "uid": uid, "orderId": oid, "tid": tid, "amount": order["amount"], "currency": "KRW",
                "status": "paid", "planCode": order["planCode"], "cycle": order["cycle"], "mode": order["mode"],
                "payMethod": str(result.get("payMethod") or "")[:20], "pg": "welcomepayments",
                "pgMode": order.get("pgMode"), "paidAt": now, "createdAt": now})
            transaction.set(sub_ref, {
                "uid": uid, "status": "active", "planCode": order["planCode"], "cycle": order["cycle"],
                "mode": "one_time", "autoRenew": False, "currentPeriodStart": start if start != now else now,
                "currentPeriodEnd": period_end, "lastPaymentId": tid, "updatedAt": now}, merge=True)
            transaction.update(order_ref, {"status": "paid", "tid": tid, "paidAt": now, "periodEnd": period_end,
                                           "updatedAt": now})
            return period_end
        period_end = run(self.db.transaction())
        self.members.write_entitlement(uid)
        return period_end

    def history(self, uid, limit=20):
        rows = (self.db.collection("payments").where(filter=self.members._eq("uid", uid))
                .order_by("createdAt", direction=self.fs.Query.DESCENDING).limit(limit).stream())
        out = []
        for doc in rows:
            d = doc.to_dict() or {}
            out.append({"payment_id": doc.id, "amount": d.get("amount"), "currency": "KRW",
                        "status": d.get("status"), "plan_code": d.get("planCode"), "cycle": d.get("cycle"),
                        "mode": d.get("mode"), "paid_at": _iso(d.get("paidAt")),
                        "refunded_amount": d.get("refundedAmount")})
        return out


def add_routes(router, ctx, config: PaymentConfig, store_factory=None):
    router.hwt_payments = config.mode

    def store():
        if store_factory is not None:
            return store_factory()
        backend = ctx.backend()
        from firebase_admin import firestore
        return PaymentStore(backend._db, firestore, backend.members)

    def enabled():
        if not config.enabled:
            raise HTTPException(404, "결제를 사용할 수 없습니다.")

    @router.post("/api/payments/orders", summary="결제 주문 생성 (금액은 서버가 요금제에서 결정)")
    def create_order(req: OrderRequest, token=Depends(ctx.claims)):
        enabled()
        if req.mode == "recurring":
            raise HTTPException(501, "정기결제는 준비 중입니다.")
        s = store()
        plan = s.plan(req.plan_code)
        amount = plan_price(plan, req.cycle)
        if not plan or not plan.get("active") or amount is None:
            raise HTTPException(409, "선택한 요금제를 결제할 수 없습니다.")
        timestamp = str(int(time.time() * 1000))
        oid = f"{config.mid}_{timestamp}{secrets.token_hex(3)}"
        goodname = f"FactAi {plan.get('name') or req.plan_code} {CYCLE_LABEL[req.cycle]} 이용권"
        s.create_order(oid, {"uid": token["uid"], "planCode": req.plan_code, "cycle": req.cycle,
                             "mode": req.mode, "amount": amount, "currency": "KRW", "status": "created",
                             "pgMode": config.mode, "goodname": goodname})
        buyer = (s.display_name(token["uid"]) or "FactAi 회원")[:15]
        form = {
            "version": "1.0", "mid": config.mid, "oid": oid, "goodname": goodname, "price": str(amount),
            "currency": "WON", "buyername": buyer, "buyertel": BUYER_TEL_PLACEHOLDER,
            "timestamp": timestamp, "mKey": config.mkey,
            "signature": signature({"mKey": config.mkey, "oid": oid, "price": str(amount), "timestamp": timestamp}),
            "returnUrl": f"{config.origin}/api/payments/welcome/return",
            "closeUrl": f"{config.origin}/payments/close.html",
            "gopaymethod": "Card", "acceptmethod": "", "payViewType": "overlay", "charset": "UTF-8",
        }
        return {"order_id": oid, "amount": amount, "currency": "KRW", "mode": req.mode,
                "pg": {"provider": "welcomepayments", "env": config.mode, "script_url": config.script_url,
                       "close_script_url": config.close_script_url, "form": form}}

    @router.get("/api/payments/orders/{oid}", summary="결제 주문 상태 (본인만)")
    def get_order(oid: str = Path(pattern=ORDER_PATTERN), token=Depends(ctx.claims)):
        enabled()
        data = store().order(oid)
        if not data or data.get("uid") != token["uid"]:
            raise HTTPException(404, "주문을 찾을 수 없습니다.")
        return order_view(oid, data)

    @router.get("/api/payments/history", summary="내 결제 내역")
    def history(token=Depends(ctx.claims)):
        enabled()
        try:
            return {"payments": store().history(token["uid"])}
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "결제 내역을 불러오지 못했습니다.") from None

    @router.post("/api/payments/welcome/return", summary="웰컴페이먼츠 인증 결과 수신 → 승인 (PG가 호출)",
                 status_code=303, response_class=RedirectResponse)
    async def welcome_return(request: Request):
        enabled()
        try:
            raw = (await request.body()).decode("utf-8")
        except UnicodeDecodeError:
            raw = ""
        form = {k: v[0] for k, v in parse_qs(raw, keep_blank_values=True).items()}
        oid = form.get("orderNumber", "")
        if not re.match(ORDER_PATTERN, oid):
            log_failure("return", "bad_order_number")
            return back("", "failed")
        return await _complete(oid, form)

    def back(oid, result):
        query = f"payment={oid}&result={result}" if oid else f"result={result}"
        return RedirectResponse(f"{RESULT_PAGE}?{query}", status_code=303)

    async def _complete(oid, form):
        import asyncio
        return await asyncio.get_running_loop().run_in_executor(None, complete, oid, form)

    def complete(oid, form):
        s = store()
        order = s.order(oid)
        if not order:
            log_failure("return", "unknown_order")
            return back("", "failed")
        if order.get("status") == "paid":
            return back(oid, "paid")                                    # repeated delivery
        if form.get("resultCode") != "0000":
            if order.get("status") == "created":
                code = form.get("resultCode", "")
                s.mark(oid, "failed", failure=code if _CODE.match(code) else "pg_error")
            log_failure("auth", "result_" + (form.get("resultCode") or "missing"))
            return back(oid, "failed")
        if form.get("mid") != config.mid or not pg_url(form.get("authUrl")) or not pg_url(form.get("netCancelUrl")):
            log_failure("auth", "untrusted_result")
            return back(oid, "failed")
        created = order.get("createdAt")
        if isinstance(created, datetime) and datetime.now(timezone.utc) - created > APPROVAL_WINDOW:
            s.mark(oid, "expired")
            log_failure("auth", "order_expired")
            return back(oid, "failed")
        order = s.claim(oid)
        if order is None:
            log_failure("auth", "already_processing")
            return back(oid, "failed")

        timestamp = str(int(time.time() * 1000))
        auth_map = {"mid": config.mid, "authToken": form.get("authToken", ""), "price": str(order["amount"]),
                    "timestamp": timestamp,
                    "signature": signature({"authToken": form.get("authToken", ""), "timestamp": timestamp}),
                    "charset": "UTF-8", "format": "JSON"}
        try:
            result = post_form(form["authUrl"], auth_map)
        except PaymentError as error:
            # Outcome unknown: cancel at the PG so nobody is charged without a plan.
            net_cancel(form["netCancelUrl"], auth_map)
            s.mark(oid, "error", failure="approval_unreachable")
            log_failure("approve", error.args[0] if error.args else "error")
            return back(oid, "failed")

        code = str(result.get("resultCode") or "")
        if code != "0000":
            s.mark(oid, "failed", failure=code if _CODE.match(code) else "pg_error")
            log_failure("approve", "result_" + (code or "missing"))
            return back(oid, "failed")
        expected = auth_signature(config.mid, timestamp, result.get("MOID", ""), result.get("TotPrice", ""))
        valid = (result.get("MOID") == oid and str(result.get("TotPrice")) == str(order["amount"])
                 and isinstance(result.get("authSignature"), str) and result["authSignature"] == expected
                 and isinstance(result.get("tid"), str) and re.match(r"^[A-Za-z0-9_-]{1,64}$", result["tid"]))
        if not valid:
            net_cancel(form["netCancelUrl"], auth_map)
            s.mark(oid, "cancelled", failure="verification_failed")
            log_failure("approve", "verification_failed")
            return back(oid, "failed")
        try:
            s.record_paid(oid, {**order, "uid": order["uid"]}, result, datetime.now(timezone.utc))
        except Exception as error:
            net_cancel(form["netCancelUrl"], auth_map)
            try:
                s.mark(oid, "cancelled", failure="record_failed")
            except Exception:
                pass
            log_failure("record", type(error).__name__)
            return back(oid, "failed")
        return back(oid, "paid")

    def net_cancel(url, auth_map):
        try:
            result = post_form(url, auth_map)
            code = str(result.get("resultCode") or "")
            if code != "0000":
                log_failure("net_cancel", "result_" + (code or "missing"))
        except PaymentError as error:
            log_failure("net_cancel", error.args[0] if error.args else "error")
