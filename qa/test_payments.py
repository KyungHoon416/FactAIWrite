"""Welcome Payments one-time checkout with a mocked PG and an in-memory store. No network."""
import contextlib
from datetime import datetime, timedelta, timezone
import hashlib
import io
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlencode, urlsplit

from fastapi.testclient import TestClient

from qa.test_accounts import FakeBackend, HOST, ORIGIN
from web_starter import app as service
from web_starter import payments
from web_starter.accounts import build_router
from web_starter.config import Deployment

TEST = payments.PaymentConfig.from_env({"HWT_PAYMENTS": "test"})
PLANS = {"plus": {"name": "Plus", "active": True, "prices": {"monthly": 9900, "yearly": 94800}},
         "team": {"name": "Team", "active": False, "prices": {"monthly": 29900}}}
AUTH_TOKEN = "synthetic-auth-token+/=Q9"
PG = "https://tstdpay.paywelcome.co.kr"


class FakeStore:
    def __init__(self):
        self.orders, self.payments, self.subs, self.fail_record = {}, {}, {}, False

    def plan(self, code):
        return PLANS.get(code)

    def display_name(self, uid):
        return "테스트 회원"

    def create_order(self, oid, data):
        assert oid not in self.orders
        self.orders[oid] = {**data, "createdAt": datetime.now(timezone.utc)}

    def order(self, oid):
        return dict(self.orders[oid]) if oid in self.orders else None

    def claim(self, oid):
        o = self.orders.get(oid)
        if not o or o["status"] != "created":
            return None
        o["status"] = "approving"
        return dict(o)

    def mark(self, oid, status, **fields):
        self.orders[oid].update(status=status, **fields)

    def record_paid(self, oid, order, result, now):
        if self.fail_record:
            raise RuntimeError("firestore down")
        end = payments.add_months(now, 1 if order["cycle"] == "monthly" else 12)
        self.payments[result["tid"]] = {"uid": order["uid"], "amount": order["amount"], "status": "paid"}
        self.subs[order["uid"]] = {"planCode": order["planCode"], "currentPeriodEnd": end, "status": "active"}
        self.orders[oid].update(status="paid", tid=result["tid"], paidAt=now, periodEnd=end)
        return end

    def history(self, uid, limit=20):
        return [{"payment_id": tid, **p} for tid, p in self.payments.items() if p["uid"] == uid]


class FakePG:
    def __init__(self):
        self.calls, self.override, self.fail = [], {}, False

    def post_form(self, url, data):
        self.calls.append((url, dict(data)))
        if url.endswith("/netcancel"):
            return {"resultCode": "0000"}
        if self.fail:
            raise payments.PaymentError("network:TimeoutError")
        oid, price = self.oid, data["price"]
        result = {"resultCode": "0000", "resultMsg": "정상", "tid": "StdpayCARDwelcometst20261211000001",
                  "MOID": oid, "TotPrice": price, "payMethod": "Card", "CARD_Num": "53****1234"}
        result.update(self.override)
        result["authSignature"] = self.override.get("authSignature") or payments.auth_signature(
            TEST.mid, data["timestamp"], result["MOID"], result["TotPrice"])
        return result


