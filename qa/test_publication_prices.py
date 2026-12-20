"""Exercise actual routers with in-memory Firestore documents, no PG calls."""
from types import SimpleNamespace
from unittest.mock import patch
from fastapi import FastAPI
from fastapi.testclient import TestClient
from web_starter.accounts import build_router


def test_admin_changes():
    plan = dict(active=True, currency="KRW", prices={"monthly": 9900}, code="plus")
    docs = {"plans/plus": plan, "users/a": {"status": "active"}}

    class Ref:
        def __init__(self, path=""):
            self.path = path

        def document(self, key="auto"):
            return Ref((self.path + "/" + key).strip("/"))

        collection = document

        def get(self, **kwargs):
            return SimpleNamespace(to_dict=lambda: docs.get(self.path))

        def transaction(self):
            return self

        def set(self, ref, value):
            docs[ref.path] = value

        create = set

    backend = SimpleNamespace(_db=Ref(), plans=lambda: [plan],
                              verify=lambda uid: dict(uid=uid, role="admin" if uid == "admin" else "member"))
    app = FastAPI()
    app.include_router(build_router(lambda: backend))
    client = TestClient(app)
    admin = {"Authorization": "Bearer admin"}
    member = {"Authorization": "Bearer a"}
    price = "/api/admin/accounts/a/prices"
    policy = "/api/admin/published-policies/terms"
    public = "/api/published-policies/terms"
    body = dict(version=0, changes=[dict(index=0, source="title", text="new title")])
    data = dict(product="plus_monthly", version=0, amount=7500, reason="test")
    with patch("google.cloud.firestore.transactional", lambda f: f):
        for path, payload in [(price, data), (policy, body)]:
            assert client.put(path, json=payload).status_code == 401
            assert client.put(path, headers=member, json=payload).status_code == 403
            assert client.put(path, headers=admin, json=payload).status_code == 200
            assert client.put(path, headers=admin, json=payload).status_code == 409
        assert client.get(public).json() == dict(body, version=1)
        assert client.get(public).headers["cache-control"] == "no-store"
        for uid, amount in [("a", 7500), ("b", 9900)]:
            result = client.get("/api/account/plans", headers={"Authorization": "Bearer " + uid})
            assert result.json()["plans"][0]["prices"]["monthly"] == amount
        assert client.put(price, headers=admin, json=dict(data, version=1, amount=-1)).status_code == 422
        assert client.put(price, headers=admin, json=dict(data, version=1, amount=None)).json()["prices"] == {}
