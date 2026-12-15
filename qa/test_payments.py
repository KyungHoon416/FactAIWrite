"""Welcome Payments helpers and gateway scope. No network, no Firestore (flows: test_payments_emulator)."""
from datetime import date, datetime, timezone
import hashlib
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from qa.test_accounts import FakeBackend, HOST, ORIGIN
from web_starter import app as service
from web_starter import payments
from web_starter.accounts import build_router
from web_starter.config import Deployment

TEST = payments.PaymentConfig.from_env({"HWT_PAYMENTS": "test"})


class Helpers(unittest.TestCase):
    def test_pc_signature_matches_manual_example(self):
        self.assertEqual(payments.signature({"timestamp": "1361252896871", "price": "1004", "mKey": "12345",
                                             "oid": "welcometst_1361252896871"}),
                         "083f75c7ebde67b850bd9756659a0b543d7457de38adb2b5b688caec374cead1")
        self.assertEqual(TEST.mkey(), hashlib.sha256(payments.TEST_SIGN_KEY.encode()).hexdigest())
        self.assertEqual(TEST.mkey(billing=True), hashlib.sha256(payments.TEST_BILLING_SIGN_KEY.encode()).hexdigest())

    def test_ordered_signatures_keep_documented_order(self):
        # Mobile: mkey, P_AMT, P_OID, P_TIMESTAMP (manual 1.x, not alphabetical); PAYAPI: mid, mkey, ...
        self.assertEqual(payments.ordered_signature([("mkey", "k"), ("P_AMT", "1000"), ("P_OID", "o"), ("P_TIMESTAMP", "1")]),
                         hashlib.sha256(b"mkey=k&P_AMT=1000&P_OID=o&P_TIMESTAMP=1").hexdigest())
        self.assertEqual(payments.auth_signature("m", "1000007", "o", "9900"),
                         hashlib.sha256(b"TotPrice=9900&mid=m&tstamp=1000007").hexdigest())

    def test_uncertain_payment_never_claims_cancellation(self):
        for reason in ("approval_unreachable", "record_failed", "verification_failed"):
            order = {"status": "confirming", "reason": reason, "needsReconciliation": True}
            self.assertIn("확인되지 않았습니다", payments.order_view("fixture", order)["reason"])
            order["needsReconciliation"] = False
            self.assertEqual(payments.order_view("fixture", order)["reason"], payments.REASONS["unconfirmed"])
            order["status"] = "cancelled"
            self.assertIn("취소했습니다", payments.order_view("fixture", order)["reason"])

    def test_pg_connection_error_is_specific_without_exposing_the_request(self):
        wrapped = payments.URLError(TimeoutError("private-error"))
        with patch.object(payments, "urlopen", side_effect=wrapped) as send:
            with self.assertRaisesRegex(payments.PaymentError, "^network:TimeoutError$"):
                payments.post_form("https://example.invalid/private-url", {"authToken": "synthetic-only"})
            send.assert_called_once()

    def test_config_modes_never_mix(self):
        self.assertEqual(payments.PaymentConfig.from_env({}).mode, "off")
        self.assertEqual(payments.PaymentConfig.from_env({"HWT_PAYMENTS": "live"}).mode, "off")
        live = payments.PaymentConfig.from_env({"HWT_PAYMENTS": "live", "WELCOME_MID": "wphaeda200",
                                                "WELCOME_SIGN_KEY": "s3cret"})
        self.assertEqual((live.mode, live.recurring_enabled, live.host("std")),
                         ("live", False, "stdpay.paywelcome.co.kr"))     # no billing MID -> no recurring in live
        self.assertNotIn("s3cret", repr(live))
        self.assertTrue(TEST.recurring_enabled)
        self.assertEqual((TEST.mid, TEST.billing_mid, TEST.host("api")), ("welcometst", "wpaybill01", "tpayapi.paywelcome.co.kr"))
        with self.assertRaises(ValueError):
            payments.PaymentConfig.from_env({"HWT_PAYMENTS": "yes"})

    def test_korean_calendar_periods(self):
        p = payments.period
        self.assertEqual(p(date(2026, 1, 31), "monthly"), (date(2026, 1, 31), date(2026, 2, 27), date(2026, 2, 28)))
        self.assertEqual(p(date(2026, 2, 28), "monthly", 31)[2], date(2026, 3, 31))       # anchor day kept
        self.assertEqual(p(date(2028, 2, 29), "yearly"), (date(2028, 2, 29), date(2029, 2, 27), date(2029, 2, 28)))
        self.assertEqual(p(date(2026, 12, 15), "monthly")[2], date(2027, 1, 15))
        # 23:30 UTC on 31 Jan is already 1 Feb in Seoul
        self.assertEqual(payments.kst_date(datetime(2026, 1, 31, 23, 30, tzinfo=timezone.utc)), date(2026, 2, 1))
        self.assertEqual(payments.kst_midnight(date(2026, 2, 1)).astimezone(timezone.utc),
                         datetime(2026, 1, 31, 15, 0, tzinfo=timezone.utc))

    def test_site_origin_selection(self):
        from web_starter.config import request_site, site_origins
        main, sites = site_origins({"HWT_PUBLIC_ORIGIN": "https://factai.co.kr/",
                                    "HWT_SITE_ORIGINS": "https://factaiwrite.web.app, https://factai.co.kr"})
        self.assertEqual((main, sites), ("https://factai.co.kr", ("https://factai.co.kr", "https://factaiwrite.web.app")))
        self.assertEqual(request_site({"x-fh-requested-host": "factaiwrite.web.app"}, main, sites), "https://factaiwrite.web.app")
        self.assertEqual(request_site({"x-forwarded-host": "evil.example"}, main, sites), main)
        self.assertEqual(request_site({}, main, sites), main)
        self.assertEqual(site_origins({})[0], "https://factaiwrite.web.app")

    def test_pg_urls_and_billkey_sealing(self):
        ok = ["https://tstdpay.paywelcome.co.kr/api/payAuth", "https://tmobile.paywelcome.co.kr/smart/approve"]
        bad = ["http://tstdpay.paywelcome.co.kr/x", "https://paywelcome.co.kr.evil.example/x",
               "https://evil.example/x", "https://user@tstdpay.paywelcome.co.kr/x",
               "https://tstdpay.paywelcome.co.kr:8443/x", "", None]
        self.assertTrue(all(payments.pg_url(u) for u in ok))
        self.assertFalse(any(payments.pg_url(u) for u in bad))
        sealed = payments.encrypt_billkey(TEST.billkey_key, "BILLKEY-Q7Z")
        self.assertNotIn("BILLKEY-Q7Z", sealed)
        self.assertEqual(payments.decrypt_billkey(TEST.billkey_key, sealed), "BILLKEY-Q7Z")
        with self.assertRaises(Exception):
            payments.decrypt_billkey(b"x" * 32, sealed)


