"""Administrator edits to the same plan documents used for grants and checkout."""
from datetime import datetime, timezone
from uuid import uuid4

from fastapi import Depends, HTTPException, Path, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr


class MonthlyLimits(BaseModel):
    model_config = ConfigDict(extra="forbid")
    monthlyReviews: StrictInt = Field(gt=0, le=999_999_999)
    monthlyChars: StrictInt = Field(gt=0, le=999_999_999)
    maxCharsPerReview: StrictInt = Field(gt=0, le=999_999_999)


class PlanSettings(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: StrictStr = Field(min_length=1, max_length=36)
    description: StrictStr = Field(max_length=500)
    prices: dict[str, StrictInt]
    limits: MonthlyLimits | None = None


class PlanWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: StrictInt = Field(ge=0)
    active: StrictBool
    settings: PlanSettings | None = None  # omitted for a visibility-only change


def plan_view(data):
    keys = ("code", "name", "description", "currency", "prices", "limits",
            "example", "sortOrder", "kind", "units", "updatedAt")
    return {**{k: data[k] for k in keys if k in data},
            "version": data.get("version", 0), "active": bool(data.get("active"))}


def apply_settings(code, plan, settings):
    pack = plan.get("kind") == "review_pack"
    if plan.get("currency") != "KRW" or pack != (settings.limits is None):
        raise HTTPException(422, "상품 종류와 통화는 변경할 수 없습니다.")
    prices = settings.prices
    if set(prices) != ({"once"} if pack else {"monthly", "yearly"}):
        raise HTTPException(422, "결제 주기별 가격을 확인해 주세요.")
    if not all(0 <= value <= 999_999_999 for value in prices.values()):
        raise HTTPException(422, "가격은 0~999,999,999원 범위에서 입력하세요.")
    if code == "free" and any(prices.values()):
        raise HTTPException(422, "기본 무료 요금제는 0원이어야 합니다.")
    if (pack or code in ("plus", "team") or (code != "free" and plan.get("example") is False)) and not all(prices.values()):
        raise HTTPException(422, "결제 상품의 금액은 1원 이상이어야 합니다.")
    if settings.limits:
        limits = settings.limits
        if limits.maxCharsPerReview > limits.monthlyChars:
            raise HTTPException(422, "1회 최대 글자 수는 월 글자 수를 넘을 수 없습니다.")
        plan["limits"] = {**plan.get("limits", {}), **limits.model_dump()}
    plan.update(name=settings.name, description=settings.description,
                prices={**plan.get("prices", {}), **prices})


def add_routes(router, ctx, invalidate):
    @router.get("/api/admin/plans")
    def catalogue(response: Response, token=Depends(ctx.admin)):
        response.headers["Cache-Control"] = "private, no-store"
        rows = sorted(ctx.backend().plans(), key=lambda p: p.get("sortOrder", 0))
        return {"plans": [plan_view(p) for p in rows]}

    def save(req, token, code=None):
        from google.cloud import firestore

        backend = ctx.backend()
        db = backend._db
        plans = db.collection("plans")
        creating = code is None
        if creating:
            if req.version or not req.settings:
                raise HTTPException(422, "새 요금제 정보를 입력하세요.")
            code = "custom_" + uuid4().hex[:13]
        ref = plans.document(code)
        audit = db.collection("adminAuditLogs").document()

        @firestore.transactional
        def commit(tx):
            items = {d.id: d.to_dict() for d in plans.stream(transaction=tx)}
            old = items.get(code)
            if not creating and old is None:
                raise HTTPException(404, "요금제가 없습니다.")
            if (creating and old is not None) or (old or {}).get("version", 0) != req.version:
                raise HTTPException(409, "다른 관리자가 수정했습니다. 목록을 새로 불러와 주세요.")
            if old is None:
                # New codes are never enabled for PG checkout by a catalogue write.
                plan = {"currency": "KRW", "example": True, "features": [],
                        "sortOrder": max((p.get("sortOrder", 0) for p in items.values()), default=-1) + 1}
            else:
                plan = dict(old)
            if req.settings:
                if any(k != code and p.get("name", "").strip().casefold() == req.settings.name.casefold()
                       for k, p in items.items()):
                    raise HTTPException(409, "이미 사용 중인 요금제명입니다.")
                apply_settings(code, plan, req.settings)
            plan.update(active=req.active, version=req.version + 1, updatedAt=datetime.now(timezone.utc))
            tx.set(ref, plan)
            tx.create(audit, {"actorUid": token["uid"], "action": "plan_create" if creating else "plan_update",
                              "planCode": code, "before": old, "after": plan, "at": firestore.SERVER_TIMESTAMP})
            return plan_view({**plan, "code": code})

        result = commit(db.transaction())
        invalidate()
        return result

    @router.put("/api/admin/plans/{code}")
    def update(req: PlanWrite, code: str = Path(pattern=r"^[a-z0-9_-]{1,20}$"), token=Depends(ctx.admin)):
        return save(req, token, code)

    @router.post("/api/admin/plans", status_code=201)
    def create(req: PlanWrite, token=Depends(ctx.admin)):
        return save(req, token)
