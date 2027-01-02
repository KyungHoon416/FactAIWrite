"""Local catalogue, admin-only writes, public filtering and cache invalidation."""
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from scripts.seed_plans import PLANS, review_pack
from web_starter.accounts import build_router
from web_starter.members import MemberStore


def catalogue_client():
    docs = {}
    for code, raw in PLANS.items():
        plan = deepcopy(raw)
        prices = {k: plan.pop(k) for k in ("monthly", "yearly")}
        docs["plans/" + code] = dict(plan, prices=prices, currency="KRW",
                                     version=1, active=True, example=True)
    docs["plans/review20"] = review_pack()

    class Ref:
        def __init__(self, path=""):
            self.path = path

        def document(self, key=None):
            return Ref(self.path + "/" + (key or str(len(docs))))

        def collection(self, key):
            return Ref(key)

        def stream(self, **kwargs):
            for path, value in list(docs.items()):
                if path.startswith(self.path + "/"):
                    yield SimpleNamespace(id=path.split("/")[1], to_dict=lambda d=value: deepcopy(d))

        def get(self, **kwargs):
            return SimpleNamespace(to_dict=lambda: deepcopy(docs.get(self.path)))

        def transaction(self):
            return self

        def set(self, ref, value):
            docs[ref.path] = deepcopy(value)

        create = set

    db = Ref()
    members = MemberStore(db)
    backend = SimpleNamespace(_db=db, members=members,
                              plans=lambda: [dict(doc.to_dict(), code=doc.id) for doc in db.collection("plans").stream()],
                              verify=lambda uid: dict(uid=uid, role="admin" if uid == "admin" else "member"))
    app = FastAPI()
    app.include_router(build_router(lambda: backend))
    return TestClient(app), docs, members


def settings(plan):
    return dict(name=plan["name"], description=plan["description"], prices=deepcopy(plan["prices"]),
                limits={k: plan["limits"][k] for k in ("monthlyReviews", "monthlyChars", "maxCharsPerReview")})


def test_manage_catalogue():
    client, docs, members = catalogue_client()
    path = "/api/admin/plans"
    admin = {"Authorization": "Bearer admin"}
    member = {"Authorization": "Bearer member"}
    plus = docs["plans/plus"]
    changes = settings(plus)
    changes["prices"]["monthly"] = 12400
    changes["limits"]["monthlyReviews"] = 450
    edit = dict(version=1, active=True, settings=changes)
    assert members.plan("plus")["limits"]["monthlyReviews"] == 300
    assert len(client.get("/api/plans").json()["plans"]) == 4
    for headers, status in [({}, 401), (member, 403)]:
        assert client.get(path, headers=headers).status_code == status
        assert client.put(path + "/plus", headers=headers, json=edit).status_code == status
        assert client.post(path, headers=headers, json=edit).status_code == status
    with patch("google.cloud.firestore.transactional", lambda f: f):
        def put(code, body):
            return client.put(path + "/" + code, headers=admin, json=body)

        assert put("plus", dict(edit, example=False)).status_code == 422
        assert put("plus", dict(edit, settings=dict(changes, prices={"monthly": 0, "yearly": 9900}))).status_code == 422
        assert put("plus", dict(edit, settings=dict(changes, prices={"monthly": 1.2, "yearly": 9900}))).status_code == 422
        assert put("free", dict(edit, settings=dict(changes, name="Free"))).status_code == 422
        assert put("plus", edit).json()["version"] == 2
        assert docs["plans/plus"]["limits"]["maxDocuments"] == plus["limits"]["maxDocuments"]
        assert members.plan("plus")["limits"]["monthlyReviews"] == 450
        assert put("plus", edit).status_code == 409
        assert client.get("/api/plans").json()["plans"][1]["prices"]["monthly"] == 12400
        docs["memberPrices/member"] = {"prices": {"plus_monthly": 8000}}
        assert client.get("/api/account/plans", headers=member).json()["plans"][1]["prices"]["monthly"] == 8000
        assert put("plus", dict(version=2, active=False)).status_code == 200
        assert "plus" not in {p["code"] for p in client.get("/api/plans").json()["plans"]}
        assert not client.get(path, headers=admin).json()["plans"][1]["active"]
        assert put("plus", dict(version=3, active=True)).status_code == 200
        pack = dict(name="교정 20회권", prices={"once": 5500}, description="20회 충전")
        assert put("review20", dict(edit, settings=dict(pack, units=500))).status_code == 422
        assert put("review20", dict(edit, settings=pack)).json()["units"] == 20
        assert docs["plans/review20"]["taxType"] == "vat_included"
        new = dict(edit, version=0, active=False, settings=dict(changes, name="새 상품"))
        created = client.post(path, headers=admin, json=new)
        assert created.status_code == 201
        assert created.json()["example"] and not created.json()["active"]
        assert client.post(path, headers=admin, json=new).status_code == 409
        assert len([k for k in docs if k.startswith("adminAuditLogs/")]) == 5


def test_catalogue_refresh_after_write_on_another_instance():
    client, docs, members = catalogue_client()
    def monthly():
        return next(p for p in client.get("/api/plans").json()["plans"] if p["code"] == "plus")["prices"]["monthly"]
    assert monthly() == 9900
    assert members.plan("plus")["limits"]["monthlyReviews"] == 300
    docs["plans/plus"]["prices"]["monthly"] = 12500
    docs["plans/plus"]["limits"]["monthlyReviews"] = 480
    assert monthly() == 12500
    assert members.plan("plus")["limits"]["monthlyReviews"] == 480


def test_faq_publication():
    client, docs, _ = catalogue_client()
    path = "/api/admin/faqs"
    admin = {"Authorization": "Bearer admin"}
    def questions(section):
        return client.get("/api/faqs", params={"section": section}).json()["items"]
    home, help_items = questions("home"), questions("help")
    assert len(home) == 3 and len(help_items) == 6
    original = client.get(path, headers=admin).json()
    assert original["version"] == 0 and len(original["items"]) == 9
    target = path + "/" + help_items[0]["id"]
    change = dict(version=0, title="새 질문", body="새 답변", section="help", live=True)
    for headers, status in [({}, 401), ({"Authorization": "Bearer member"}, 403)]:
        assert client.get(path, headers=headers).status_code == status
        assert client.put(target, headers=headers, json=change).status_code == status
        assert client.post(path, headers=headers, json=change).status_code == status
    with patch("google.cloud.firestore.transactional", lambda f: f):
        assert client.put(target, headers=admin, json=dict(change, section="home")).status_code == 422
        assert client.put(target, headers=admin, json=dict(change, body=" ")).status_code == 422
        assert client.put(target, headers=admin, json=change).json()["version"] == 1
        assert questions("help")[0]["body"] == "새 답변"
        assert client.put(target, headers=admin, json=change).status_code == 409
        assert client.put(target, headers=admin, json=dict(change, version=1, live=False)).status_code == 200
        assert questions("help") == help_items[1:]
        assert questions("home") == home
        assert client.post(path, headers=admin, json=dict(change, version=2, section="home")).status_code == 201
        assert questions("home")[-1]["title"] == "새 질문"
        assert docs["siteContent/faqs"]["version"] == 3
