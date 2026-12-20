from datetime import datetime, timedelta, timezone
from unittest import TestCase
from unittest.mock import Mock

from fastapi import HTTPException
from web_starter.accounts import _admin_row
from web_starter.members import MemberStore
from web_starter.plan_dates import active_grant, grant_end, payment_dates


class Dates(TestCase):
    def test_grant_boundary(self):
        end = grant_end("plus", "2099-12-31")
        self.assertEqual(end, datetime(2099, 12, 31, 15, tzinfo=timezone.utc))
        row = {"uid":"x", "planCode":"plus", "grantExpiresAt":end}
        self.assertEqual(active_grant(row, end - timedelta(microseconds=1)), "plus")
        self.assertEqual(active_grant(row, end), "free")
        self.assertEqual(_admin_row({"uid":"x", "planCode":"team"})["plan_code"], "team")
        self.assertIsNone(grant_end("free", None))
        for bad in [None, "2020-01-01", "2099-02-29", "bad"]:
            with self.assertRaises(HTTPException):
                grant_end("plus", bad)

    def test_subscription_priority(self):
        now = datetime.now(timezone.utc)
        db = Mock()
        sub = {"planCode":"team", "status":"active", "currentPeriodEnd":now + timedelta(days=1)}
        user = {"uid":"x", "planCode":"plus", "planSource":"admin_grant", "grantExpiresAt":now}
        store = MemberStore(db)
        store.plan = lambda code: {"limits":{}}
        store._user = Mock()
        store._user.return_value.get.return_value.to_dict.return_value = user
        db.collection.return_value.document.return_value.get.return_value.to_dict.return_value = sub
        self.assertEqual(_admin_row(user)["plan_code"], "free")
        self.assertEqual(store.entitlement("x")["plan_code"], "team")
        sub["currentPeriodEnd"] = now
        self.assertEqual(store.entitlement("x")["plan_code"], "free")
        user["grantExpiresAt"] = now + timedelta(days=2)
        self.assertEqual(store.entitlement("x")["plan_code"], "plus")
        dates = payment_dates({"planCode":"review20","paidAt":now}, sub, now)
        self.assertEqual(dates["subscription_state"], "expired")
        self.assertEqual(dates["subscription_plan"], "team")
        self.assertEqual(dates["paid_plan"], "review20")
