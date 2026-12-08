"""Admin model release endpoints: list deployable versions, deploy, roll back.

Mounted only with member accounts (the admin custom claim is required). Only a
frozen baseline or a registry entry whose evaluation gate passed, present in
this image with its registered SHA-256, can be activated. Every change is
appended to the release history together with the admin uid and reason.
"""
from typing import Literal

from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictStr

REASONS = {
    "unknown_version": "등록되지 않은 모델 버전입니다.",
    "evaluation_gate_not_passed": "평가 기준을 통과하지 못한 버전은 배포할 수 없습니다.",
    "weights_not_in_this_image": "이 서버 이미지에 포함되지 않은 모델입니다.",
    "weights_hash_mismatch": "모델 가중치가 레지스트리와 일치하지 않습니다.",
    "no_previous_release": "되돌릴 이전 배포 기록이 없습니다.",
}


class DeployRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    version: StrictStr = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_:.-]+$")
    reason: StrictStr = Field(min_length=2, max_length=200)
    confirm: Literal[True]


class RollbackRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    reason: StrictStr = Field(min_length=2, max_length=200)
    confirm: StrictBool


def _releases():
    try:
        from hwt_orchestrator import releases
    except ImportError:
        raise HTTPException(503, "신경망 교정 단계가 이 서버에 설치되어 있지 않습니다.") from None
    return releases


def add_routes(router, ctx):
    @router.get("/api/admin/models/versions", summary="배포 가능한 모델 버전과 이력 (관리자)")
    def versions(token=Depends(ctx.admin)):
        releases = _releases()
        return {"family": releases.FAMILY, "active": releases.active_version(), "store": releases.store_kind(),
                "targets": releases.targets(), "history": releases.history()}

    @router.post("/api/admin/models/deploy", summary="모델 버전 활성화 (관리자)")
    def deploy(req: DeployRequest, token=Depends(ctx.admin)):
        releases = _releases()
        try:
            record = releases.deploy(req.version, token["uid"], req.reason)
        except ValueError as exc:
            raise HTTPException(409, REASONS.get(str(exc), "배포할 수 없는 버전입니다.")) from None
        except Exception:
            raise HTTPException(503, "배포 상태를 저장하지 못했습니다.") from None
        return {"release": record, "active": releases.active_version()}

    @router.post("/api/admin/models/rollback", summary="직전 모델 버전으로 되돌리기 (관리자)")
    def rollback(req: RollbackRequest, token=Depends(ctx.admin)):
        if not req.confirm:
            raise HTTPException(422, "입력값 또는 편집 선택을 확인해 주세요.")
        releases = _releases()
        try:
            record = releases.rollback(token["uid"], req.reason)
        except ValueError as exc:
            raise HTTPException(409, REASONS.get(str(exc), "되돌릴 수 없습니다.")) from None
        except Exception:
            raise HTTPException(503, "배포 상태를 저장하지 못했습니다.") from None
        return {"release": record, "active": releases.active_version()}
