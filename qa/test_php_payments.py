"""TLS tests of the PHP gateway against a local server with a temporary certificate."""
import hashlib
import os
from unittest.mock import patch
import unittest

from fastapi import HTTPException

from qa import test_payments_emulator as flows
from qa.php_gateway_fixture import PHP, loopback, php_run
from web_starter import payments


@unittest.skipUnless(PHP, "requires PHP 8.2+ CLI with curl")
class PhpTransport(unittest.TestCase):
    def setUp(self):
        self.pg = flows.FakePG()
        self.pg.oid, self.pg.amount = "sample", 9900
        client = loopback(self, self.pg)
        client.start()
        self.addCleanup(client.stop)

    def send(self, url, fields):
        return php_run("""
            try {
                $body = welcomePost(fixtureClient($in['url'], true), $in['fields']);
                echo json_encode(json_decode($body,true));
            } catch (InvalidArgumentException) {
                echo json_encode('invalid');
            } catch (RuntimeException $e) {
                echo json_encode($e->getCode());
            }
        """, {"url":url, "fields":fields})

    def test_pc_socket_six_fields_signed_once(self):
        fields = dict(authToken=flows.AUTH_TOKEN, mid="synthetic", charset="UTF-8", format="JSON", timestamp="1700000000001")
        self.assertEqual(self.send(flows.STD + "/api/payAuth", fields)["resultCode"], "0000")
        [(url, sent)] = self.pg.calls
        self.assertEqual(url, flows.STD + "/api/payAuth")
        expected = hashlib.sha256(f"authToken={flows.AUTH_TOKEN}&timestamp=1700000000001".encode()).hexdigest()
        self.assertEqual(sent, dict(fields, signature=expected))
        self.assertEqual(self.pg.requests, [("HTTP/1.0", "close", "application/x-www-form-urlencoded")])

    def test_missing_php_never_falls_back_to_another_transport(self):
        with patch.dict(os.environ, {"HWT_PHP_BIN": "/nonexistent/php-fixture"}):
            with self.assertRaises(HTTPException) as error:
                payments.invoke({}, "pc")
            self.assertEqual(error.exception.status_code, 503)
        self.assertEqual(self.pg.paths, [])

    def test_mobile_euc_kr(self):
        result = php_run("""
            $gateway = new Gateway(new Config(['HWT_PAYMENTS'=>'test']), fixtureClient(...));
            echo json_encode($gateway->mobile($in['url'], 'fixture', 'fixture'));
        """, {"url":flows.MOB+"/mobile-encoding"})
        self.assertEqual(result["P_RMESG1"], "승인")

    def test_redirect_and_oversize_response_do_not_retry(self):
        for path, code in (("/redirect", 22), ("/large", 23)):
            self.assertEqual(self.send(flows.STD + path, {"mid":"synthetic"}), code)
        self.assertEqual(self.pg.paths, ["/redirect", "/large"])
        self.assertEqual(self.pg.calls, [])

    def test_socket_rejects_truncated_or_conflicting_responses(self):
        for path in ("/truncated", "/conflicting"):
            self.assertEqual(self.send(flows.STD + path, {"mid": "synthetic"}), 56)
        self.assertEqual(self.pg.paths, ["/truncated", "/conflicting"])

    def test_socket_accepts_http10_close_delimited_body(self):
        self.assertEqual(self.send(flows.STD + "/close", {"mid": "synthetic"}), {"resultCode": "0000"})

    def test_invalid_pc_request_stops_before_post(self):
        self.assertEqual(self.send(flows.STD+"/api/payAuth", {"authToken":"synthetic","timestamp":"bad"}), "invalid")
        self.assertEqual(self.pg.paths, [])

    def test_certificate_hostname_and_untrusted_url(self):
        self.assertEqual(self.send("https://wrong.paywelcome.co.kr/api/payAuth", {"mid":"synthetic"}), 35)
        self.assertEqual(self.send("https://example.invalid/", {}), "invalid")
        self.assertEqual(self.pg.calls, [])
