from datetime import datetime, timezone
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient

from web_starter.accounts import build_router
from web_starter.members import MemberStore, Missing


def doc(key, **fields):
    return SimpleNamespace(id=key, exists=True, to_dict=lambda: fields)


class MemberHistory(TestCase):
    def test_order_join_and_paging(self):
        db = Mock()
        store = MemberStore(db)
        payments = db.collection.return_value
        query = payments.where.return_value.order_by.return_value
        end = datetime(2027, 1, 31, 15, tzinfo=timezone.utc)
        first = doc("p1", uid="a", planCode="plus", amount=7500, status="paid", orderId="one",
                    paidAt=end, refundedAmount=1500, tid="private")
        second = doc("p2", uid="a", planCode="review20", amount=5000, status="paid", orderId="two")
        query.limit.return_value.stream.return_value = [first, second]
        db.get_all.return_value = [doc("one", uid="a", planName="Plus", periodEnd=end, private="secret")]
        result = store.payment_history("a", None, limit=1)
        self.assertEqual(result["next_cursor"], "p1")
        item, = result["payments"]
        self.assertEqual(item["amount"], 7500)
        self.assertEqual(item["expires_at"], end.isoformat())
        self.assertEqual(item["status"], "partial_refund")
        self.assertNotIn("private", str(item))
        payments.document.return_value.get.return_value = first
        query.start_after.return_value.limit.return_value.stream.return_value = [second]
        db.get_all.return_value = [doc("two", uid="other", periodEnd=end, planName="unrelated")]
        page = store.payment_history("a", "p1", limit=1)
        self.assertNotIn("next_cursor", page)
        self.assertIsNone(page["payments"][0]["expires_at"])
        self.assertIsNone(page["payments"][0]["name"])
        with self.assertRaises(Missing):
            store.payment_history("b", "p1")

    def test_admin_only(self):
        store = Mock()
        store.payment_history.return_value = {"payments":[]}
        backend = SimpleNamespace(members=store, verify=lambda role:dict(role=role,uid="a"))
        app = FastAPI()
        app.include_router(build_router(lambda:backend))
        client = TestClient(app)
        path = "/api/admin/accounts/member/payments"
        self.assertEqual(client.get(path).status_code, 401)
        self.assertEqual(client.get(path, headers={"Authorization":"Bearer member"}).status_code, 403)
        store.payment_history.assert_not_called()
        self.assertEqual(client.get(path, headers={"Authorization":"Bearer admin"}).json(), {"payments":[]})
        store.payment_history.assert_called_once_with("member", None)
