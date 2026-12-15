"""Payment flows on the Firestore emulator with a mocked Welcome Payments. Run via qa/run_emulator_tests.sh."""
import contextlib
from datetime import datetime, timedelta, timezone
import io
import json
import os
import unittest
import urllib.request
from unittest.mock import patch
from urllib.parse import urlencode

from fastapi.testclient import TestClient

from qa.test_members_emulator import SIGNUP, FakeAuth, HOST, ORIGIN, PROJECT
from web_starter import app as service
from web_starter import payments
from web_starter.accounts import FirebaseBackend, InvalidToken, build_router
from web_starter.config import Deployment

EMULATOR = os.getenv("FIRESTORE_EMULATOR_HOST")
CFG = payments.PaymentConfig.from_env({"HWT_PAYMENTS": "test"})
STD, MOB, API = "https://tstdpay.paywelcome.co.kr", "https://tmobile.paywelcome.co.kr", "https://tpayapi.paywelcome.co.kr"
AUTH_TOKEN, BILLKEY = "synthetic-auth-token+/=Q9", "SYNTHBILLKEYQ7Z12345"


class FakePG:
    """Answers each PG endpoint; .mode[name] switches a call to fail/unknown/mismatch."""

    def __init__(self):
        self.calls, self.mode, self.n = [], {}, 0

    def _tid(self):
        self.n += 1
        return f"TID{self.n:06d}"

    def post_form(self, url, data):
        self.calls.append((url, dict(data)))
        m = self.mode
        if url.endswith("/api/payAuth"):
            if m.get("auth") == "unknown":
                raise payments.PaymentError("network:TimeoutError")
            r = {"resultCode": "0000", "tid": self._tid(), "MOID": self.oid, "TotPrice": data["price"], "payMethod": "Card"}
            r.update(m.get("auth_override", {}))
            r["authSignature"] = payments.auth_signature(CFG.mid, data["timestamp"], r["MOID"], r["TotPrice"])
            return r
        if url.endswith("/api/netcancel"):
            if m.get("netcancel") == "unknown":
                raise payments.PaymentError("network:TimeoutError")
            return {"resultCode": "0000"}
        if url.endswith("/billing/billpay"):
            how = m.get("billpay")
            if callable(how):
                how = how()
            if how == "unknown":
                raise payments.PaymentError("network:TimeoutError")
            if how == "failed":
                return {"ResultCode": "51", "ResultMsg": "한도초과"}
            return {"ResultCode": "00", "tid": self._tid(), "Price": data["price"], "PayDate": "20261211"}
        if url.endswith("/billing/billkey/delete") or url.endswith("/cancel/cancel"):
            return {"ResultCode": "00"}
        raise AssertionError("unexpected PG url " + url)

    def post_nvp(self, url, data):
        self.calls.append((url, dict(data)))
        r = {"P_STATUS": "00", "P_TID": self._tid(), "P_MID": data["P_MID"], "P_OID": self.oid, "P_AMT": str(self.amount),
             "P_TYPE": "BILL" if data["P_MID"] == CFG.billing_mid else "CARD"}
        if r["P_TYPE"] == "BILL":
            r["P_CARD_BILLKEY"] = BILLKEY
        r.update(self.mode.get("nvp_override", {}))
        return r

    def urls(self):
        return [u.split("paywelcome.co.kr")[1] for u, _ in self.calls]


