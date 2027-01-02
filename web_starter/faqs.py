"""Public FAQ and admin-only editing. Only plain text is stored."""
from datetime import datetime, timezone
from typing import Literal
from uuid import uuid4

from fastapi import Depends, HTTPException, Path, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr

Section = Literal["help", "home"]
DEFAULTS = [
    dict(id="help-1", section="help", live=True,
         title='파일을 열면 바로 서버로 보내나요?',
         body='파일의 글자는 브라우저에서 읽습니다. 기본 교정을 누르고 전송에 동의하면 원문, 문서 유형과 보호할 표현을 보냅니다. 파일 자체는 전송하지 않습니다. PDF와 DOCX는 본문 추출 과정에서 줄바꿈이나 표의 순서가 달라질 수 있으니 먼저 확인하세요.'),
    dict(id="help-2", section="help", live=True,
         title='원문을 바꾸면 이전 결과를 사용할 수 있나요?',
         body='원문이나 문서 유형, 보호 표현 등 설정이 달라지면 다시 분석해야 합니다. 이전 선택과 확정 결과는 초기화됩니다. 화면 메뉴를 이동하는 것만으로 현재 편집 입력이 지워지지는 않습니다.'),
    dict(id="help-3", section="help", live=True,
         title='어떤 모델이 사용됐나요?',
         body='교정을 마치고 신경망 정보 화면에서 모델별 실행 내역을 확인할 수 있어요. 문서에 따라 호출되는 모델은 달라집니다.'),
    dict(id="help-4", section="help", live=True,
         title='제안이 없거나 일부 문장이 생략됐어요.',
         body='편집실에는 문체와 띄어쓰기 제안만 표시합니다. 보호할 표현과 겹치는 수정안은 제외됩니다.'),
    dict(id="help-5", section="help", live=True,
         title='문서는 어디에 저장되나요?',
         body='원문과 교정문은 저장하지 않습니다. 필요한 결과는 편집실에서 복사하세요.'),
    dict(id="help-6", section="help", live=True,
         title='연결 오류나 검증 실패가 나오면 어떻게 하나요?',
         body='원문이 그대로 있는지 확인하고 연결 상태를 점검한 뒤 다시 시도하세요. 결과가 확정되지 않았다면 복사를 사용할 수 없습니다. 문제가 반복되면 고객 지원에 오류 상황을 알려 주세요.'),
    dict(id="home-1", section="home", live=True,
         title='어떤 부분을 교정하나요?',
         body='FactAI가 자체 개발한 한국어 교정 엔진으로 장황한 표현과 어색한 문체, 띄어쓰기를 살펴봅니다. 교정한 문장이 원래 전하려던 뜻과 맞는지 확인한 뒤 사용해 주세요.'),
    dict(id="home-2", section="home", live=True,
         title='원래 표현을 그대로 둘 수도 있나요?',
         body='네. 원하는 교정 제안을 한 번 더 누르면 그 부분은 원래 표현으로 돌아가요. 미리보기에서 확인하고 원하는 변경만 적용하세요.'),
    dict(id="home-3", section="home", live=True,
         title='문서는 어떻게 처리되나요?',
         body='로그인 후 기본 교정을 누르고 매번 전송에 동의하면 원문, 문서 유형, 보호할 표현을 FactAI 서버에서 일시적으로 처리합니다. 문서는 저장하거나 모델 학습에 사용하지 않으며 외부 AI 서비스로 보내지 않습니다.'),
]


class Edit(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    version: StrictInt = Field(ge=0)
    section: Section
    title: StrictStr = Field(min_length=1, max_length=200)
    body: StrictStr = Field(min_length=1, max_length=3000)
    live: StrictBool


def catalogue(snapshot):
    return snapshot.to_dict() or {"version": 0, "items": DEFAULTS}


def add_routes(router, ctx):
    def reference():
        return ctx.backend()._db.collection("siteContent").document("faqs")

    @router.get("/api/faqs")
    def published(section: Section, response: Response):
        response.headers["Cache-Control"] = "no-store"
        entries = catalogue(reference().get())["items"]
        return {"items": [{k: x[k] for k in ("id", "title", "body")} for x in entries
                          if x["live"] and x["section"] == section]}

    @router.get("/api/admin/faqs")
    def read(response: Response, token=Depends(ctx.admin)):
        response.headers["Cache-Control"] = "private, no-store"
        return catalogue(reference().get())

    def save(req, token, key=None):
        from google.cloud import firestore

        db = ctx.backend()._db
        ref = reference()
        audit = db.collection("adminAuditLogs").document()

        @firestore.transactional
        def commit(tx):
            old = catalogue(ref.get(transaction=tx))
            if old["version"] != req.version:
                raise HTTPException(409, "다른 관리자가 먼저 저장했습니다. 최신 내용을 확인해 주세요.")
            items = list(old["items"])
            index = next((i for i, x in enumerate(items) if x["id"] == key), len(items))
            before = items[index] if index < len(items) else None
            if key and not before:
                raise HTTPException(404, "해당 질문을 찾을 수 없습니다.")
            if before and before["section"] != req.section:
                raise HTTPException(422, "기존 질문의 표시 위치를 변경할 수 없습니다.")
            if not before and len(items) >= 80:
                raise HTTPException(422, "FAQ는 최대 80개까지 등록할 수 있습니다.")
            entry = dict(req.model_dump(exclude={"version"}), id=key or uuid4().hex,
                         updatedAt=datetime.now(timezone.utc))
            items[index:index + 1] = [entry]
            if sum(len(x["body"].encode()) + len(x["title"].encode()) for x in items) > 850000:
                raise HTTPException(422, "FAQ 전체 분량을 줄여 주세요.")
            data = {"version": req.version + 1, "items": items}
            tx.set(ref, data)
            tx.create(audit, {"action": "faq_update" if before else "faq_create",
                              "actorUid": token["uid"], "before": before, "after": entry,
                              "version": data["version"], "at": firestore.SERVER_TIMESTAMP})
            return data

        return commit(db.transaction())

    @router.put("/api/admin/faqs/{key}")
    def update(req: Edit, key: str = Path(pattern=r"^[a-z0-9_-]{1,40}$"), token=Depends(ctx.admin)):
        return save(req, token, key)

    @router.post("/api/admin/faqs", status_code=201)
    def create(req: Edit, token=Depends(ctx.admin)):
        return save(req, token)
