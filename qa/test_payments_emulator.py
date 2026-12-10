"""PaymentStore against the Firestore emulator: single claim, paid record, plan period. Run via qa/run_emulator_tests.sh."""
from datetime import datetime, timezone
import os
import unittest
import urllib.request

from web_starter import payments
from web_starter.members import MemberStore

EMULATOR = os.getenv("FIRESTORE_EMULATOR_HOST")
PROJECT = os.getenv("GCLOUD_PROJECT", "demo-hwt")


@unittest.skipUnless(EMULATOR, "Firestore emulator not running (use qa/run_emulator_tests.sh)")
class PaymentStoreOnFirestore(unittest.TestCase):
    def setUp(self):
        from google.cloud import firestore
        req = urllib.request.Request(
            f"http://{EMULATOR}/emulator/v1/projects/{PROJECT}/databases/(default)/documents", method="DELETE")
        urllib.request.urlopen(req).read()
        self.db = firestore.Client(project=PROJECT)
        self.db.collection("plans").document("plus").set(
            {"name": "Plus", "active": True, "version": 1, "prices": {"monthly": 9900, "yearly": 94800},
             "limits": {"monthlyReviews": 300}})
        self.db.collection("plans").document("free").set({"name": "Free", "active": True, "version": 1,
                                                          "limits": {"monthlyReviews": 3}})
        self.db.collection("users").document("u1").set({"displayName": "테스트", "planCode": "free"})
        self.members = MemberStore(self.db)
        self.store = payments.PaymentStore(self.db, firestore, self.members)

    def make(self, oid, cycle="monthly"):
        self.store.create_order(oid, {"uid": "u1", "planCode": "plus", "cycle": cycle, "mode": "one_time",
                                      "amount": 9900 if cycle == "monthly" else 94800, "currency": "KRW",
                                      "status": "created", "pgMode": "test"})

    def test_claim_once_record_and_extend_period(self):
        self.make("welcometst_1")
        order = self.store.claim("welcometst_1")
        self.assertEqual(order["amount"], 9900)
        self.assertIsNone(self.store.claim("welcometst_1"))            # second delivery cannot approve again
        now = datetime(2026, 12, 11, 3, 0, tzinfo=timezone.utc)
        end = self.store.record_paid("welcometst_1", order, {"tid": "TID1", "payMethod": "Card"}, now)
        self.assertEqual(end, datetime(2027, 1, 11, 3, 0, tzinfo=timezone.utc))
        pay = self.db.collection("payments").document("TID1").get().to_dict()
        self.assertEqual((pay["uid"], pay["amount"], pay["status"], pay["currency"]), ("u1", 9900, "paid", "KRW"))
        sub = self.db.collection("subscriptions").document("u1").get().to_dict()
        self.assertEqual((sub["status"], sub["planCode"], sub["autoRenew"]), ("active", "plus", False))
        self.assertEqual(self.store.order("welcometst_1")["status"], "paid")
        # existing admin reads keep working on the new records
        self.assertEqual(self.members.revenue(36500)["approved"], 9900)

        # a second pass for the same plan extends from the current end, not from today
        self.make("welcometst_2", "yearly")
        order2 = self.store.claim("welcometst_2")
        end2 = self.store.record_paid("welcometst_2", order2, {"tid": "TID2", "payMethod": "Card"}, now)
        self.assertEqual(end2, datetime(2028, 1, 11, 3, 0, tzinfo=timezone.utc))
        with self.assertRaises(Exception):                               # same tid cannot be recorded twice
            self.make("welcometst_3")
            self.store.record_paid("welcometst_3", self.store.claim("welcometst_3"), {"tid": "TID2"}, now)
        self.assertEqual([p["payment_id"] for p in self.store.history("u1")][:2] and
                         sorted(p["payment_id"] for p in self.store.history("u1")), ["TID1", "TID2"])


if __name__ == "__main__":
    unittest.main()
