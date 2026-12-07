"""Local-only HWT service adapter; the frozen engine is never mounted as an API."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from pathlib import Path
import sys
import threading
from typing import Annotated, Any, Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictStr, field_validator, model_validator

from web_starter.config import load_deployment
from web_starter.security import Limits, LocalGateway

ROOT = Path(__file__).resolve().parents[1]
ENGINE_ROOT = ROOT / "hwt_engine_v50"
sys.path.insert(0, str(ENGINE_ROOT))
from clre.unified import VERSION

SERVICE_VERSION = "0.2.0"


class Review(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    text: StrictStr = Field(min_length=1, max_length=20000)
    genre: Literal["resume", "business", "academic", "general"] = "general"
    allow_structure: StrictBool = False
    generation_mode: Literal["off", "suggest"] = "off"
    required: list[Annotated[StrictStr, Field(min_length=1, max_length=20000)]] = Field(default_factory=list, max_length=100)

    @field_validator("text")
    @classmethod
    def usable_text(cls, value):
        if not value.strip():
            raise ValueError("empty text")
        try:
            value.encode("utf-8")
        except UnicodeEncodeError:
            raise ValueError("invalid Unicode") from None
        return value

    @model_validator(mode="after")
    def protected_spans(self):
        if any(term not in self.text for term in self.required):
            raise ValueError("required term missing")
        return self


class Accept(Review):
    source_sha256: StrictStr = Field(pattern=r"^[0-9a-f]{64}$")
    selected_ids: list[Annotated[StrictStr, Field(pattern=r"^[0-9a-f]{24}$")]] = Field(max_length=2000)

    @field_validator("selected_ids")
    @classmethod
    def unique_ids(cls, value):
        if len(set(value)) != len(value):
            raise ValueError("duplicate selection")
        return value


class ErrorResponse(BaseModel):
    detail: str = Field(description="입력 본문을 포함하지 않는 안전한 한국어 오류 문구")


class EditResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    start: int = Field(description="원문 Unicode code point 시작 인덱스")
    end: int = Field(description="원문 Unicode code point 끝 인덱스(미포함)")
    original: str
    replacement: str
    reason: str
    rule: str
    structure: bool
    unit: int
    paragraph: int
    preview_start: int | None = Field(description="기본 미리보기 또는 적용 결과의 시작 위치; 미선택 생성 제안은 null")
    preview_end: int | None = Field(description="기본 미리보기 또는 적용 결과의 끝 위치; 미선택 생성 제안은 null")
    source: Literal["rule", "generator"]
    default_selected: bool


class GenerationSummary(BaseModel):
    status: Literal["disabled", "complete", "partial", "budget_exceeded", "unavailable"]
    mode: Literal["off", "suggest"]
    attempted: int
    suggested: int
    rejected: int
    skipped: int
    limit: int
    max_unit_chars: int
    budget_seconds: float
    call_timeout_seconds: float
    model_version: str
    model_sha256: str | None
    failure: Literal["timeout", "busy", "model_unavailable"] | None
    rejection_counts: dict[str, int]
    skip_counts: dict[str, int]
    semantic_equivalence_verified: Literal[False]
    human_review_required: Literal[True]


class ReviewResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    version: str
    service_version: str
    generation_mode: Literal["off", "suggest"]
    generation: GenerationSummary
    original: str
    output: str = Field(description="검토 요청에서는 항상 원문")
    preview: str = Field(description="미확정 제안 미리보기; 사용자가 적용하기 전 원문을 변경하지 않음")
    edits: list[EditResponse]
    units: list[dict[str, Any]]
    context: dict[str, Any]
    source_sha256: str
    genre: str
    allow_structure: bool
    required: list[str]
    checks: dict[str, bool]
    status: Literal["review_required", "unchanged", "rolled_back"]
    applied: Literal[False]
    semantic_equivalence_verified: Literal[False]
    offset_unit: Literal["unicode_codepoint"]
    changed_units: int


class AcceptResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    status: Literal["user_selected", "rolled_back"]
    output: str
    edits: list[EditResponse]
    checks: dict[str, bool]
    applied: bool
    semantic_equivalence_verified: Literal[False]
    generation_mode: Literal["off", "suggest"] = "off"
    generation: GenerationSummary | None = None


class HealthResponse(BaseModel):
    status: Literal["ok"]
    engine_version: str
    service_version: str
    mode: Literal["local_demo", "hosted_demo"]
    # True only with member accounts, and then only after the member's explicit consent.
    document_storage: StrictBool
    feedback_collection: StrictBool
    accounts: Literal["off", "firebase"]
    beta_free: StrictBool


ERROR_DESCRIPTIONS = {
    400: "모호하거나 잘못된 HTTP 본문 길이",
    403: "로컬 peer/Host 또는 같은 출처 정책 위반",
    408: "요청 본문 수신 시간 초과",
    413: "요청 본문 256 KiB 초과",
    415: "application/json 이외의 Content-Type",
    422: "입력·원문 해시·선택 ID·구조 옵션 검증 실패",
    429: "프로세스 전체 요청 빈도 초과; Retry-After: 60",
    500: "안전하게 정제한 서비스 처리 오류",
    503: "엔진/모델 장애, 동시 처리 한도 또는 응답 대기 시간 초과",
}
POST_ERRORS = {code: {"model": ErrorResponse, "description": message}
               for code, message in ERROR_DESCRIPTIONS.items()}


def rule_review(text, genre, allow_structure, required, use_router=False, use_generator=False):
    # Lazy loading lets the UI and liveness endpoint survive a missing torch/model.
    from clre.unified_editorial import accept as engine_accept, review as engine_review
    report = engine_review(text, genre, allow_structure, required, use_router, use_generator)
    if allow_structure or not any(edit.get("structure") for edit in report["edits"]):
        return report
    # Frozen v5 has two frame rules that propose structure edits even when its
    # flag is false. Enforce the product option here, using the engine's own
    # selection transaction to compose and verify the remaining preview.
    selected = [edit["id"] for edit in report["edits"] if not edit.get("structure")]
    checked = engine_accept(text, selected, report["source_sha256"], genre,
                            allow_structure, required, use_router, use_generator)
    kept = checked["edits"]
    changed_units = {edit["unit"] for edit in kept}
    report.update(preview=checked["output"], edits=kept, checks=checked["checks"],
                  status="rolled_back" if checked["status"] == "rolled_back" else
                         "review_required" if kept else "unchanged",
                  changed_units=len(changed_units))
    for unit in report["units"]:
        if unit["status"] == "review_required" and unit["id"] not in changed_units:
            unit["status"] = "unchanged"
    return report


def review(text, genre, allow_structure, required, use_router=False, use_generator=False, generation_mode="off"):
    from web_starter.generation import augment
    report = rule_review(text, genre, allow_structure, required, False, False)
    return augment(report, generation_mode, SERVICE_VERSION)


def accept(text, selected_ids, source_sha256, genre, allow_structure, required,
           use_router=False, use_generator=False, generation_mode="off"):
    from clre.document_editor import source_hash
    from web_starter.generation import GenerationUnavailable, accept_selected
    if source_hash(text) != source_sha256 or len(set(selected_ids)) != len(selected_ids):
        raise ValueError("stale source or duplicate IDs")
    if generation_mode == "suggest":
        report = review(text, genre, allow_structure, required, False, False, generation_mode)
        try:
            return accept_selected(report, selected_ids)
        except GenerationUnavailable:
            raise HTTPException(503, "생성 제안을 다시 확인할 수 없습니다. 원문을 유지하고 다시 분석해 주세요.") from None
    from clre.unified_editorial import accept as engine_accept, review as engine_review
    if not allow_structure and selected_ids:
        report = engine_review(text, genre, allow_structure, required, use_router, use_generator)
        blocked = {edit["id"] for edit in report["edits"] if edit.get("structure")}
        if blocked.intersection(selected_ids):
            raise ValueError("structure changes disabled")
    result = engine_accept(text, selected_ids, source_sha256, genre, allow_structure,
                           required, False, False)
    for edit in result["edits"]:
        edit.update(source="rule", default_selected=True)
    return result


class EngineRunner:
    """Bound both running jobs and queue size, including jobs after HTTP timeout."""
    def __init__(self, limits):
        self.limits = limits
        self.slots = threading.BoundedSemaphore(limits.engine_workers)
        self.executor = ThreadPoolExecutor(max_workers=limits.engine_workers, thread_name_prefix="hwt-engine")

    @staticmethod
    def execute(function, args):
        try:
            return function(*args)
        finally:
            # The frozen ranker's cache keys contain document n-grams. Clear these
            # ephemeral fragments at the service boundary; keep model weights warm.
            module = sys.modules.get("clre.editorial_rank")
            if module is not None:
                module.bucket.cache_clear()

    async def run(self, function, *args):
        if not self.slots.acquire(blocking=False):
            raise HTTPException(503, "처리 중인 요청이 많습니다. 잠시 후 다시 시도해 주세요.")
        try:
            future = self.executor.submit(self.execute, function, args)
        except Exception:
            self.slots.release()
            raise HTTPException(503, "편집 엔진을 사용할 수 없습니다.") from None
        future.add_done_callback(lambda _: self.slots.release())
        wrapped = asyncio.wrap_future(future)
        # Consume a late exception without printing document-containing exception text.
        wrapped.add_done_callback(lambda done: done.exception() if not done.cancelled() else None)
        try:
            return await asyncio.wait_for(asyncio.shield(wrapped), self.limits.engine_timeout_seconds)
        except asyncio.TimeoutError:
            # Python cannot kill this worker safely. It retains its bounded slot
            # until completion; repeated timeouts never create extra workers.
            raise HTTPException(503, "편집 처리 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.") from None
        except HTTPException:
            raise
        except ValueError:
            raise HTTPException(422, "입력값 또는 편집 선택을 확인해 주세요.") from None
        except Exception:
            raise HTTPException(503, "편집 엔진을 사용할 수 없습니다.") from None


def create_app(limits=None, deployment=None, account_router=None):
    limits = limits or Limits()
    deployment = deployment or load_deployment()
    application = FastAPI(title="HWT local editor", version=SERVICE_VERSION,
                          description="로컬 비회원 문서 편집 API. 원문은 저장하거나 학습에 사용하지 않습니다.",
                          servers=[{"url": "http://127.0.0.1:8000", "description": "로컬 기본 실행 주소"}],
                          docs_url=None, redoc_url=None, openapi_url=None)
    runner = EngineRunner(limits)
    application.state.engine_runner = runner
    application.state.limits = limits
    application.add_middleware(LocalGateway, limits=limits, deployment=deployment)

    @application.exception_handler(RequestValidationError)
    async def bad_input(request: Request, exc: RequestValidationError):
        return JSONResponse(status_code=422, content={"detail": "입력값 또는 편집 선택을 확인해 주세요."})

    @application.get("/api/health", summary="프로세스 생존 확인",
                     responses={200: {"model": HealthResponse},
                                403: POST_ERRORS[403], 500: POST_ERRORS[500]})
    def health():
        # Process liveness only. A real review additionally verifies model loading.
        return {"status": "ok", "engine_version": VERSION, "service_version": SERVICE_VERSION,
                "mode": deployment.mode, "document_storage": deployment.accounts,
                "feedback_collection": deployment.accounts,
                "accounts": "firebase" if deployment.accounts else "off", "beta_free": deployment.beta_free}

    @application.post("/api/review", summary="실제 엔진 편집 제안 검토",
                      responses={200: {"model": ReviewResponse}, **POST_ERRORS})
    async def do_review(req: Review, request: Request):
        # Signed-in members are metered against their plan; anonymous use is unchanged.
        reservation = await quota.begin(request, req.text, req.generation_mode) if quota else None
        try:
            result = await runner.run(review, req.text, req.genre, req.allow_structure, req.required, False, False, req.generation_mode)
        except BaseException:
            if reservation:
                await reservation.finish(False, "engine_error")
            raise
        if reservation:
            # A rolled-back review left the document unchanged: not a billable success.
            await reservation.finish(result.get("status") != "rolled_back", result.get("status"))
        return result

    @application.post("/api/accept", summary="선택한 제안 재검증 및 적용",
                      responses={200: {"model": AcceptResponse}, **POST_ERRORS})
    async def do_accept(req: Accept):
        return await runner.run(accept, req.text, req.selected_ids, req.source_sha256, req.genre,
                                req.allow_structure, req.required, False, False, req.generation_mode)

    quota = None
    if deployment.accounts:
        # Imported lazily: local mode needs neither firebase-admin nor credentials.
        from web_starter.accounts import build_router

        async def engine_accept(req):
            return await runner.run(accept, req.text, req.selected_ids, req.source_sha256, req.genre,
                                    req.allow_structure, req.required, False, False, req.generation_mode)

        account_router = account_router or build_router(engine_accept=engine_accept, accept_model=Accept,
                                                        enforce_quota=not deployment.beta_free)
        quota = getattr(account_router, "hwt_quota", None)
        application.include_router(account_router)

    application.mount("/", StaticFiles(directory=Path(__file__).parent / "static", html=True), name="ui")
    application.openapi()["x-hwt-local-limits"] = asdict(limits)
    application.openapi()["x-hwt-policy"] = {
        "loopback_only": not deployment.hosted, "document_storage": deployment.accounts,
        "feedback_collection": deployment.accounts, "storage_requires_member_consent": True,
        "use_router": False, "use_generator": False,
        "generation_mode": ["off", "suggest"], "generation_default_selected": False,
        "allow_structure_false_filters_all_structure_edits": True,
        "timeout_does_not_terminate_running_python_thread": True,
    }
    return application


app = create_app()
