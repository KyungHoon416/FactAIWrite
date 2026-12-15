"""Payment authentication and PHP domain checks, without a live gateway."""
import base64
import hashlib
from types import SimpleNamespace
import subprocess
import unittest
from unittest.mock import patch

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException
from fastapi.testclient import TestClient

from qa.php_gateway_fixture import PHP, php_run
from qa.test_accounts import FakeBackend, HOST, ORIGIN
from qa.test_payments_emulator import TEST_SIGN_KEY, TEST_BILLING_SIGN_KEY, expected_signature
from web_starter import app as service
from web_starter import payments
from web_starter.accounts import build_router
from web_starter.config import Deployment


@unittest.skipUnless(PHP, "requires PHP 8.2+ CLI with curl")
class Helpers(unittest.TestCase):
    def test_pc_signature_matches_manual_example(self):
        values = php_run("""
            $config = new Config(['HWT_PAYMENTS'=>'test']);
            echo json_encode([digest(['mKey'=>'12345', 'oid'=>'welcometst_1361252896871',
                'price'=>'1004','timestamp'=>'1361252896871']), $config->mkey(), $config->mkey(true)]);
        """)
        self.assertEqual(values, ["083f75c7ebde67b850bd9756659a0b543d7457de38adb2b5b688caec374cead1",
                                  hashlib.sha256(TEST_SIGN_KEY.encode()).hexdigest(),
                                  hashlib.sha256(TEST_BILLING_SIGN_KEY.encode()).hexdigest()])

    def test_ordered_signatures_keep_documented_order(self):
        actual = php_run("""
            $results = [digest(['mkey'=>'k','P_AMT'=>'1000','P_OID'=>'o','P_TIMESTAMP'=>'1'])];
            for ($i=0; $i<10; $i++) $results[] = authSignature('m', '100000'.$i, 'o', '9900');
            echo json_encode($results);
        """)
        self.assertEqual(actual[0], hashlib.sha256(b"mkey=k&P_AMT=1000&P_OID=o&P_TIMESTAMP=1").hexdigest())
        self.assertEqual(actual[1:], [expected_signature("m", f"100000{i}", "o", "9900") for i in range(10)])

    def test_uncertain_payment_never_claims_cancellation(self):
        for reason in ("approval_unreachable", "record_failed", "verification_failed"):
            confirming, pending, cancelled = php_run("""
                $base = ['planCode'=>'plus','amount'=>9900,'mode'=>'one_time','cycle'=>'monthly'] + $in;
                $view = fn($status,$flag) => orderView('fixture', $base + ['status'=>$status,
                    'needsReconciliation'=>$flag])['reason'];
                echo json_encode([$view('confirming', true), $view('confirming', false), $view('cancelled', false)]);
            """, {"reason": reason})
            self.assertIn("확인되지 않았습니다", confirming)
            self.assertIn("확인하고 있습니다", pending)
            self.assertIn("취소했습니다", cancelled)

    def test_pg_connection_error_is_specific_without_exposing_the_request(self):
        timeout = subprocess.TimeoutExpired("php", 85, output=b"private-error")
        with patch.object(payments.subprocess, "run", side_effect=timeout) as send:
            with self.assertRaises(HTTPException) as caught:
                payments.invoke({"WELCOME_SIGN_KEY": "private-error"}, "pc", raw="authToken=synthetic-only")
            self.assertEqual(caught.exception.status_code, 503)
            self.assertNotIn("private-error", caught.exception.detail)
            send.assert_called_once()
            self.assertNotIn("synthetic-only", str(send.call_args.args))
            self.assertNotIn("private-error", str(send.call_args.args))
            self.assertEqual(set(send.call_args.kwargs["env"]), {"PATH"})

    def test_config_modes_never_mix(self):
        self.assertEqual(payments.invoke({}, "info")["body"]["mode"], "off")
        self.assertEqual(payments.invoke({"HWT_PAYMENTS": "live"}, "info")["body"]["mode"], "off")
        config = {"HWT_PAYMENTS":"live", "WELCOME_MID":"fixture", "WELCOME_SIGN_KEY":"secret"}
        self.assertEqual(payments.invoke(config, "info")["body"], {"mode":"live","recurring":False})
        self.assertEqual(php_run("""
            $cfg = new Config(['HWT_PAYMENTS'=>'test']);
            echo json_encode([$cfg->mid, $cfg->billingMid, $cfg->host('api'), $cfg->recurring]);
        """), ["welcometst", "wpaybill01", "tpayapi.paywelcome.co.kr", True])
        self.assertEqual(payments.invoke({"HWT_PAYMENTS":"yes"}, "info")["status"], 503)

    def test_korean_calendar_periods(self):
        values = php_run("""
            $day = fn($s) => new DateTimeImmutable($s, new DateTimeZone('Asia/Seoul'));
            $next = nextPeriod($day('2026-01-31'), 'monthly');
            echo json_encode([dayString($next,-1),dayString($next),dayString(nextPeriod($next,'monthly',31)),
                dayString(nextPeriod($day('2028-02-29'),'yearly')),
                dayString(nextPeriod($day('2026-12-15'),'monthly')),
                dayString(new DateTimeImmutable('2026-01-31T23:30:00Z')),
                dayKst($day('2026-02-01'))->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d H:i')]);
        """)
        self.assertEqual(values, ["2026-02-27","2026-02-28","2026-03-31","2029-02-28","2027-01-15",
                                  "2026-02-01","2026-01-31 15:00"])

    def test_pg_urls_and_billkey_sealing(self):
        urls = ["https://tstdpay.paywelcome.co.kr/api/payAuth", "https://tmobile.paywelcome.co.kr/smart/approve",
                "http://tstdpay.paywelcome.co.kr/x", "https://paywelcome.co.kr.evil.example/x",
                "https://evil.example/x", "https://user@tstdpay.paywelcome.co.kr/x",
                "https://tstdpay.paywelcome.co.kr:8443/x", "", None]
        key = hashlib.sha256(b"factaiwrite-test-mode-billing-keys-only").digest()
        old = b"A"*12 + AESGCM(key).encrypt(b"A"*12, b"fixture-only", b"factai-billkey")
        allowed, recovered, sealed, tamper = php_run("""
            $cfg = new Config(['HWT_PAYMENTS'=>'test']);
            $pg = new Gateway($cfg, welcomeClient(...));
            $allowed = array_map(fn($u) => $pg->accepts($u,'std') || $pg->accepts($u,'mobile'), $in['urls']);
            $sealed = $cfg->seal('fixture-only');
            $tamper = false;
            try { $cfg->open('AAAA'.substr($sealed,4)); } catch (RuntimeException) { $tamper=true; }
            echo json_encode([$allowed,$cfg->open($in['old']),$sealed,$tamper]);
        """, {"urls":urls, "old":base64.b64encode(old).decode()})
        self.assertEqual(allowed, [True,True] + [False]*7)
        self.assertEqual(recovered, "fixture-only")
        self.assertTrue(tamper)
        raw = base64.b64decode(sealed)
        self.assertEqual(AESGCM(key).decrypt(raw[:12],raw[12:],b"factai-billkey"), b"fixture-only")

    def test_site_origin_selection(self):
        from web_starter.config import request_site, site_origins
        main, sites = site_origins({"HWT_PUBLIC_ORIGIN": "https://factai.co.kr/",
                                    "HWT_SITE_ORIGINS": "https://factaiwrite.web.app, https://factai.co.kr"})
        self.assertEqual((main, sites), ("https://factai.co.kr", ("https://factai.co.kr", "https://factaiwrite.web.app")))
        self.assertEqual(request_site({"x-fh-requested-host": "factaiwrite.web.app"}, main, sites), "https://factaiwrite.web.app")
        self.assertEqual(request_site({"x-forwarded-host": "evil.example"}, main, sites), main)
        self.assertEqual(request_site({}, main, sites), main)
        self.assertEqual(site_origins({})[0], "https://factaiwrite.web.app")


@unittest.skipUnless(PHP, "requires PHP 8.2+ CLI with curl")
class GatewayAndAuth(unittest.TestCase):
    def setUp(self):
        self.backend = FakeBackend()
        self.backend._db = SimpleNamespace(project="demo-hwt")
        cfg = {"HWT_PAYMENTS": "test", "PAYMENTS_JOB_AUDIENCE": "aud",
                                               "PAYMENTS_SCHEDULER_SA": "sched@factaiwrite.iam.gserviceaccount.com"}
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
        # Verified success with an actual query is covered by the emulator suite.


if __name__ == "__main__":
    unittest.main()
