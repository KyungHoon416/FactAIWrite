"""Local-only HWT service adapter; the frozen engine is never mounted as an API."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from pathlib import Path
import sys
import threading
from typing import Annotated, Any, Literal

from fastapi import FastAPI, Header, HTTPException, Request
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
    genre: Literal["resume", "business", "academic", "general", "cv", "report"] = "general"
    allow_structure: StrictBool = False
    generation_mode: Literal["off", "suggest"] = "off"
    # None = server default (HWT_NEURAL_MODE, "off" unless configured).
    neural_mode: Literal["off", "standard"] | None = None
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
    source: Literal["rule", "generator", "neural"]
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


class ReviewCandidate(BaseModel):
    """Extra proposals are visible to this request only, never accept IDs."""
    start: int
    end: int
    original: str
    replacement: str
    sources: list[str]
    reason: str
    selectable: bool
    safety: str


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
    review_candidates: list[ReviewCandidate] = Field(default_factory=list, description="기본 선택과 분리된 교정 제안")
    units: list[dict[str, Any]]
    context: dict[str, Any]
    writing_notes: dict[str, Any] | None = None
    document_type: str | None = None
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
    neural_mode: Literal["off", "standard"] = "off"
    release_id: str | None = Field(default=None, description="이번 분석에 쓴 신경망 모델 세트 ID")
    analysis_id: str | None = Field(default=None, description="요청 추적용 ID; 원문을 저장하지 않음")
    neural_execution: dict[str, Any] | None = Field(default=None, description="모델별 실제 호출 기록")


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
    # Always false: new documents stay in the browser; the server no longer stores them.
    document_storage: StrictBool
    feedback_collection: StrictBool
    accounts: Literal["off", "firebase"]
    account_recovery: StrictBool = False
    beta_free: StrictBool
    neural_mode: Literal["off", "standard", "unavailable"] = "off"
    # Opt-in activity counts; the user site sends events only when true.
    traffic_collection: StrictBool = False
    traffic_version: Literal[1] = 1
    # Server-assisted sign-in providers that are configured (Google/Apple are Firebase-only).
    social_login: list[Literal["kakao", "naver"]] = Field(default_factory=list)
    # Plan payments: off, or test/live Welcome Payments (one-time passes).
    payments: Literal["off", "test", "live"] = "off"


class ModelsResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    neural_mode_default: Literal["off", "standard", "unavailable"]
    active: dict[str, str]
    in_service: list[dict[str, Any]] = Field(description="요청 처리에 쓰이는 모델과 실행 조건")
    inventory: dict[str, Any] = Field(description="보유 가중치 세트 수와 파라미터 합계 (중복 제외)")
    models: list[dict[str, Any]]


class ModelStatusResponse(BaseModel):
    model_config = ConfigDict(extra="allow")
    neural_mode_default: Literal["off", "standard", "unavailable"]
    active_version: str | None
    release_id: str | None
    release_store: str | None
    models_loaded: bool
    stats: dict[str, Any] = Field(description="프로세스 시작 이후 누적 호출 수 (원문 없음)")


IN_SERVICE = (
    ("editorial_rank_v50", "rule_candidate_scoring", "always"),
    ("style_generator_v50", "sentence_generation_suggestions", "generation_mode=suggest"),
    ("edit_router_v32", "routing", "neural_mode=standard"),
    ("gap_editor", "correction_candidates", "neural_mode=standard"),
    ("attention_editor_v23", "particle_candidates", "neural_mode=standard"),
    ("semantic_pair_v24", "meaning_cross_check", "neural_mode=standard (verified candidates)"),
)


def model_catalog():
    mode = resolve_neural_mode()
    if mode == "unavailable":
        return {"neural_mode_default": mode, "active": {}, "in_service": [], "inventory": {}, "models": []}
    from hwt_orchestrator import releases
    from hwt_orchestrator.orchestrator import _available
    reg = releases.registry()
    active = releases.active_version()
    rows = reg.get("models", {})
    in_service = []
    for model_id, role, when in IN_SERVICE:
        key = active if model_id == "gap_editor" else model_id
        in_service.append({"model_id": key, "role": role, "runs_when": when,
                           "parameters": (rows.get(key) or {}).get("parameters")})
    count, total = _available()
    return {
        "neural_mode_default": mode, "active": {"gap_editor": active}, "in_service": in_service,
        "inventory": {"weight_sets": count, "parameters": total,
                      "note": "중복 가중치를 제외한 보유 모델 합계입니다. 보유 = 사용이 아닙니다. 실제 사용은 분석 응답의 neural_execution을 보세요."},
        "models": [{k: m.get(k) for k in ("model_id", "family", "origin", "status", "parameters", "duplicate_of")}
                   for m in rows.values()],
    }


def model_status():
    mode = resolve_neural_mode()
    if mode == "unavailable":
        return {"neural_mode_default": mode, "active_version": None, "release_id": None, "release_store": None,
                "models_loaded": False, "stats": {}}
    from hwt_orchestrator import releases
    from hwt_orchestrator.orchestrator import load_models, model_config, stats
    active = releases.active_version()
    try:
        release_id = model_config(active)["release_id"]
    except ValueError:
        release_id = None
    return {"neural_mode_default": mode, "active_version": active, "release_id": release_id,
            "release_store": releases.store_kind(), "models_loaded": load_models.cache_info().currsize > 0,
            "stats": stats()}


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
RETIRED_RESPONSE = {"model": ErrorResponse,
                    "description": "종료된 문서 수신 경로. 본문을 읽기 전에 고정 응답 (Cache-Control: no-store)"}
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


def resolve_neural_mode(requested=None):
    """Requested mode, else the server default. 'unavailable' if the stage is not installed."""
    try:
        from hwt_orchestrator.orchestrator import neural_mode_default
    except ImportError:
        return "unavailable"
    return requested or neural_mode_default()


def review(text, genre, allow_structure, required, use_router=False, use_generator=False, generation_mode="off",
           neural_mode=None):
    from web_starter.generation import augment
    from hwt_orchestrator.document_review import ENGINE_GENRE
    report = rule_review(text, ENGINE_GENRE.get(genre, genre), allow_structure, required, False, False)
    report["document_type"] = genre
    report = augment(report, generation_mode, SERVICE_VERSION)
    mode = resolve_neural_mode(neural_mode)
    if mode == "unavailable":
        if neural_mode == "standard":
            raise HTTPException(503, "신경망 교정 단계를 사용할 수 없습니다.")
        report["neural_mode"] = "off"
        return report
    from hwt_orchestrator.orchestrator import run
    return run(report, mode, SERVICE_VERSION)


def accept(text, selected_ids, source_sha256, genre, allow_structure, required,
           use_router=False, use_generator=False, generation_mode="off", neural_mode=None):
    from clre.document_editor import source_hash
    from web_starter.generation import GenerationUnavailable, accept_selected
    if source_hash(text) != source_sha256 or len(set(selected_ids)) != len(selected_ids):
        raise ValueError("stale source or duplicate IDs")
    mode = resolve_neural_mode(neural_mode)
    if generation_mode == "suggest" or mode == "standard":
        # Re-run the same review: IDs are bound to the source hash, options and the
        # model release, so an edited or stale selection cannot match.
        report = review(text, genre, allow_structure, required, False, False, generation_mode, neural_mode)
        try:
            result = accept_selected(report, selected_ids)
        except GenerationUnavailable:
            raise HTTPException(503, "생성 제안을 다시 확인할 수 없습니다. 원문을 유지하고 다시 분석해 주세요.") from None
        result["generation_mode"] = generation_mode
        result["neural_mode"] = report.get("neural_mode", "off")
        result["release_id"] = report.get("release_id")
        if result["status"] == "user_selected" and report.get("neural_mode") == "standard":
            from hwt_orchestrator.orchestrator import reverify_selection
            if not reverify_selection(report, selected_ids):
                result.update(status="rolled_back", output=text, edits=[], applied=False)
                result["checks"]["neural_reverify"] = False
        return result
    from clre.unified_editorial import accept as engine_accept, review as engine_review
    from hwt_orchestrator.document_review import ENGINE_GENRE
    genre = ENGINE_GENRE.get(genre, genre)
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
                "mode": deployment.mode, "document_storage": False,
                "feedback_collection": deployment.accounts,
                "account_recovery": deployment.accounts,
                "accounts": "firebase" if deployment.accounts else "off", "beta_free": deployment.beta_free,
                "neural_mode": resolve_neural_mode(),
                "traffic_collection": deployment.traffic and deployment.accounts, "traffic_version": 1,
                "social_login": list(getattr(account_router, "hwt_social", ()) if deployment.accounts else ()),
                "payments": getattr(account_router, "hwt_payments", "off") if deployment.accounts else "off"}

    @application.get("/api/models", summary="모델 목록과 서비스 사용 여부",
                     responses={200: {"model": ModelsResponse}, 403: POST_ERRORS[403], 500: POST_ERRORS[500]})
    def models():
        return model_catalog()

    @application.get("/api/models/status", summary="활성 모델 버전과 프로세스 누적 호출 수",
                     responses={200: {"model": ModelStatusResponse}, 403: POST_ERRORS[403], 500: POST_ERRORS[500]})
    def models_status():
        return model_status()

    @application.post("/api/ai-review", summary="1회 동의한 문서만 AI 교정",
                      responses={200: {"model": ReviewResponse}, 401: {"model": ErrorResponse, "description": "로그인 필요"}, **POST_ERRORS})
    async def ai_review(req: Review, request: Request,
                        x_ai_consent: Annotated[Literal["review-once-v1"], Header()]):
        if deployment.hosted and (not quota or not request.headers.get("authorization")):
            raise HTTPException(401, "로그인 해주세요!")
        if req.generation_mode != "off" or req.allow_structure or req.neural_mode == "off":
            raise HTTPException(422, "지원하지 않는 AI 교정 옵션입니다.")
        req.neural_mode = "standard"
        return await do_review(req, request)

    # Old document endpoints always return 410 in LocalGateway.
    @application.post("/api/review", summary="(종료) 서버 문서 분석 — 항상 410", deprecated=True,
                      responses={200: {"model": ReviewResponse}, **POST_ERRORS, 410: RETIRED_RESPONSE})
    async def do_review(req: Review, request: Request):
        # Signed-in members are metered against their plan; anonymous use is unchanged.
        reservation = await quota.begin(request, req.text, req.generation_mode) if quota else None
        try:
            result = await runner.run(review, req.text, req.genre, req.allow_structure, req.required, False, False,
                                      req.generation_mode, req.neural_mode)
        except BaseException:
            if reservation:
                await reservation.finish(False, "engine_error")
            raise
        if reservation:
            # A rolled-back review left the document unchanged: not a billable success.
            incomplete = any(str(w).startswith("neural_stage_unavailable") for w in result.get("warnings", []))
            await reservation.finish(not incomplete and result.get("status") != "rolled_back",
                                     "engine_error" if incomplete else result.get("status"))
        return result

    @application.post("/api/accept", summary="(종료) 서버 제안 적용 — 항상 410", deprecated=True,
                      responses={200: {"model": AcceptResponse}, **POST_ERRORS, 410: RETIRED_RESPONSE})
    async def do_accept(req: Accept):
        return await runner.run(accept, req.text, req.selected_ids, req.source_sha256, req.genre,
                                req.allow_structure, req.required, False, False, req.generation_mode, req.neural_mode)

    quota = None
    if deployment.accounts:
        # Imported lazily: local mode needs neither firebase-admin nor credentials.
        from web_starter.accounts import build_router

        async def engine_accept(req):
            return await runner.run(accept, req.text, req.selected_ids, req.source_sha256, req.genre,
                                    req.allow_structure, req.required, False, False, req.generation_mode,
                                    req.neural_mode)

        account_router = account_router or build_router(engine_accept=engine_accept, accept_model=Accept,
                                                        enforce_quota=not deployment.beta_free,
                                                        traffic=deployment.traffic)
        quota = getattr(account_router, "hwt_quota", None)
        application.include_router(account_router)
        account_backend = getattr(account_router, "hwt_backend", None)
        if account_backend is not None and resolve_neural_mode() != "unavailable":
            # Cloud Run's filesystem is read-only: the active model lives in Firestore.
            from hwt_orchestrator import releases
            releases.use_store(releases.FirestoreStore(lambda: account_backend()._db))

    application.mount("/", StaticFiles(directory=Path(__file__).parent / "static", html=True), name="ui")
    application.openapi()["x-hwt-local-limits"] = asdict(limits)
    application.openapi()["x-hwt-policy"] = {
        "loopback_only": not deployment.hosted, "document_storage": False,
        "feedback_collection": deployment.accounts, "storage_requires_member_consent": True,
        "use_router": False, "use_generator": False,
        "generation_mode": ["off", "suggest"], "generation_default_selected": False,
        # The default comes from HWT_NEURAL_MODE at runtime; /api/health reports it.
        "neural_mode": ["off", "standard"], "neural_edits_verified_by_rules": True,
        "allow_structure_false_filters_all_structure_edits": True,
        "timeout_does_not_terminate_running_python_thread": True,
    }
    return application


app = create_app()
