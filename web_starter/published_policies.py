"""Versioned text overrides for the seven public notices. Never accept markup."""
from typing import Literal

from fastapi import Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, model_validator

Policy = Literal["privacy-policy", "terms", "payment-refund", "signup", "marketing", "advertising", "traffic"]


class Change(BaseModel):
    model_config = ConfigDict(extra="forbid")
    index: StrictInt = Field(ge=0, lt=5000)
    source: StrictStr = Field(min_length=1, max_length=12000)
    text: StrictStr = Field(min_length=1, max_length=12000)


class Publication(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: StrictInt = Field(ge=0)
    changes: list[Change] = Field(max_length=1000)

    @model_validator(mode="after")
    def validate_changes(self):
        if len({c.index for c in self.changes}) != len(self.changes):
            raise ValueError("duplicate index")
        if any(not c.text.strip() or not c.source.strip() for c in self.changes):
            raise ValueError("empty text")
        if sum(len(c.source) + len(c.text) for c in self.changes) > 60000:
            raise ValueError("document too long")
        return self


def add_routes(router, ctx):
    @router.get("/api/published-policies/{policy}", response_model=Publication)
    def read(policy: Policy, response: Response):
        response.headers["Cache-Control"] = "no-store"
        ref = ctx.backend()._db.collection("publishedPolicies").document(policy)
        return ref.get().to_dict() or {"version": 0, "changes": []}

    @router.put("/api/admin/published-policies/{policy}", response_model=Publication)
    def publish(policy: Policy, req: Publication, token=Depends(ctx.admin)):
        from google.cloud import firestore
        db = ctx.backend()._db
        ref = db.collection("publishedPolicies").document(policy)
        audit = db.collection("adminAuditLogs").document()

        @firestore.transactional
        def save(tx):
            old = ref.get(transaction=tx).to_dict() or {"version": 0, "changes": []}
            if old["version"] != req.version:
                raise HTTPException(409, "다른 관리자가 먼저 저장했습니다. 다시 열어 최신 내용을 확인해 주세요.")
            data = req.model_dump()
            data["version"] += 1
            tx.create(ref.collection("versions").document(str(data["version"])), {
                **data, "actorUid": token["uid"], "at": firestore.SERVER_TIMESTAMP})
            tx.set(ref, data)
            tx.set(audit, {"action": "policy_publish", "policyId": policy, "version": data["version"],
                           "actorUid": token["uid"], "at": firestore.SERVER_TIMESTAMP})
            return data

        return save(db.transaction())