class PaymentTests(unittest.TestCase):
    def setUp(self):
        self.store, self.pg = FakeStore(), FakePG()
        backend = FakeBackend()
        backend.tokens["other"] = {"uid": "u9", "email": "o@example.test"}
        self.backend = backend
        self.patches = [patch.object(payments, "post_form", self.pg.post_form)]
        for p in self.patches:
            p.start()
        self.app = self.make_app(TEST)
        self.client = TestClient(self.app, base_url="https://" + HOST, client=("203.0.113.7", 5000),
                                 follow_redirects=False)

    def make_app(self, config):
        deployment = Deployment(hosted=True, allowed_hosts=frozenset({HOST}),
                                allowed_origins=frozenset({ORIGIN}), accounts=True)
        router = build_router(lambda: self.backend, payments=config)
        app = service.create_app(deployment=deployment, account_router=router)
        # the route closure builds the store from the backend; hand it the in-memory one
        patcher = patch.object(payments, "PaymentStore", lambda *a: self.store)
        patcher.start()
        self.patches.append(patcher)
        self.backend._db, self.backend.members = None, None
        return app

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def order(self, body=None, token="good"):
        body = body or {"plan_code": "plus", "cycle": "monthly", "mode": "one_time"}
        return self.client.post("/api/payments/orders", json=body,
                                headers={"origin": ORIGIN, "authorization": "Bearer " + token})

    def pg_return(self, oid, **fields):
        form = {"resultCode": "0000", "resultMsg": "OK", "mid": TEST.mid, "orderNumber": oid,
                "authToken": AUTH_TOKEN, "authUrl": PG + "/api/payAuth", "netCancelUrl": PG + "/api/netcancel",
                "charset": "UTF-8", **fields}
        self.pg.oid = oid
        return self.client.post("/api/payments/welcome/return", content=urlencode(form).encode(),
                                headers={"content-type": "application/x-www-form-urlencoded",
                                         "origin": PG, "sec-fetch-site": "cross-site"})

    # -- signatures (known answers from the manual) ---------------------------------
    def test_signature_matches_manual_example(self):
        self.assertEqual(payments.signature({"timestamp": "1361252896871", "price": "1004", "mKey": "12345",
                                             "oid": "welcometst_1361252896871"}),
                         "083f75c7ebde67b850bd9756659a0b543d7457de38adb2b5b688caec374cead1")
        self.assertEqual(TEST.mkey, hashlib.sha256(payments.TEST_SIGN_KEY.encode()).hexdigest())
        self.assertEqual(payments.auth_signature("m", "1000007", "o", "9900"),
                         hashlib.sha256(b"TotPrice=9900&mid=m&tstamp=1000007").hexdigest())
        self.assertEqual(payments.add_months(datetime(2026, 1, 31, tzinfo=timezone.utc), 1).day, 28)

    def test_config_modes(self):
        self.assertEqual(payments.PaymentConfig.from_env({}).mode, "off")
        live = payments.PaymentConfig.from_env({"HWT_PAYMENTS": "live"})
        self.assertEqual(live.mode, "off")                         # never live with test credentials
        real = payments.PaymentConfig.from_env({"HWT_PAYMENTS": "live", "WELCOME_MID": "wphaeda200",
                                                "WELCOME_SIGN_KEY": "s3cret"})
        self.assertEqual((real.mode, real.script_url), ("live", "https://stdpay.paywelcome.co.kr/stdjs/INIStdPay.js"))
        self.assertNotIn("s3cret", repr(real))
        self.assertEqual(TEST.script_url, "https://tstdpay.paywelcome.co.kr/stdjs/INIStdPay.js")

    def test_off_means_404_and_health_reports_mode(self):
        app = self.make_app(payments.PaymentConfig.from_env({}))
        client = TestClient(app, base_url="https://" + HOST)
        try:
            self.assertEqual(client.post("/api/payments/orders", json={"plan_code": "plus", "cycle": "monthly",
                                                                     "mode": "one_time"},
                                         headers={"origin": ORIGIN, "authorization": "Bearer good"}).status_code, 404)
            self.assertEqual(client.get("/api/health").json()["payments"], "off")
        finally:
            app.state.engine_runner.executor.shutdown(wait=True)
        self.assertEqual(self.client.get("/api/health").json()["payments"], "test")

    # -- orders ------------------------------------------------------------------------
    def test_order_amount_comes_from_the_plan_and_form_is_signed(self):
        self.assertEqual(self.order(token="nobody").status_code, 401)
        self.assertEqual(self.order({"plan_code": "plus", "cycle": "monthly", "mode": "one_time",
                                     "amount": 100}).status_code, 422)     # client cannot send a price
        self.assertEqual(self.order({"plan_code": "free", "cycle": "monthly", "mode": "one_time"}).status_code, 422)
        self.assertEqual(self.order({"plan_code": "team", "cycle": "monthly", "mode": "one_time"}).status_code, 409)
        self.assertEqual(self.order({"plan_code": "plus", "cycle": "monthly", "mode": "recurring"}).status_code, 501)
        r = self.order({"plan_code": "plus", "cycle": "yearly", "mode": "one_time"})
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        form = body["pg"]["form"]
        self.assertEqual((body["amount"], form["price"], form["mid"], form["currency"]), (94800, "94800", "welcometst", "WON"))
        self.assertRegex(form["oid"], r"^welcometst_\d{13}[0-9a-f]{6}$")
        self.assertLessEqual(len(form["oid"]), 40)
        self.assertEqual(form["signature"], hashlib.sha256(
            f"mKey={TEST.mkey}&oid={form['oid']}&price=94800&timestamp={form['timestamp']}".encode()).hexdigest())
        self.assertEqual(form["returnUrl"], "https://factaiwrite.web.app/api/payments/welcome/return")
        self.assertEqual(form["goodname"], "FactAi Plus 1년 이용권")
        self.assertNotIn(payments.TEST_SIGN_KEY, r.text)
        self.assertEqual(self.store.orders[form["oid"]]["uid"], "u1")

    # -- PG return ---------------------------------------------------------------------
    def test_successful_payment_is_approved_verified_and_recorded(self):
        oid = self.order().json()["order_id"]
        r = self.pg_return(oid)
        self.assertEqual(r.status_code, 303, r.text)
        self.assertEqual(r.headers["location"], f"/pages/billing/#billing?payment={oid}&result=paid")
        url, data = self.pg.calls[0]
        self.assertEqual(url, PG + "/api/payAuth")
        self.assertEqual((data["mid"], data["authToken"], data["price"], data["format"]),
                         ("welcometst", AUTH_TOKEN, "9900", "JSON"))
        self.assertEqual(data["signature"], hashlib.sha256(
            f"authToken={AUTH_TOKEN}&timestamp={data['timestamp']}".encode()).hexdigest())
        self.assertEqual(self.store.orders[oid]["status"], "paid")
        self.assertEqual(self.store.subs["u1"]["planCode"], "plus")
        status = self.client.get(f"/api/payments/orders/{oid}", headers={"authorization": "Bearer good"})
        self.assertEqual((status.json()["status"], status.json()["amount"]), ("paid", 9900))
        self.assertEqual(self.client.get(f"/api/payments/orders/{oid}",
                                         headers={"authorization": "Bearer other"}).status_code, 404)
        # the PG may deliver the same result again: no second approval
        again = self.pg_return(oid)
        self.assertEqual(again.headers["location"], f"/pages/billing/#billing?payment={oid}&result=paid")
        self.assertEqual(len(self.pg.calls), 1)
        hist = self.client.get("/api/payments/history", headers={"authorization": "Bearer good"}).json()
        self.assertEqual(len(hist["payments"]), 1)

    def test_untrusted_or_failed_results_never_approve(self):
        oid = self.order().json()["order_id"]
        for fields in ({"authUrl": "https://evil.example/api/payAuth"},
                       {"authUrl": "http://tstdpay.paywelcome.co.kr/api/payAuth"},
                       {"netCancelUrl": "https://paywelcome.co.kr.evil.example/x"},
                       {"mid": "othermid01"}):
            with self.subTest(fields=fields):
                r = self.pg_return(oid, **fields)
                self.assertTrue(r.headers["location"].endswith("result=failed"))
        self.assertEqual(self.pg.calls, [])
        self.assertEqual(self.store.orders[oid]["status"], "created")
        r = self.pg_return(oid, resultCode="V801")      # user/PG failure in the window
        self.assertTrue(r.headers["location"].endswith("result=failed"))
        self.assertEqual((self.store.orders[oid]["status"], self.store.orders[oid]["failure"]), ("failed", "V801"))
        self.assertEqual(self.pg.calls, [])
        self.assertTrue(self.pg_return("welcometst_0000000000000abcdef").headers["location"].endswith("result=failed"))

    def test_mismatches_after_approval_are_net_cancelled(self):
        cases = [({"TotPrice": "100"}, "verification_failed"),
                 ({"MOID": "welcometst_other"}, "verification_failed"),
                 ({"authSignature": "0" * 64}, "verification_failed")]
        for override, failure in cases:
            with self.subTest(override=override):
                self.pg.calls, self.pg.override = [], override
                oid = self.order().json()["order_id"]
                r = self.pg_return(oid)
                self.assertTrue(r.headers["location"].endswith("result=failed"))
                self.assertEqual([u for u, _ in self.pg.calls], [PG + "/api/payAuth", PG + "/api/netcancel"])
                self.assertEqual((self.store.orders[oid]["status"], self.store.orders[oid]["failure"]),
                                 ("cancelled", failure))
        self.assertEqual(self.store.payments, {})

        self.pg.calls, self.pg.override, self.store.fail_record = [], {}, True
        oid = self.order().json()["order_id"]
        self.assertTrue(self.pg_return(oid).headers["location"].endswith("result=failed"))
        self.assertEqual([u for u, _ in self.pg.calls], [PG + "/api/payAuth", PG + "/api/netcancel"])
        self.assertEqual(self.store.orders[oid]["status"], "cancelled")

        self.pg.calls, self.store.fail_record, self.pg.fail = [], False, True
        oid = self.order().json()["order_id"]
        self.assertTrue(self.pg_return(oid).headers["location"].endswith("result=failed"))
        self.assertEqual([u for u, _ in self.pg.calls], [PG + "/api/payAuth", PG + "/api/netcancel"])
        self.assertEqual(self.store.orders[oid]["status"], "error")

    def test_stale_order_is_not_approved(self):
        oid = self.order().json()["order_id"]
        self.store.orders[oid]["createdAt"] = datetime.now(timezone.utc) - timedelta(hours=2)
        self.assertTrue(self.pg_return(oid).headers["location"].endswith("result=failed"))
        self.assertEqual((self.pg.calls, self.store.orders[oid]["status"]), ([], "expired"))

    # -- gateway ---------------------------------------------------------------------
    def test_gateway_exception_is_limited_to_the_pg_return_path(self):
        oid = self.order().json()["order_id"]
        json_post = self.client.post("/api/payments/welcome/return", json={"orderNumber": oid},
                                     headers={"origin": PG})
        self.assertEqual(json_post.status_code, 415)
        form_elsewhere = self.client.post("/api/payments/orders", content=b"plan_code=plus",
                                          headers={"content-type": "application/x-www-form-urlencoded",
                                                   "origin": PG, "authorization": "Bearer good"})
        self.assertEqual(form_elsewhere.status_code, 403)
        self.assertIn(self.client.get("/api/payments/welcome/return").status_code, (404, 405))

    def test_nothing_sensitive_is_logged(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(err):
            oid = self.order().json()["order_id"]
            self.pg.override = {"TotPrice": "1"}
            self.pg_return(oid)
        out = err.getvalue()
        self.assertIn("payment_failed stage=approve reason=verification_failed", out)
        for value in (AUTH_TOKEN, payments.TEST_SIGN_KEY, TEST.mkey, "53****1234"):
            self.assertNotIn(value, out)


if __name__ == "__main__":
    unittest.main()
