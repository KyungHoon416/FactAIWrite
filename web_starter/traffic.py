"""Opt-in first-party activity counts (docs/TRAFFIC_API_HANDOFF.md, v1).

* Collection runs only with HWT_TRAFFIC=on (and member accounts); /api/health
  advertises it so the user site sends nothing otherwise.
* Only fixed enumerations are accepted: no text, URL, label, user id or IP is
  stored. A verified member token marks the event "member"; no token means
  "guest"; an invalid token is rejected (never counted as a guest); admin
  activity is acknowledged but not counted.
* Storage (Firestore, server only):
  - trafficEvents/{event_id}, trafficSessions/{session_id}: de-duplication keys,
    TTL 7 days (``expireAt``).
  - trafficDaily/{YYYY-MM-DD KST}: anonymous counters, TTL ~13 months.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import Depends, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from web_starter.report_dates import report_dates
from pydantic import BaseModel, ConfigDict, Field, StrictStr, model_validator

KST = timezone(timedelta(hours=9))
ID_TTL = timedelta(days=7)
AGGREGATE_TTL = timedelta(days=400)  # 13 months + margin
UUID4 = r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"

PAGES = ("home", "editor", "result", "about", "help", "models", "error", "login", "signup", "account", "history",
         "usage", "pricing", "billing", "settings", "privacy", "support")
SOURCES = ("google", "naver", "daum", "instagram", "facebook", "kakao", "youtube", "bing", "newsletter",
           "paid_campaign", "email", "other_campaign", "other_referral", "direct_or_unknown")
CONTROL_ACTIONS = frozenset((
    "review", "accept", "clear", "example", "generation-example", "pick", "copy", "save-history", "share-stats",
    "all", "none", "restore-original", "jump-suggestions", "auth-submit", "change-password-submit", "confirm-save",
    "confirm-rename", "confirm-delete", "confirm-real-logout", "confirm-real-logout-all", "rename-document",
    "reopen-document", "download-document"))
NAMED_ACTIONS = frozenset((
    "open_document", "locate_edit", "locate_term", "sign_out", "sign_out_all", "rename_document", "rename_account",
    "delete", "view", "close_account", "download_text", "reopen_editor", "clear_search", "cancel", "refresh",
    "reconnect", "retry", "more_documents", "save_settings", "submit_ticket", "submit_deletion", "close_dialog",
    "save_name", "confirm_close_account", "send_feedback", "revoke_consent", "give_consent", "manage_consent"))
OPEN_ACTIONS = frozenset("open_" + p for p in PAGES + ("source", "analysis", "guide"))
FALLBACK_ACTIONS = frozenset(("other_link", "other_submit", "other_button"))
SITE_ACTIONS = frozenset("""
    editor_top editor_bottom demo_resume demo_blog demo_slides demo_paper demo_style demo_spacing motion
    find_id find_password login_google login_apple login_naver login_kakao login_submit signup_submit
    policy_terms policy_privacy policy_refund policy_signup policy_marketing policy_advertising
    buy_pack buy_plan price_details check_account reset_password
    desk-menu sample-back sample-cancel sample-retry sample-show-result sample-to-choices sample-to-preview login-close
    account-tab-general account-tab-plan account-tab-billing account-tab-marketing account-tab-privacy
    account-tab-security account-tab-support