@unittest.skipUnless(EMULATOR, "Firestore emulator not running (use qa/run_emulator_tests.sh)")
class PaymentFlows(unittest.TestCase):
    def setUp(self):
        from google.cloud import firestore
        req = urllib.request.Request(f"http://{EMULATOR}/emulator/v1/projects/{PROJECT}/databases/(default)/documents",
                                     method="DELETE")
        urllib.request.urlopen(req).read()
        self.db = firestore.Client(project=PROJECT)
        for code, monthly, yearly in (("plus", 9900, 94800), ("team", 29900, 286800)):
            self.db.collection("plans").document(code).set({"name": code.title(), "active": True, "example": True,
                "version": 3, "prices": {"monthly": monthly, "yearly": yearly}, "limits": {"monthlyReviews": 300}})
        self.db.collection("plans").document("free").set({"name": "Free", "active": True, "version": 1,
                                                          "limits": {"monthlyReviews": 3}})
        self.auth = FakeAuth()
        self.backend = FirebaseBackend(auth=self.auth, db=self.db)
        self.backend.verify = self._verify
        self.pg = FakePG()
        self.patches = [patch.object(payments, "post_form", self.pg.post_form),
                        patch.object(payments, "post_nvp", self.pg.post_nvp),
                        patch.dict(os.environ, {"HWT_PAYMENTS": "test"})]
        for p in self.patches:
            p.start()
        self.app, self.router = self.make(CFG)
        self.client = TestClient(self.app, base_url="https://" + HOST, client=("203.0.113.7", 5000), follow_redirects=False)
        for who in ("alice", "bob"):
            self.assertEqual(self.call("POST", "/api/session", who, SIGNUP).status_code, 200)

    def make(self, cfg):
        router = build_router(lambda: self.backend, payments=cfg)
        app = service.create_app(deployment=Deployment(hosted=True, allowed_hosts=frozenset({HOST}),
                                 allowed_origins=frozenset({ORIGIN}), accounts=True), account_router=router)
        return app, router

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def _verify(self, token):
        if token not in self.auth.tokens:
            raise InvalidToken
        return self.auth.tokens[token]

    def call(self, method, path, who=None, body=None):
        h = {"origin": ORIGIN}
        if who:
            h["authorization"] = "Bearer " + who
        return self.client.request(method, path, json=body, headers=h)

    def order(self, who="alice", plan="plus", cycle="monthly", mode="one_time", key=None, **extra):
        amount = {"plus": {"monthly": 9900, "yearly": 94800}, "team": {"monthly": 29900, "yearly": 286800}}[plan][cycle]
        body = {"plan_code": plan, "cycle": cycle, "mode": mode, "expected_amount": amount,
                "idempotency_key": key or os.urandom(8).hex()}
        if mode == "recurring":
            body["auto_renew_consent"] = {"agreed": True, "amount": amount, "cycle": cycle,
                                          "notice_version": CFG.notice_version}
        body.update(extra)
        return self.call("POST", "/api/payments/orders", who, body)

    def pc_return(self, oid, amount=9900, **fields):
        self.pg.oid, self.pg.amount = oid, amount
        form = {"resultCode": "0000", "mid": CFG.mid, "orderNumber": oid, "authToken": AUTH_TOKEN,
                "authUrl": STD + "/api/payAuth", "netCancelUrl": STD + "/api/netcancel", **fields}
        return self.client.post("/api/payments/welcome/return", content=urlencode(form).encode(),
                                headers={"content-type": "application/x-www-form-urlencoded", "origin": STD})

    def mobile_return(self, oid, amount, **fields):
        self.pg.oid, self.pg.amount = oid, amount
        query = urlencode({"P_STATUS": "00", "P_TID": "WPCMX_AUTH1", "P_REQ_URL": MOB + "/smart/approve",
                           "P_NOTI": oid, "P_AMT": str(amount), **fields})
        return self.client.get("/api/payments/welcome/mobile-return?" + query)

    def status(self, oid, who="alice"):
        return self.call("GET", f"/api/payments/orders/{oid}", who).json()

    def sub(self, who="alice"):
        return self.call("GET", "/api/payments/subscription", who).json()

    def plan_code(self, who="alice"):
        return self.call("POST", "/api/session", who, {}).json()["plan_code"]

    # -- orders ------------------------------------------------------------------------------
    def test_order_matrix_and_guards(self):
        for plan in ("plus", "team"):
            for cycle in ("monthly", "yearly"):
                for mode in ("one_time", "recurring"):
                    with self.subTest(plan=plan, cycle=cycle, mode=mode):
                        r = self.order("bob", plan, cycle, mode)
                        self.assertEqual(r.status_code, 200, r.text)
                        b = r.json()
                        self.assertEqual((b["status"], b["mode"], b["test"]), ("pending", mode, True))
                        pg = b["pg"]
                        self.assertEqual(pg["mobile"]["form"]["P_AMT"], str(b["amount"]))
                        if mode == "recurring":
                            self.assertIsNone(pg["pc"])
                            self.assertEqual(pg["mobile"]["form"]["P_MID"], "wpaybill01")
                            self.assertIn("card_bill=Y", pg["mobile"]["form"]["P_RESERVED"])
                        else:
                            self.assertEqual(pg["pc"]["form"]["price"], str(b["amount"]))
                        for secret in (payments.TEST_SIGN_KEY, payments.TEST_BILLING_SIGN_KEY):
                            self.assertNotIn(secret, r.text)
        self.assertEqual(self.call("POST", "/api/payments/orders", None, {}).status_code, 401)
        r = self.order(expected_amount=100)
        self.assertEqual((r.status_code, r.json()["code"], r.json()["amount"]), (409, "price_changed", 9900))
        body = {"plan_code": "plus", "cycle": "monthly", "mode": "recurring", "expected_amount": 9900, "idempotency_key": "k" * 10}
        self.assertEqual(self.call("POST", "/api/payments/orders", "alice", body).status_code, 422)   # consent missing
        r = self.order(mode="recurring", auto_renew_consent={"agreed": True, "amount": 9900, "cycle": "yearly",
                                                             "notice_version": CFG.notice_version})
        self.assertEqual(r.json()["code"], "consent_mismatch")
        self.assertEqual(self.order(amount=1).status_code, 422)                       # no client-side price field
        # idempotency: same key returns the same order; different terms with that key conflict
        a, b = self.order(key="retry-key-0001"), self.order(key="retry-key-0001")
        self.assertEqual(a.json()["order_id"], b.json()["order_id"])
        self.assertEqual(self.order(key="retry-key-0001", cycle="yearly").json()["code"], "idempotency_conflict")
        # other members cannot read it
        self.assertEqual(self.call("GET", f"/api/payments/orders/{a.json()['order_id']}", "bob").status_code, 404)
        # live mode refuses example prices
        app, _ = self.make(payments.PaymentConfig.from_env({"HWT_PAYMENTS": "live", "WELCOME_MID": "wphaeda200",
                                                            "WELCOME_SIGN_KEY": "k"}))
        try:
            c = TestClient(app, base_url="https://" + HOST)
            r = c.post("/api/payments/orders", headers={"origin": ORIGIN, "authorization": "Bearer alice"},
                       json={"plan_code": "plus", "cycle": "monthly", "mode": "one_time", "expected_amount": 9900,
                             "idempotency_key": "live-key-0001"})
            self.assertEqual(r.json()["code"], "price_not_final")
        finally:
            app.state.engine_runner.executor.shutdown(wait=True)

    # -- one-time ----------------------------------------------------------------------------------
    def test_pc_pass_paid_only_after_verified_approval(self):
        oid = self.order().json()["order_id"]
        self.assertEqual(self.status(oid)["status"], "pending")          # browser success alone changes nothing
        self.assertEqual(self.plan_code(), "free")
        r = self.pc_return(oid)
        self.assertEqual(r.headers["location"], f"/pages/billing/#billing?payment={oid}&result=paid")
        st = self.status(oid)
        self.assertEqual((st["status"], st["amount"], st["mode"]), ("paid", 9900, "one_time"))
        self.assertEqual(self.plan_code(), "plus")
        sub = self.sub()
        self.assertEqual((sub["mode"], sub["cancelled"], sub["next"]), ("one_time", False, None))
        self.assertEqual(self.pc_return(oid).headers["location"].split("result=")[1], "paid")   # replay
        self.assertEqual(self.pg.urls().count("/api/payAuth"), 1)
        hist = self.call("GET", "/api/payments/history", "alice").json()
        self.assertEqual([(h["status"], h["kind"]) for h in hist], [("paid", "pass")])
        self.assertEqual(self.call("GET", "/api/payments/history", "bob").json(), [])

    def test_pc_failures_mismatch_and_lost_approval(self):
        oid = self.order().json()["order_id"]
        self.assertTrue(self.pc_return(oid, resultCode="V801").headers["location"].endswith("result=failed"))
        self.assertEqual(self.status(oid)["status"], "failed")
        self.assertEqual(self.pg.calls, [])
        for override in ({"TotPrice": "100"}, {"MOID": "welcometst_other"}):
            self.pg.mode = {"auth_override": override}
            oid = self.order().json()["order_id"]
            self.assertTrue(self.pc_return(oid).headers["location"].endswith("result=failed"))
            self.assertEqual(self.status(oid)["status"], "cancelled")
        self.pg.mode = {"auth": "unknown", "netcancel": "unknown"}
        oid = self.order().json()["order_id"]
        self.assertTrue(self.pc_return(oid).headers["location"].endswith("result=confirming"))
        st = self.status(oid)
        self.assertEqual(st["status"], "confirming")
        self.assertEqual(st["reason"], payments.REASONS["reconciliation"])
        sent = self.pg.urls()
        self.assertTrue(self.pc_return(oid).headers["location"].endswith("result=confirming"))
        self.assertEqual(self.pg.urls(), sent)  # no second approval or cancellation on replay
        self.assertTrue(self.db.collection("paymentOrders").document(oid).get().to_dict()["needsReconciliation"])
        self.assertEqual(self.plan_code(), "free")
        self.pg.mode = {"auth": "unknown"}                                    # net cancel succeeds -> cancelled
        oid = self.order().json()["order_id"]
        self.pc_return(oid)
        self.assertEqual(self.status(oid)["status"], "cancelled")

    def test_mobile_pass_and_stale_order(self):
        oid = self.order(cycle="yearly").json()["order_id"]
        self.assertTrue(self.mobile_return(oid, 94800).headers["location"].endswith("result=paid"))
        self.assertEqual(self.status(oid)["status"], "paid")
        self.assertEqual(self.pg.urls(), ["/smart/approve"])
        oid = self.order(who="bob").json()["order_id"]
        self.pg.mode = {"nvp_override": {"P_AMT": "1"}}
        self.assertTrue(self.mobile_return(oid, 9900).headers["location"].endswith("result=failed"))
        self.assertEqual(self.status(oid, "bob")["status"], "cancelled")
        self.assertIn("/cancel/cancel", self.pg.urls())
        oid = self.order(who="bob").json()["order_id"]
        self.db.collection("paymentOrders").document(oid).update({"createdAt": datetime.now(timezone.utc) - timedelta(hours=2)})
        self.mobile_return(oid, 9900)
        self.assertEqual(self.status(oid, "bob")["status"], "failed")

    # -- recurring --------------------------------------------------------------------------------
    def subscribe(self, who="alice"):
        oid = self.order(who, mode="recurring").json()["order_id"]
        return oid, self.mobile_return(oid, 9900)

    def test_recurring_first_charge_renewal_cancel_and_withdrawal(self):
        oid, r = self.subscribe()
        self.assertTrue(r.headers["location"].endswith("result=paid"))
        self.assertEqual(self.pg.urls(), ["/smart/approve", "/billing/billpay"])
        sealed = self.db.collection("billingKeys").document("alice1").get().to_dict()
        self.assertNotIn(BILLKEY, json.dumps(sealed, default=str))
        sub = self.sub()
        self.assertEqual((sub["mode"], sub["cancelled"], sub["amount"]), ("recurring", False, 9900))
        self.assertTrue(sub["next"])
        self.assertEqual(self.plan_code(), "plus")
        self.assertEqual(self.order(mode="recurring").json()["code"], "already_subscribed")
        self.assertEqual(self.call("DELETE", "/api/account", "alice", {"confirm": "회원 탈퇴"}).status_code, 409)

        # renewal is due: exactly one charge even when the job runs twice
        ref = self.db.collection("subscriptions").document("alice1")
        end = ref.get().to_dict()["currentPeriodEnd"]
        now = end + timedelta(minutes=5)
        ref.update({"nextChargeAt": end})
        first = self.router.hwt_run_renewals(now, 10)
        second = self.router.hwt_run_renewals(now, 10)
        self.assertEqual((first["paid"], second["paid"]), (1, 0))
        self.assertEqual(self.pg.urls().count("/billing/billpay"), 2)
        after = ref.get().to_dict()
        self.assertGreater(after["currentPeriodEnd"], end)
        hist = self.call("GET", "/api/payments/history", "alice").json()
        self.assertEqual([h["kind"] for h in hist], ["renewal", "first"])

        # cancel: keeps the paid days, stops the next charge, repeatable
        c1 = self.call("POST", "/api/payments/subscription/cancel", "alice", {}).json()
        c2 = self.call("POST", "/api/payments/subscription/cancel", "alice", {}).json()
        self.assertEqual((c1["next"], c1["end"]), (None, c2["end"]))
        self.assertEqual(self.sub()["status"], "cancel_scheduled")
        self.assertFalse(self.db.collection("billingKeys").document("alice1").get().exists)
        ref.update({"nextChargeAt": after["currentPeriodEnd"]})               # even if a stale date lingers
        self.assertEqual(self.router.hwt_run_renewals(after["currentPeriodEnd"] + timedelta(minutes=1), 10)["paid"], 0)
        # withdrawal after cancel is allowed and leaves nothing to charge
        self.assertEqual(self.call("DELETE", "/api/account", "alice", {"confirm": "회원 탈퇴"}).status_code, 200)
        self.assertFalse(ref.get().exists)

    def test_recurring_failures_and_races(self):
        self.pg.mode = {"billpay": "failed"}
        oid, r = self.subscribe("bob")
        self.assertTrue(r.headers["location"].endswith("result=failed"))
        self.assertEqual(self.status(oid, "bob")["status"], "failed")
        self.assertIsNone(self.sub("bob"))
        self.assertIn("/billing/billkey/delete", self.pg.urls())
        self.pg.mode = {"nvp_override": {"P_TYPE": "CARD"}}                   # not a billing key: never charged
        oid, r = self.subscribe("bob")
        self.assertEqual(self.status(oid, "bob")["status"], "failed")
        self.assertNotIn("/billing/billpay", self.pg.urls()[-1:])

        self.pg.mode = {}
        self.subscribe("alice")
        ref = self.db.collection("subscriptions").document("alice1")
        end = ref.get().to_dict()["currentPeriodEnd"]
        ref.update({"nextChargeAt": end})
        # renewal declined: no paid days added, auto-renew stops, member keeps the paid period
        self.pg.mode = {"billpay": "failed"}
        self.assertEqual(self.router.hwt_run_renewals(end + timedelta(minutes=1), 10)["failed"], 1)
        s = ref.get().to_dict()
        self.assertEqual((s["currentPeriodEnd"], s["autoRenew"], s["renewalFailed"]), (end, False, True))

        # cancel arriving while a renewal charge is in flight: that charge completes, nothing after it
        ref.update({"autoRenew": True, "nextChargeAt": end, "renewalFailed": False, "periodIndex": 5})
        def cancel_mid_flight():
            self.call("POST", "/api/payments/subscription/cancel", "alice", {})
            return "paid"
        self.pg.mode = {"billpay": cancel_mid_flight}
        self.router.hwt_run_renewals(end + timedelta(minutes=1), 10)
        s = ref.get().to_dict()
        self.assertGreater(s["currentPeriodEnd"], end)
        self.assertEqual((s["autoRenew"], s["nextChargeAt"]), (False, None))
        self.assertFalse(self.db.collection("billingKeys").document("alice1").get().exists)

        # unknown charge result: confirming, never re-charged by later runs
        self.subscribe("bob")
        bref = self.db.collection("subscriptions").document("bob1")
        bend = bref.get().to_dict()["currentPeriodEnd"]
        bref.update({"nextChargeAt": bend})
        self.pg.mode = {"billpay": "unknown"}
        self.assertEqual(self.router.hwt_run_renewals(bend + timedelta(minutes=1), 10)["unconfirmed"], 1)
        n = self.pg.urls().count("/billing/billpay")
        self.router.hwt_run_renewals(bend + timedelta(minutes=2), 10)
        self.assertEqual(self.pg.urls().count("/billing/billpay"), n)

    def test_test_purchases_do_not_count_in_live_and_secrets_stay_out_of_logs(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(err):
            oid = self.order().json()["order_id"]
            self.pg.mode = {"auth_override": {"TotPrice": "1"}}
            self.pc_return(oid)
            self.pg.mode = {}
            self.subscribe("bob")
        for secret in (AUTH_TOKEN, BILLKEY, payments.TEST_SIGN_KEY, payments.TEST_BILLING_SIGN_KEY, CFG.mkey()):
            self.assertNotIn(secret, err.getvalue())
        self.assertEqual(self.plan_code("bob"), "plus")
        with patch.dict(os.environ, {"HWT_PAYMENTS": "live"}):
            self.assertEqual(self.plan_code("bob"), "free")                   # test grant ignored in live
            self.assertEqual(self.backend.members.revenue(3650)["approved"], 0)


if __name__ == "__main__":
    unittest.main()
