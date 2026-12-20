"""Per-account prices for new orders, independent of grants and existing payments."""
from typing import Literal, Optional
from fastapi import Depends, HTTPException, Path, Response
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr
from web_starter.accounts import UID_PATTERN

Product = Literal["plus_monthly", "plus_yearly", "team_monthly", "team_yearly", "review20_once"]


class PriceChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: StrictInt = Field(ge=0)
    product: Product
    amount: Optional[StrictInt] = Field(gt=0, le=999999999)
    reason: StrictStr = Field(min_length=1, max_length=200, pattern=r"\S")


def personalized(plans, prices):
    # Never mutate the global catalogue cache.
    return [{**p, "prices": {cycle: prices.get(p["code"] + "_" + cycle, amount)
                              for cycle, amount in p.get("prices", {}).items()}} for p in plans]


def add_routes(router, ctx, catalogue):
    def current(uid, response):
        response.headers["Cache-Control"] = "private, no-store"
        doc = ctx.backend()._db.collection("memberPrices").document(uid).get().to_dict()
        return doc or {"version": 0, "prices": {}}

    @router.get("/api/account/plans")
    def mine(response: Response, token=Depends(ctx.claims)):
        prices = current(token["uid"], response)["prices"]
        return {"plans": personalized(catalogue()["plans"], prices)}

    @router.get("/api/admin/accounts/{uid}/prices")
    def read(response: Response, uid: str = Path(pattern=UID_PATTERN), token=Depends(ctx.admin)):
        return {**current(uid, response), "plans": catalogue()["plans"]}

    @router.put("/api/admin/accounts/{uid}/prices")
    def update(req: PriceChange, uid: str = Path(pattern=UID_PATTERN), token=Depends(ctx.admin)):
        from google.cloud import firestore
        db = ctx.backend()._db
        ref = db.collection("memberPrices").document(uid)
        code, cycle = req.product.split("_")
        audit = db.collection("adminAuditLogs").document()

        @firestore.transactional
        def save(tx):
            user = db.collection("users").document(uid).get(transaction=tx).to_dict()
            if not user or user.get("status", "active") != "active":
                raise HTTPException(409, "활성 회원을 확인해 주세요.")
            plan = db.collection("plans").document(code).get(transaction=tx).to_dict() or {}
            if req.amount is not None and (not plan.get("active") or plan.get("currency") != "KRW"
                                          or not plan.get("prices", {}).get(cycle)):
                raise HTTPException(409, "판매 중인 상품을 확인해 주세요.")
            old = ref.get(transaction=tx).to_dict() or {"version": 0, "prices": {}}
            if old["version"] != req.version:
                raise HTTPException(409, "금액이 변경되었습니다. 창을 다시 열어 주세요.")
            prices = dict(old["prices"])
            before = prices.pop(req.product, None)
            if req.amount is not None:
                prices[req.product] = req.amount
            data = {"prices": prices, "version": req.version + 1}
            tx.set(ref, data)
            tx.set(audit, {"actorUid": token["uid"], "targetUid": uid, "action": "member_price",
                           "previous": before, **req.model_dump(), "at": firestore.SERVER_TIMESTAMP})
            return data

        return save(db.transaction())