""".split())
CLICK_ACTIONS = CONTROL_ACTIONS | NAMED_ACTIONS | OPEN_ACTIONS | FALLBACK_ACTIONS | SITE_ACTIONS
MILESTONES = frozenset(("reviewed", "confirmed"))


class TrafficEvent(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    version: Literal[1]
    consent_version: Literal[1]
    event_id: StrictStr = Field(pattern=UUID4)
    session_id: StrictStr = Field(pattern=UUID4)
    kind: Literal["session_start", "page_view", "click", "milestone"]
    page: Literal[PAGES]  # type: ignore[valid-type]
    source: Literal[SOURCES]  # type: ignore[valid-type]
    action: Optional[StrictStr] = Field(default=None, max_length=64)

    @model_validator(mode="after")
    def action_matches_kind(self):
        allowed = {"click": CLICK_ACTIONS, "milestone": MILESTONES}.get(self.kind)
        if allowed is None:
            if self.action is not None:
                raise ValueError("action not allowed for this kind")
        elif self.action not in allowed:
            raise ValueError("unknown action")
        return self


def kst_day(moment: datetime) -> str:
    return moment.astimezone(KST).date().isoformat()


class TrafficStore:
    def __init__(self, db):
        from google.cloud import firestore
        self.db, self.fs = db, firestore

    def record(self, event: TrafficEvent, segment: str, now: datetime | None = None) -> bool:
        """Count one event atomically. False if it (or its session start) was already counted."""
        from google.api_core.exceptions import Conflict
        now = now or datetime.now(timezone.utc)
        day = kst_day(now)
        inc = self.fs.Increment(1)
        if event.kind == "session_start":
            counters = {"sources": {event.source: {segment: inc}}}
        elif event.kind == "page_view":
            counters = {"pages": {event.page: {segment: inc}}}
        elif event.kind == "click":
            counters = {"clicks": {event.page: {event.action: {segment: inc}}}}
        else:
            counters = {"milestones": {event.action: {segment: inc}}}
        day_start = datetime.fromisoformat(day).replace(tzinfo=KST)
        batch = self.db.batch()
        batch.create(self.db.collection("trafficEvents").document(event.event_id), {"expireAt": now + ID_TTL})
        if event.kind == "session_start":
            # One count per session, whatever the arrival order or event id.
            batch.create(self.db.collection("trafficSessions").document(event.session_id),
                         {"expireAt": now + ID_TTL})
        batch.set(self.db.collection("trafficDaily").document(day),
                  {**counters, "day": day, "expireAt": day_start + AGGREGATE_TTL}, merge=True)
        try:
            batch.commit()
        except Conflict:
            return False
        return True

    def report(self, days: int, now: datetime | None = None, period=None) -> dict:
        from google.cloud.firestore_v1.base_query import FieldFilter
        first, last = period or report_dates(days, now=now)
        query = (self.db.collection("trafficDaily")
                 .where(filter=FieldFilter("day", ">=", first.isoformat()))
                 .where(filter=FieldFilter("day", "<=", last.isoformat())))
        sources, pages, clicks = {}, {}, {}

        def add(table, key, counts):
            row = table.setdefault(key, {"guest": 0, "member": 0})
            for seg in ("guest", "member"):
                value = (counts or {}).get(seg, 0)
                row[seg] += value if isinstance(value, int) and value > 0 else 0

        for snap in query.stream():
            data = snap.to_dict() or {} if snap.exists else {}
            for source, counts in (data.get("sources") or {}).items():
                add(sources, source, counts)
            for page, counts in (data.get("pages") or {}).items():
                add(pages, page, counts)
            for page, actions in (data.get("clicks") or {}).items():
                for action, counts in (actions or {}).items():
                    add(clicks, (page, action), counts)

        def rows(table, names):
            out = [{**dict(zip(names, key if isinstance(key, tuple) else (key,))), **v} for key, v in table.items()]
            return sorted(out, key=lambda r: (-(r["guest"] + r["member"]), [r[n] for n in names]))

        return {"version": 1, "days": (last-first).days+1, "from": first.isoformat(), "to": last.isoformat(),
                "sources": rows(sources, ("source",)), "pages": rows(pages, ("page",)),
                "clicks": rows(clicks, ("page", "action"))}


def add_routes(router, ctx, enabled: bool):
    def store():
        backend = ctx.backend()
        db = getattr(getattr(backend, "members", None), "db", None)
        if db is None:
            raise HTTPException(503, "통계 저장소를 사용할 수 없습니다.")
        return TrafficStore(db)

    @router.post("/api/traffic/events", summary="이용 통계 이벤트 (동의한 방문만)", status_code=204)
    async def traffic_event(event: TrafficEvent, request: Request):
        if not enabled:
            raise HTTPException(404, "이용 통계 수집이 꺼져 있습니다.")
        segment = "guest"
        if request.headers.get("authorization"):
            token = ctx.claims(request)  # invalid or expired: 401, never counted as a guest
            if token.get("role") == "admin":
                return Response(status_code=204)
            segment = "member"
        try:
            await run_in_threadpool(store().record, event, segment)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "통계를 기록하지 못했습니다.") from None
        return Response(status_code=204)

    @router.get("/api/admin/traffic", summary="이용 통계 기간 합계 (관리자)")
    async def traffic_report(response: Response, days: int = Query(default=7, ge=1, le=90),
                             start: Optional[str] = None, end: Optional[str] = None,
                             token=Depends(ctx.admin)):
        response.headers["Cache-Control"] = "no-store"
        try:
            period = report_dates(days, start, end)
            return await run_in_threadpool(store().report, days, period=period)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "통계를 불러오지 못했습니다.") from None