class GatewayAndAuth(unittest.TestCase):
    def setUp(self):
        self.backend = FakeBackend()
        cfg = payments.PaymentConfig.from_env({"HWT_PAYMENTS": "test", "PAYMENTS_JOB_AUDIENCE": "aud",
                                               "PAYMENTS_SCHEDULER_SA": "sched@factaiwrite.iam.gserviceaccount.com"})
        deployment = Deployment(hosted=True, allowed_hosts=frozenset({HOST}), allowed_origins=frozenset({ORIGIN}),
                                accounts=True)
        self.app = service.create_app(deployment=deployment,
                                      account_router=build_router(lambda: self.backend, payments=cfg))
        self.client = TestClient(self.app, base_url="https://" + HOST, follow_redirects=False)

    def tearDown(self):
        self.app.state.engine_runner.executor.shutdown(wait=True)

    def test_only_pg_paths_accept_cross_site_forms(self):
        form = {"content-type": "application/x-www-form-urlencoded", "origin": "https://tstdpay.paywelcome.co.kr"}
        self.assertEqual(self.client.post("/api/payments/welcome/return", json={}, headers={"origin": "https://x"}).status_code, 415)
        self.assertEqual(self.client.post("/api/payments/orders", content=b"plan_code=plus",
                                          headers={**form, "authorization": "Bearer good"}).status_code, 403)
        self.assertEqual(self.client.post("/api/payments/subscription/cancel", content=b"",
                                          headers=form).status_code, 403)
        self.assertEqual(self.client.get("/api/health").json()["payments"], "test")

    def test_scheduler_job_requires_google_oidc_from_the_scheduler_account(self):
        call = lambda headers: self.client.post("/api/payments/jobs/renew", json={}, headers=headers)
        self.assertEqual(call({}).status_code, 401)                                      # no Origin, no token
        self.assertEqual(call({"origin": "https://evil.example", "authorization": "Bearer t"}).status_code, 403)
        with patch.object(payments, "verify_oidc", side_effect=ValueError("bad")):
            self.assertEqual(call({"authorization": "Bearer t"}).status_code, 401)
        with patch.object(payments, "verify_oidc", return_value={"email": "someone@else", "email_verified": True}):
            self.assertEqual(call({"authorization": "Bearer t"}).status_code, 403)
        claims = {"email": "sched@factaiwrite.iam.gserviceaccount.com", "email_verified": True}
        with patch.object(payments, "verify_oidc", return_value=claims) as verify:
            with patch.object(payments.PaymentStore, "due", return_value=[]):
                self.backend._db, self.backend.members = None, None
                r = call({"authorization": "Bearer t"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["due"], 0)
        self.assertEqual(verify.call_args.args[1], "aud")


if __name__ == "__main__":
    unittest.main()
