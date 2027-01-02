"""Per-member data on Firestore: documents, usage quota, entitlements, consents,
preferences, edit feedback, support tickets and account deletion.

Mounted with the account routes (HWT_ACCOUNTS=firebase). Every route derives the
member from the verified ID token; no route accepts a uid for the caller's own
data. Document text is stored only with a current `document_storage` consent,
and only as the server-revalidated result of /api/accept. Feedback stores rule
ids and decisions only, never document text, and only with `feedback_stats`
consent. See docs/14_BACKEND_ROADMAP.md.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import hashlib
import os
from threading import Lock
import time
from typing import Literal, Optional
import uuid

from fastapi import Depends, HTTPException, Path, Query, Request, Response
from pydantic import SecretStr
from fastapi.concurrency import run_in_threadpool
from web_starter.rejoin import record_withdrawal, social_keys
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, ValidationError, field_validator

from web_starter.accounts import (ContactEmail, Username, CUSTOM_EMAIL_CLAIMS, SOCIAL_EMAIL_PROVIDERS,
                                  _email_allowed, _sign_in_provider, _social_email)
from web_starter.plan_dates import active_grant, grant_end, payment_dates
from web_starter.report_dates import report_dates

KST = timezone(timedelta(hours=9))
POLICY_VERSIONS = {"document_storage": "2026-12-07", "feedback_stats": "2026-12-07"}
FEEDBACK_RETENTION_DAYS = 365
RESERVATION_TTL_DAYS = 35
# Longer than the review timeout. A terminated worker cannot lock a paid use forever.
CREDIT_HOLD_SECONDS = 600
DOC_ID_PATTERN = r"^[A-Za-z0-9]{1,40}$"
UID_PATTERN = r"^[A-Za-z0-9]{1,128}$"
FREE_LIMITS = {"monthlyReviews": 20, "monthlyChars": 100000, "maxCharsPerReview": 20000,
               "maxDocuments": 20, "generation": True}
DAILY_TICKET_LIMIT = 5
GENRES = Literal["resume", "business", "academic", "general"]


class QuotaExceeded(Exception):
    def __init__(self, message):
        super().__init__(message)
        self.message = message


class Duplicate(Exception):
    pass


class Conflict(Exception):
    pass


class Missing(Exception):
    pass


def now_kst():
    return datetime.now(KST)


def period_of(moment=None):
    moment = moment or now_kst()
    return moment.strftime("%Y-%m")


def period_bounds(period):
    start = datetime.strptime(period + "-01", "%Y-%m-%d").replace(tzinfo=KST)
    end = (start + timedelta(days=32)).replace(day=1)
    return start, end


def code_points(text):
    return len(text)  # Python str length is the Unicode code point count.


def _credit_field():
    return "testReviewCredits" if os.getenv("HWT_PAYMENTS", "off").strip().lower() == "test" else "reviewCredits"


def _credit_state(user, field):
    now = time.time()
    holds = {key: end for key, end in user.get(field + "Holds", {}).items() if end > now}
    return max(0, user.get(field, 0) - len(holds)), holds


def _ts(value):
    return value.isoformat() if hasattr(value, "isoformat") else None


# ----------------------------------------------------------------------------
# Firestore store
# ----------------------------------------------------------------------------
class MemberStore:
    def __init__(self, db):
        from google.cloud import firestore
        self.db = db
        self.fs = firestore
        self._plans = (None, 0.0)
        # Bound local lock storage. Firestore transactions still serialize changes across workers.
        self._usage_locks = [Lock() for _ in range(128)]

    # -- helpers ---------------------------------------------------------------
    def _user(self, uid):
        return self.db.collection("users").document(uid)

    def _delete_query(self, query, batch_size=200):
        deleted = 0
        while True:
            docs = list(query.limit(batch_size).stream())
            if not docs:
                return deleted
            batch = self.db.batch()
            for doc in docs:
                batch.delete(doc.reference)
            batch.commit()
            deleted += len(docs)

    def invalidate_plans(self):
        self._plans = (None, 0.0)

    def plan(self, code):
        snapshot = self._plans
        cached, at = snapshot
        if cached is None or time.monotonic() - at > 60:
            cached = {doc.id: doc.to_dict() or {} for doc in self.db.collection("plans").stream()}
            if self._plans is snapshot:
                self._plans = (cached, time.monotonic())
        return cached.get(code)

    # -- entitlements (13) ----------------------------------------------------
    def entitlement(self, uid):
        """Plan and limits the server enforces. Subscription > admin grant > free."""
        user = self._user(uid).get()
        data = user.to_dict() or {}
        code = active_grant(data)
        source = "free" if code == "free" else data.get("planSource") or "free"
        sub = self.db.collection("subscriptions").document(uid).get()
        if sub.exists:
            s = sub.to_dict() or {}
            end = s.get("currentPeriodEnd")
            # Purchases made with the test PG count only while the service runs in test mode.
            test_only = s.get("pgMode") == "test" and os.environ.get("HWT_PAYMENTS", "off") != "test"
            if not test_only and s.get("status") in ("active", "past_due") and end and end > datetime.now(timezone.utc):
                code, source = s.get("planCode") or code, "subscription"
        plan = self.plan(code) or self.plan("free") or {}
        limits = {**FREE_LIMITS, **(plan.get("limits") or {})}
        return {"plan_code": code if plan else "free", "source": source, "limits": limits,
                "plan_version": plan.get("version", 0)}

    def write_entitlement(self, uid):
        ent = self.entitlement(uid)
        self.db.collection("entitlements").document(uid).set({
            "planCode": ent["plan_code"], "planVersion": ent["plan_version"], "limits": ent["limits"],
            "source": ent["source"], "updatedAt": self.fs.SERVER_TIMESTAMP})
        return ent
        return ent

    def set_plan(self, actor, uid, plan_code, reason, expires_on=None):
        plan = self.plan(plan_code) or {}
        if not plan.get("active") or plan.get("kind") == "review_pack":
            raise Missing
        ref = self._user(uid)
        snap = ref.get()
        if not snap.exists:
            raise Missing
        before = active_grant(snap.to_dict() or {})
        end = grant_end(plan_code, expires_on)
        batch = self.db.batch()
        batch.update(ref, {"planCode": plan_code, "planSource": "free" if plan_code == "free" else "admin_grant",
                           "grantExpiresAt": end,
                           "updatedAt": self.fs.SERVER_TIMESTAMP})
        batch.set(self.db.collection("adminAuditLogs").document(), {
            "actorUid": actor, "targetUid": uid, "action": "plan_change", "before": before,
            "after": plan_code, "grantExpiresAt": end, "reason": reason, "at": self.fs.SERVER_TIMESTAMP})
        batch.commit()
        return self.write_entitlement(uid)

    # -- usage (11, 12) -------------------------------------------------------
    def _usage_transaction(self, uid, run):
        # Avoid simultaneous read-to-write lock upgrades on the same member's last credit.
        with self._usage_locks[hash(uid) % len(self._usage_locks)]:
            run(self.db.transaction())

    def reserve(self, uid, key, chars, limits, period, enforce=True):
        usage_ref = self._user(uid).collection("usage").document(period)
        res_ref = self.db.collection("usageReservations").document(f"{uid}_{key}")
        start, end = period_bounds(period)
        expire = datetime.now(timezone.utc) + timedelta(days=RESERVATION_TTL_DAYS)
        inc = self.fs.Increment

        @self.fs.transactional
        def run(transaction):
            if res_ref.get(transaction=transaction).exists:
                raise Duplicate
            use = usage_ref.get(transaction=transaction).to_dict() or {}
            reviews = use.get("reviewCount", 0) - use.get("creditReviews", 0)
            used_chars = use.get("chars", 0) - use.get("creditChars", 0)
            over_count = reviews + use.get("reservedCount", 0) + 1 > limits["monthlyReviews"]
            over_chars = used_chars + use.get("reservedChars", 0) + chars > limits["monthlyChars"]
            reservation = {"uid": uid, "period": period, "status": "reserved", "units": 1,
                           "chars": chars, "lengthBucket": length_bucket(chars),
                           "createdAt": self.fs.SERVER_TIMESTAMP, "expireAt": expire}
            if enforce and (over_count or over_chars):
                # Another in-flight review might still fail. Don't spend a paid credit on its behalf.
                if reviews < limits["monthlyReviews"] and used_chars + chars <= limits["monthlyChars"]:
                    raise QuotaExceeded("진행 중인 분석이 끝난 뒤 다시 시도해 주세요.")
                ref, field = self._user(uid), _credit_field()
                user = ref.get(transaction=transaction).to_dict() or {}
                available, holds = _credit_state(user, field)
                if not available:
                    raise QuotaExceeded("이번 달 분석 횟수를 모두 사용했습니다." if over_count else
                                        "이번 달 분석 글자 수를 모두 사용했습니다.")
                holds[key] = int(time.time()) + CREDIT_HOLD_SECONDS
                transaction.update(ref, {field + "Holds": holds})
                reservation["creditField"] = field
            else:
                transaction.set(usage_ref, {"reservedCount": inc(1), "reservedChars": inc(chars),
                                            "periodStart": start, "periodEnd": end,
                                            "updatedAt": self.fs.SERVER_TIMESTAMP}, merge=True)
            transaction.set(res_ref, reservation)

        self._usage_transaction(uid, run)

    def finish(self, uid, key, period, chars, success, duration_ms, category=None):
        usage_ref = self._user(uid).collection("usage").document(period)
        res_ref = self.db.collection("usageReservations").document(f"{uid}_{key}")
        inc = self.fs.Increment

        @self.fs.transactional
        def run(transaction):
            res = res_ref.get(transaction=transaction).to_dict() or {}
            if res.get("status") != "reserved":
                return
            field = res.get("creditField")
            changes = {"updatedAt": self.fs.SERVER_TIMESTAMP}
            if field:
                ref = self._user(uid)
                user = ref.get(transaction=transaction).to_dict() or {}
                _, holds = _credit_state(user, field)
                if key not in holds:
                    transaction.update(res_ref, {"status": "released", "errorCategory": "hold_expired"})
                    return
                del holds[key]
                update = {field + "Holds": holds}
                if success:
                    update[field] = inc(-1)
                    changes.update(creditReviews=inc(1), creditChars=inc(chars))
                transaction.update(ref, update)
            else:
                changes.update(reservedCount=inc(-1), reservedChars=inc(-chars))
            if success:
                changes.update(reviewCount=inc(1), chars=inc(chars))
            if success or not field:
                transaction.set(usage_ref, changes, merge=True)
            transaction.update(res_ref, {"status": "succeeded" if success else "released",
                                         "durationMs": int(duration_ms), "errorCategory": category})

        self._usage_transaction(uid, run)

    def usage(self, uid, period):
        user = self._user(uid)
        data = user.collection("usage").document(period).get().to_dict() or {}
        available, holds = _credit_state(user.get().to_dict() or {}, _credit_field())
        return {"review_count": data.get("reviewCount", 0), "chars": data.get("chars", 0),
                "reserved_count": data.get("reservedCount", 0) + len(holds), "updated_at": _ts(data.get("updatedAt")),
                "review_credits": available, "reserved_credits": len(holds),
                "credit_reviews": data.get("creditReviews", 0), "credit_chars": data.get("creditChars", 0)}

    # -- consents (15) --------------------------------------------------------
    def consents(self, uid):
        current = (self._user(uid).get().to_dict() or {}).get("consents") or {}
        query = (self.db.collection("consentEvents").where(filter=self._eq("uid", uid))
                 .order_by("recordedAt", direction=self.fs.Query.DESCENDING).limit(20))
        history = [{"purpose": d.get("purpose"), "policy_version": d.get("policyVersion"),
                    "decision": d.get("decision"), "recorded_at": _ts(d.get("recordedAt"))}
                   for d in (doc.to_dict() or {} for doc in query.stream())]
        state = {}
        for purpose, version in POLICY_VERSIONS.items():
            c = current.get(purpose) or {}
            state[purpose] = {"granted": c.get("decision") == "granted" and c.get("policyVersion") == version,
                              "decision": c.get("decision"), "policy_version": c.get("policyVersion"),
                              "current_policy_version": version, "updated_at": _ts(c.get("at"))}
        return {"consents": state, "history": history}

    def record_consent(self, uid, purpose, version, decision):
        ref = self._user(uid)
        batch = self.db.batch()
        batch.set(self.db.collection("consentEvents").document(), {
            "uid": uid, "purpose": purpose, "policyVersion": version, "decision": decision,
            "recordedAt": self.fs.SERVER_TIMESTAMP})
        batch.update(ref, {f"consents.{purpose}": {"decision": decision, "policyVersion": version,
                                                    "at": self.fs.SERVER_TIMESTAMP},
                           "updatedAt": self.fs.SERVER_TIMESTAMP})
        batch.commit()
        removed = 0
        if decision == "withdrawn":
            # Withdrawal stops the processing it covered: delete what it allowed.
            if purpose == "document_storage":
                removed = self._delete_query(ref.collection("documents"))
                ref.update({"documentCount": 0})
            elif purpose == "feedback_stats":
                removed = self._delete_query(self.db.collection("feedbackEvents").where(filter=self._eq("uid", uid)))
        return removed

    def has_consent(self, uid, purpose):
        c = ((self._user(uid).get().to_dict() or {}).get("consents") or {}).get(purpose) or {}
        return c.get("decision") == "granted" and c.get("policyVersion") == POLICY_VERSIONS[purpose]

    def _eq(self, field, value):
        from google.cloud.firestore_v1.base_query import FieldFilter
        return FieldFilter(field, "==", value)

    # -- documents (9, 10) ----------------------------------------------------
    def create_document(self, uid, fields, max_documents):
        user_ref = self._user(uid)
        doc_ref = user_ref.collection("documents").document()

        @self.fs.transactional
        def run(transaction):
            count = (user_ref.get(transaction=transaction).to_dict() or {}).get("documentCount", 0)
            if count >= max_documents:
                raise QuotaExceeded(f"문서는 최대 {max_documents}개까지 저장할 수 있습니다. 기존 문서를 정리해 주세요.")
            transaction.set(doc_ref, {**fields, "version": 1, "createdAt": self.fs.SERVER_TIMESTAMP,
                                      "updatedAt": self.fs.SERVER_TIMESTAMP})
            transaction.update(user_ref, {"documentCount": self.fs.Increment(1)})

        run(self.db.transaction())
        return self.get_document(uid, doc_ref.id)

    def list_documents(self, uid, limit, after=None):
        col = self._user(uid).collection("documents")
        query = col.order_by("updatedAt", direction=self.fs.Query.DESCENDING)
        if after:
            snap = col.document(after).get()
            if not snap.exists:
                raise Missing
            query = query.start_after(snap)
        docs = list(query.limit(limit + 1).stream())
        items = [document_summary(d.id, d.to_dict() or {}) for d in docs[:limit]]
        return {"documents": items, "next_cursor": docs[limit - 1].id if len(docs) > limit else None}

    def get_document(self, uid, doc_id):
        snap = self._user(uid).collection("documents").document(doc_id).get()
        if not snap.exists:
            raise Missing
        return document_detail(snap.id, snap.to_dict() or {})

    def rename_document(self, uid, doc_id, title, expected_version):
        ref = self._user(uid).collection("documents").document(doc_id)

        @self.fs.transactional
        def run(transaction):
            snap = ref.get(transaction=transaction)
            if not snap.exists:
                raise Missing
            if (snap.to_dict() or {}).get("version") != expected_version:
                raise Conflict
            transaction.update(ref, {"title": title, "version": self.fs.Increment(1),
                                     "updatedAt": self.fs.SERVER_TIMESTAMP})

        run(self.db.transaction())
        return self.get_document(uid, doc_id)

    def delete_document(self, uid, doc_id):
        user_ref = self._user(uid)
        ref = user_ref.collection("documents").document(doc_id)

        @self.fs.transactional
        def run(transaction):
            if not ref.get(transaction=transaction).exists:
                raise Missing
            transaction.delete(ref)
            transaction.update(user_ref, {"documentCount": self.fs.Increment(-1)})

        run(self.db.transaction())

    # -- preferences (16) -----------------------------------------------------
    def preferences(self, uid):
        return (self._user(uid).get().to_dict() or {}).get("preferences") or {}

    def set_preferences(self, uid, prefs):
        # Field-level update: previously stored protected_terms are neither
        # replaced nor deleted (they go with the account on deletion).
        self._user(uid).update({**{f"preferences.{k}": v for k, v in prefs.items() if k != "protected_terms"},
                                "updatedAt": self.fs.SERVER_TIMESTAMP})
        return self.preferences(uid) or prefs

    # -- feedback (17) --------------------------------------------------------
    def add_feedback(self, uid, events, engine_version):
        retention = datetime.now(timezone.utc) + timedelta(days=FEEDBACK_RETENTION_DAYS)
        batch = self.db.batch()
        for event in events:
            batch.set(self.db.collection("feedbackEvents").document(), {
                "uid": uid, "rule": event["rule"], "source": event["source"], "decision": event["decision"],
                "engineVersion": engine_version, "createdAt": self.fs.SERVER_TIMESTAMP,
                "retentionUntil": retention})
        batch.commit()
        return len(events)

    def feedback_summary(self, uid):
        counts = {}
        for doc in self.db.collection("feedbackEvents").where(filter=self._eq("uid", uid)).stream():
            d = doc.to_dict() or {}
            key = d.get("decision") or "unknown"
            counts[key] = counts.get(key, 0) + 1
        return counts

    # -- support (18) ---------------------------------------------------------
    def create_ticket(self, uid, username, fields):
        since = datetime.now(timezone.utc) - timedelta(days=1)
        from google.cloud.firestore_v1.base_query import FieldFilter
        recent = (self.db.collection("supportTickets").where(filter=self._eq("uid", uid))
                  .where(filter=FieldFilter("createdAt", ">=", since)).count().get())
        if recent[0][0].value >= DAILY_TICKET_LIMIT:
            raise QuotaExceeded("문의는 하루 5건까지 접수할 수 있습니다.")
        ref = self.db.collection("supportTickets").document()
        @self.fs.transactional
        def save(tx):
            # A request already in flight must not reattach a ticket after withdrawal.
            profile = self._user(uid).get(transaction=tx).to_dict() or {}
            if profile.get("status") != "active":
                raise Conflict
            tx.create(ref, {**fields, "uid": uid, "username": username, "status": "open", "replies": [],
                            "createdAt": self.fs.SERVER_TIMESTAMP, "updatedAt": self.fs.SERVER_TIMESTAMP})

        save(self.db.transaction())
        return ticket_view(ref.id, ref.get().to_dict() or {})

    def create_guest_ticket(self, topic, email, username, message):
        # No account lookup. The sender's claims must never link the ticket to a UID.
        tickets = self.db.collection("supportTickets")
        subject = "비밀번호 재설정 문의" if topic == "password_reset" else "아이디 확인 문의"
        day = datetime.now(KST).date().isoformat()
        bucket = hashlib.sha256(f"{day}|{email}".encode()).hexdigest()
        recent = tickets.where(filter=self._eq("guestDay", bucket)).limit(DAILY_TICKET_LIMIT)

        @self.fs.transactional
        def save(tx):
            docs = list(recent.stream(transaction=tx))
            for doc in docs:
                data = doc.to_dict()
                if (data.get("status") == "open" and data.get("topic") == topic
                        and data.get("username") == username and data.get("message") == message):
                    return doc.id
            if len(docs) >= DAILY_TICKET_LIMIT:
                raise QuotaExceeded("오늘 접수 가능한 문의 수를 초과했습니다.")
            ref = tickets.document()
            tx.create(ref, {"guest": True, "guestDay": bucket, "topic": topic, "category": "account",
                            "username": username, "contactEmail": email, "subject": subject,
                            "message": message, "status": "open", "replies": [],
                            "createdAt": self.fs.SERVER_TIMESTAMP, "updatedAt": self.fs.SERVER_TIMESTAMP})
            return ref.id

        return save(self.db.transaction())

    def list_tickets(self, uid=None, status=None, limit=50, after=None):
        query = self.db.collection("supportTickets")
        if uid:
            query = query.where(filter=self._eq("uid", uid))
        if status == "closed":
            # Include replies recorded before the switch to manual email.
            from google.cloud.firestore_v1.base_query import FieldFilter
            query = query.where(filter=FieldFilter("status", "in", ["closed", "answered"]))
        elif status:
            query = query.where(filter=self._eq("status", status))
        query = query.order_by("createdAt", direction=self.fs.Query.DESCENDING).limit(limit)
        if after:
            cursor = self.db.collection("supportTickets").document(after).get()
            if not cursor.exists:
                raise Missing
            query = query.start_after(cursor)
        return [ticket_view(d.id, d.to_dict() or {}, admin=uid is None) for d in query.stream()]

    @staticmethod
    def _withdrawn_ticket(data):
        # Replace rather than merge, so account identifiers and old replies are dropped.
        pending = data.get("status") == "open"
        keys = ["category", "createdAt", "updatedAt"]
        if pending:
            keys.extend(("subject", "message", "contactEmail"))
        return {**{k: data[k] for k in keys if k in data},
                "withdrawn": True, "status": "open" if pending else "closed"}

    def _detach_tickets(self, uid, keep_profile, social):
        query = self.db.collection("supportTickets").where(filter=self._eq("uid", uid)).limit(100)

        @self.fs.transactional
        def detach_page(tx):
            docs = list(query.stream(transaction=tx))
            deadline = None
            if len(docs) < 100 and not keep_profile:
                profile = self._user(uid).get(transaction=tx)
                if profile.exists:
                    deadline = record_withdrawal(self.db, tx, profile.to_dict(), social)
            for doc in docs:
                tx.set(doc.reference, self._withdrawn_ticket(doc.to_dict()))
            # Admin deletion already disabled the profile and removes it separately.
            if len(docs) < 100 and not keep_profile:
                tx.delete(self._user(uid))
            return len(docs), deadline

        total = 0
        while True:
            count, deadline = detach_page(self.db.transaction())
            total += count
            if count < 100:
                return total, deadline

    def set_ticket_status(self, actor, ticket_id, status):
        ref = self.db.collection("supportTickets").document(ticket_id)

        @self.fs.transactional
        def change(tx):
            data = ref.get(transaction=tx).to_dict()
            if data is None:
                raise Missing
            changes = {"status": status, "updatedAt": self.fs.SERVER_TIMESTAMP}
            if data.get("withdrawn") or data.get("guest"):
                if status != "closed":
                    raise HTTPException(422, "비회원과 탈퇴 회원 문의는 완료 처리만 가능합니다.")
                if data.get("withdrawn"):
                    tx.set(ref, self._withdrawn_ticket({**data, **changes}))
                else:
                    changes.update({key: self.fs.DELETE_FIELD for key in
                                    ("message", "username", "contactEmail", "guestDay", "replies")})
                    tx.update(ref, changes)
            else:
                tx.update(ref, changes)
            tx.set(self.db.collection("adminAuditLogs").document(), {
                "actorUid": actor, "targetUid": data.get("uid"), "action": "support_status",
                "ticketId": ticket_id, "after": status, "at": self.fs.SERVER_TIMESTAMP})

        change(self.db.transaction())
        return ticket_view(ticket_id, ref.get().to_dict() or {}, admin=True)

    # -- admin operations: member stats, revenue, policy documents --------------
    def account_stats(self, uids):
        """Per-member payment status and lifetime review count for the admin list.

        payment_status comes from the member's latest payments document (no card
        data is stored there); total_review_count sums users/{uid}/usage/*.reviewCount.
        """
        out = {}
        subs = {d.id: d.to_dict() for d in self.db.get_all(
            [self.db.collection("subscriptions").document(uid) for uid in uids]) if d.exists}
        for uid in uids:
            total = 0
            for doc in self._user(uid).collection("usage").stream():
                count = (doc.to_dict() or {}).get("reviewCount", 0)
                total += count if isinstance(count, int) and count > 0 else 0
            latest = list(self.db.collection("payments").where(filter=self._eq("uid", uid))
                          .order_by("createdAt", direction=self.fs.Query.DESCENDING).limit(1).stream())
            payment = (latest[0].to_dict() or {}) if latest else {}
            out[uid] = {"payment_status": payment_status(payment),
                        "payment_dates": payment_dates(payment, subs.get(uid)),
                        "total_review_count": total}
        return out

    def payment_history(self, uid, after, limit=30):
        """Join each settlement to its own order, never the latest subscription."""
        payments = self.db.collection("payments")
        query = payments.where(filter=self._eq("uid", uid)).order_by(
            "createdAt", direction=self.fs.Query.DESCENDING)
        if after:
            cursor = payments.document(after).get()
            if not cursor.exists or (cursor.to_dict() or {}).get("uid") != uid:
                raise Missing()
            query = query.start_after(cursor)
        docs = list(query.limit(limit + 1).stream())
        rows = [doc.to_dict() or {} for doc in docs[:limit]]
        ids = {p["orderId"] for p in rows if isinstance(p.get("orderId"), str)
               and p["orderId"] and "/" not in p["orderId"]}
        refs = [self.db.collection("paymentOrders").document(key) for key in ids]
        orders = {}
        if refs:
            for snap in self.db.get_all(refs, field_paths=["uid", "periodEnd", "planName", "kind"]):
                order = snap.to_dict() or {}
                if order.get("uid") == uid:
                    orders[snap.id] = order
        result = {"payments": []}
        for p in rows:
            order = orders.get(p.get("orderId"), {})
            paid = p.get("paidAt") or p.get("createdAt")
            end = order.get("periodEnd") or p.get("periodEnd")
            status = payment_status(p)
            result["payments"].append({
                "plan_code": p.get("planCode"), "name": order.get("planName"),
                "cycle": p.get("cycle"), "kind": order.get("kind") or p.get("kind"),
                "amount": p.get("amount"), "currency": p.get("currency", "KRW"),
                "status": status, "test": p.get("pgMode") == "test",
                "refunded": p.get("refundedAmount", p.get("amount") if status == "refunded" else None),
                "paid_at": paid.isoformat() if isinstance(paid, datetime) else None,
                "expires_at": end.isoformat() if isinstance(end, datetime) else None,
            })
        if len(docs) > limit:
            result["next_cursor"] = docs[limit - 1].id
        return result

    def revenue(self, days, period=None):
        """KRW approved, refunded and net amounts for payments in the last ``days``."""
        from google.cloud.firestore_v1.base_query import FieldFilter
        first, last = period or report_dates(days)
        since = datetime.combine(first, datetime.min.time(), KST)
        until = datetime.combine(last + timedelta(days=1), datetime.min.time(), KST)
        payments = self.db.collection("payments")
        def in_period(field):
            return (payments.where(filter=FieldFilter(field, ">=", since))
                    .where(filter=FieldFilter(field, "<", until)).stream())
        approved = refunded = paid_count = refund_count = skipped = 0
        test = 0
        for doc in in_period("paidAt"):
            d = doc.to_dict() or {}
            if d.get("pgMode") == "test":      # test PG payments are never revenue
                test += 1
                continue
            amount = d.get("amount")
            if d.get("currency", "KRW") != "KRW" or not isinstance(amount, int) or amount < 0:
                skipped += 1
                continue
            approved += amount; paid_count += 1
        for doc in in_period("refundedAt"):
            d = doc.to_dict() or {}
            if d.get("pgMode") == "test":
                continue
            amount = d.get("refundedAmount", d.get("amount") if d.get("status") == "refunded" else None)
            if d.get("currency", "KRW") != "KRW" or not isinstance(amount, int) or amount < 0:
                skipped += 1
                continue
            refunded += amount; refund_count += 1
        return {"currency": "KRW", "days": (last-first).days+1, "since": since.isoformat(), "approved": approved,
                "from": first.isoformat(), "to": last.isoformat(),
                "refunded": refunded, "net": approved - refunded, "paid_count": paid_count,
                "refund_count": refund_count, "skipped_records": skipped, "test_records": test}

    def operator_info(self):
        ref = self.db.collection("serviceConfig").document("publicOperator")
        return operator_view(ref.get().to_dict() or {})

    def save_operator_info(self, uid, req):
        ref = self.db.collection("serviceConfig").document("publicOperator")
        audit = self.db.collection("adminAuditLogs").document()

        @self.fs.transactional
        def write(tx):
            old = operator_view(ref.get(transaction=tx).to_dict() or {})
            if old["version"] != req.version:
                raise Conflict()
            new = req.model_dump()
            new["version"] += 1
            tx.set(ref, new)
            tx.set(audit, {"actorUid": uid, "action": "operator_update", "version": new["version"],
                           "at": self.fs.SERVER_TIMESTAMP})
            return new
        return write(self.db.transaction())

    def list_policies(self, limit=200):
        query = self.db.collection("policyDocuments").order_by("updatedAt", direction=self.fs.Query.DESCENDING)
        return [policy_view(d.id, d.to_dict() or {}) for d in query.limit(limit).stream()]

    def save_policy(self, actor, policy_id, fields):
        """Create (policy_id None) or update a policy document; audited without its body."""
        coll = self.db.collection("policyDocuments")
        ref = coll.document(policy_id) if policy_id else coll.document()
        batch = self.db.batch()
        if policy_id:
            snap = ref.get()
            if not snap.exists:
                raise Missing
            version = int((snap.to_dict() or {}).get("version", 0)) + 1
            batch.update(ref, {**fields, "version": version, "updatedAt": self.fs.SERVER_TIMESTAMP, "updatedBy": actor})
        else:
            batch.set(ref, {**fields, "version": 1, "createdAt": self.fs.SERVER_TIMESTAMP, "createdBy": actor,
                            "updatedAt": self.fs.SERVER_TIMESTAMP, "updatedBy": actor})
        batch.set(self.db.collection("adminAuditLogs").document(), {
            "actorUid": actor, "action": "policy_update" if policy_id else "policy_create", "policyId": ref.id,
            "kind": fields["kind"], "title": fields["title"], "at": self.fs.SERVER_TIMESTAMP})
        batch.commit()
        return policy_view(ref.id, ref.get().to_dict() or {})

    def delete_policy(self, actor, policy_id):
        ref = self.db.collection("policyDocuments").document(policy_id)
        snap = ref.get()
        if not snap.exists:
            raise Missing
        data = snap.to_dict() or {}
        batch = self.db.batch()
        batch.delete(ref)
        batch.set(self.db.collection("adminAuditLogs").document(), {
            "actorUid": actor, "action": "policy_delete", "policyId": policy_id, "kind": data.get("kind"),
            "title": data.get("title"), "at": self.fs.SERVER_TIMESTAMP})
        batch.commit()
        return {"deleted": True, "id": policy_id}

    # -- deletion (14) --------------------------------------------------------
    def admin_delete_member(self, backend, actor, uid, req, release):
        if actor == uid:
            raise HTTPException(403, "관리자 본인은 삭제할 수 없습니다.")
        ref = self._user(uid)
        audit = self.db.collection("adminAuditLogs").document()
        try:
            account = backend._auth.get_user(uid)
        except backend._auth.UserNotFoundError:
            account = None
        if account and (account.custom_claims or {}).get("role", "member") != "member":
            raise HTTPException(403, "관리자 계정은 삭제할 수 없습니다.")

        @self.fs.transactional
        def begin(tx):
            user = ref.get(transaction=tx).to_dict()
            if not user:
                raise Missing()
            if user.get("roleMirror", "member") != "member":
                raise HTTPException(403, "관리자 계정은 삭제할 수 없습니다.")
            if req.confirm != (user.get("username") or uid):
                raise HTTPException(422, "확인 문구가 삭제 대상과 일치하지 않습니다.")
            sub = self.db.collection("subscriptions").document(uid).get(transaction=tx).to_dict() or {}
            if sub.get("renewalInFlight") or (sub.get("autoRenew") and sub.get("status") in ("active","past_due")):
                raise HTTPException(409, "자동 갱신을 해지하고 진행 중인 결제가 끝난 뒤 다시 시도해 주세요.")
            if user.get("status") == "deleting" and user.get("deletionStartedAt") and (
                    datetime.now(timezone.utc) - user["deletionStartedAt"] < timedelta(minutes=2)):
                raise HTTPException(409, "이미 삭제 처리 중입니다. 잠시 후 다시 확인해 주세요.")
            tx.update(ref, {"status": "deleting", "deletionStartedAt": self.fs.SERVER_TIMESTAMP})
            tx.create(audit, {"actorUid": actor, "targetUid": uid, "reason": req.reason,
                              "action": "member_delete", "state": "started", "at": self.fs.SERVER_TIMESTAMP})

        begin(self.db.transaction())
        if account:
            backend._auth.update_user(uid, disabled=True)
        if release:
            release(uid)
        # Keep the disabled profile available for a retry until cleanup succeeds.
        self.delete_member(uid, keep_profile=True)
        if account:
            backend.delete_auth_user(uid)
        batch = self.db.batch()
        batch.delete(ref)
        batch.update(audit, {"state": "completed", "completedAt": self.fs.SERVER_TIMESTAMP})
        batch.commit()
        return {"deleted": True}

    def withdrawal_proof(self, uid, provider, nonce, consume=False):
        """Only the same provider identity can verify a pending withdrawal, once."""
        ref = self._user(uid)

        @self.fs.transactional
        def run(transaction):
            data = ref.get(transaction=transaction).to_dict() or {}
            proof = data.get("withdrawal") or {}
            if (data.get("status") != "active" or not nonce or proof.get("nonce") != nonce
                    or proof.get("provider") != provider or proof.get("verified") is not consume
                    or not 0 <= time.time() - proof.get("started", 0) <= 300):
                return False
            transaction.update(ref, {"withdrawal": self.fs.DELETE_FIELD} if consume
                               else {"withdrawal.verified": True})
            return True

        return run(self.db.transaction())

    def delete_member(self, uid, keep_profile=False, social=()):
        sub = self.db.collection("subscriptions").document(uid).get()
        s = sub.to_dict() or {} if sub.exists else {}
        # An auto-renewing subscription must be cancelled first; a pass or a cancelled
        # subscription ends with the account (its remaining days are forfeited).
        if s.get("status") in ("active", "past_due") and s.get("autoRenew"):
            raise Conflict
        user_ref = self._user(uid)
        removed = {
            "documents": self._delete_query(user_ref.collection("documents")),
            "usage": self._delete_query(user_ref.collection("usage")),
            "feedback": self._delete_query(self.db.collection("feedbackEvents").where(filter=self._eq("uid", uid))),
            "usage_reservations": self._delete_query(self.db.collection("usageReservations").where(filter=self._eq("uid", uid))),
        }
        for name in ("entitlements", "subscriptions", "billingKeys", "memberPrices", "passwordRecovery",
                     "temporaryLogins", "recoveryDevices", "resetMailLocks"):
            self.db.collection(name).document(uid).delete()
        removed["support_ticket_links"], deadline = self._detach_tickets(uid, keep_profile, social)
        if deadline:
            removed["rejoin_at"] = deadline.isoformat()
        # consentEvents are kept as the record of what was agreed and withdrawn;
        # they hold only uid/purpose/version/decision/time.
        return removed


def length_bucket(chars):
    for limit, name in ((1000, "<1k"), (5000, "1k-5k"), (10000, "5k-10k")):
        if chars < limit:
            return name
    return "10k+"


def document_summary(doc_id, d):
    result = d.get("resultText") or ""
    return {"id": doc_id, "title": d.get("title") or "", "genre": (d.get("options") or {}).get("genre"),
            "char_count": d.get("charCount", 0), "preview": result[:120], "version": d.get("version", 1),
            "created_at": _ts(d.get("createdAt")), "updated_at": _ts(d.get("updatedAt"))}


def document_detail(doc_id, d):
    return {**document_summary(doc_id, d), "source_text": d.get("sourceText") or "",
            "result_text": d.get("resultText") or "", "options": d.get("options") or {},
            "accepted_edit_ids": d.get("acceptedEditIds") or [], "source_sha256": d.get("sourceSha256"),
            "result_sha256": d.get("resultSha256"), "engine_version": d.get("engineVersion"),
            "kept_original": bool(d.get("keptOriginal"))}


def ticket_view(ticket_id, d, admin=False):
    view = {"id": ticket_id, "category": d.get("category"), "subject": d.get("subject"),
            "message": d.get("message"), "contact_email": d.get("contactEmail"),
            "status": "closed" if d.get("status") == "answered" else d.get("status"),
            "replies": [{"by": r.get("by"), "message": r.get("message"), "at": _ts(r.get("at"))}
                        for r in d.get("replies") or []],
            "created_at": _ts(d.get("createdAt")), "updated_at": _ts(d.get("updatedAt"))}
    if admin:
        view.update(uid=d.get("uid"), username=d.get("username"))
        if d.get("guest") is True:
            view.update(guest=True, topic=d.get("topic"))
        if d.get("withdrawn") is True:
            view["withdrawn"] = True
    return view


# ----------------------------------------------------------------------------
# Request models
# ----------------------------------------------------------------------------
class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


def _clean(value, field="값"):
    value = value.strip()
    if not value:
        raise ValueError("blank")
    return value


class ConsentRequest(Strict):
    purpose: Literal["document_storage", "feedback_stats"]
    policy_version: StrictStr = Field(max_length=20)
    decision: Literal["granted", "withdrawn"]


class SaveDocumentRequest(Strict):
    title: StrictStr = Field(min_length=1, max_length=100)
    text: StrictStr = Field(min_length=1, max_length=20000)
    genre: GENRES = "general"
    allow_structure: StrictBool = False
    required: list[StrictStr] = Field(default_factory=list, max_length=100)
    generation_mode: Literal["off", "suggest"] = "off"
    source_sha256: StrictStr = Field(pattern=r"^[0-9a-f]{64}$")
    selected_ids: list[StrictStr] = Field(default_factory=list, max_length=2000)

    @field_validator("title")
    @classmethod
    def title_clean(cls, value):
        return _clean(value)


class RenameRequest(Strict):
    title: StrictStr = Field(min_length=1, max_length=100)
    expected_version: StrictInt = Field(ge=1)

    @field_validator("title")
    @classmethod
    def title_clean(cls, value):
        return _clean(value)


class PreferencesRequest(Strict):
    default_genre: GENRES = "general"
    allow_structure: StrictBool = False
    generation_mode: Literal["off", "suggest"] = "suggest"
    protected_terms: list[StrictStr] = Field(default_factory=list, max_length=20)

    @field_validator("protected_terms")
    @classmethod
    def terms(cls, value):
        # Protected expressions come from documents (names, products). The browser
        # editor keeps them in the tab; the server no longer accepts new ones.
        if value:
            raise ValueError("protected terms are no longer accepted")
        return []


def preferences_view(saved):
    """Stored preferences for display; legacy protected_terms are returned as stored."""
    base = PreferencesRequest().model_dump()
    saved = saved or {}
    base.update({k: saved[k] for k in ("default_genre", "allow_structure", "generation_mode") if k in saved})
    legacy = saved.get("protected_terms")
    base["protected_terms"] = [t for t in legacy if isinstance(t, str)] if isinstance(legacy, list) else []
    return base


class FeedbackEvent(Strict):
    rule: StrictStr = Field(pattern=r"^[A-Za-z0-9_.:-]{1,64}$")
    source: Literal["rule", "generator", "neural"] = "rule"
    decision: Literal["accepted", "rejected"]


class FeedbackRequest(Strict):
    engine_version: StrictStr = Field(pattern=r"^[0-9A-Za-z._-]{1,20}$")
    events: list[FeedbackEvent] = Field(min_length=1, max_length=50)


class TicketRequest(Strict):
    category: Literal["account", "billing", "bug", "quality", "other"]
    subject: StrictStr = Field(min_length=1, max_length=100)
    message: StrictStr = Field(min_length=1, max_length=2000)
    contact_email: ContactEmail

    @field_validator("subject", "message")
    @classmethod
    def not_blank(cls, value):
        return _clean(value)


class GuestTicketRequest(Strict):
    topic: Literal["password_reset", "find_id"]
    contact_email: ContactEmail
    username: Optional[Username] = None
    message: StrictStr = Field(min_length=1, max_length=1000)

    @field_validator("message")
    @classmethod
    def not_blank(cls, value):
        return _clean(value)


class TicketStatusRequest(Strict):
    status: Literal["open", "closed"]


def payment_status(payment):
    """Admin display status from the latest payments document (None = no payment)."""
    if not payment:
        return "unpaid"
    status = payment.get("status")
    amount, refunded = payment.get("amount"), payment.get("refundedAmount")
    if status == "refunded":
        return "refunded"
    if status in ("partially_refunded", "partial_refund") or (
            status == "paid" and isinstance(refunded, int) and refunded > 0):
        return "refunded" if isinstance(amount, int) and refunded is not None and refunded >= amount else "partial_refund"
    return "paid" if status == "paid" else "unpaid"


def policy_view(policy_id, data):
    return {"id": policy_id, "kind": data.get("kind"), "title": data.get("title"), "body": data.get("body"),
            "version": data.get("version", 1), "updated_at": _iso(data.get("updatedAt")),
            "updated_by": data.get("updatedBy")}


def _iso(value):
    return value.isoformat() if hasattr(value, "isoformat") else None


POLICY_KINDS = Literal["개인정보방침", "이용약관", "기타 설정"]


class OperatorInfo(Strict):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)
    version: int = Field(ge=0)
    operator: str = Field(min_length=1, max_length=120)
    department: str = Field(min_length=1, max_length=120)
    email: str = Field(max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    phone: str = Field(max_length=40, pattern=r"^[0-9+() .-]*$")
    representative: str = Field(max_length=100)
    address: str = Field(max_length=240)
    business_number: str = Field(max_length=80)
    sales_number: str = Field(max_length=80)
    support: str = Field(max_length=200)


def operator_view(data):
    defaults = {"version": 0, "operator": "HaeDab", "department": "HaeDab 정보보호팀",
                "email": "dbwjdals99@gmail.com", "phone": "", "representative": "", "address": "",
                "business_number": "", "sales_number": "", "support": ""}
    return {key: data.get(key, fallback) for key, fallback in defaults.items()}


class PolicyRequest(Strict):
    kind: POLICY_KINDS
    title: StrictStr = Field(min_length=1, max_length=120)
    body: StrictStr = Field(min_length=1, max_length=60000)

    @field_validator("title", "body")
    @classmethod
    def not_blank(cls, value):
        if not value.strip():
            raise ValueError("blank")
        return value.strip()


class PlanRequest(Strict):
    expires_on: Optional[StrictStr] = Field(default=None, max_length=10)
    plan_code: StrictStr = Field(pattern=r"^[a-z0-9_-]{1,20}$")
    reason: StrictStr = Field(min_length=1, max_length=200)

    @field_validator("reason")
    @classmethod
    def not_blank(cls, value):
        return _clean(value)


class DeleteAccountRequest(Strict):
    confirm: Literal["회원 탈퇴"]
    withdrawal: Optional[StrictStr] = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    provider_token: Optional[SecretStr] = Field(default=None, max_length=8192)
    firebase_key: Optional[StrictStr] = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,128}$")


class AdminDeleteRequest(Strict):
    confirm: StrictStr = Field(min_length=1, max_length=128)
    reason: StrictStr = Field(min_length=1, max_length=200, pattern=r"\S")


# ----------------------------------------------------------------------------
# Routes
# ----------------------------------------------------------------------------
def add_routes(router, ctx):
    """ctx: backend(), claims, admin, accept_model, engine_accept(payload) coroutine."""

    def store():
        backend = ctx.backend()
        members = getattr(backend, "members", None)
        if members is None:
            raise HTTPException(503, "회원 데이터 서비스를 사용할 수 없습니다.")
        return members

    async def call(fn, *args):
        try:
            return await run_in_threadpool(fn, *args)
        except QuotaExceeded as exc:
            raise HTTPException(429, exc.message) from None
        except Missing:
            raise HTTPException(404, "대상을 찾을 수 없습니다.") from None
        except Conflict:
            raise HTTPException(409, "다른 곳에서 먼저 변경되었습니다. 새로고침 후 다시 시도해 주세요.") from None
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "회원 데이터 서비스를 사용할 수 없습니다.") from None

    async def active_member_data(token):
        data = await call(lambda: store()._user(token["uid"]).get().to_dict())
        if not data:
            raise HTTPException(409, "계정 정보를 먼저 준비해 주세요. 다시 로그인해 주세요.")
        if data.get("status") != "active":
            raise HTTPException(403, "이용이 제한된 계정입니다.")
        return data

    async def member(token=Depends(ctx.claims)):
        await active_member_data(token)
        return token

    # -- usage / entitlements --------------------------------------------------
    @router.get("/api/usage", summary="이번 달 사용량과 한도")
    async def usage(token=Depends(member)):
        period = period_of()
        ent = await call(store().entitlement, token["uid"])
        used = await call(store().usage, token["uid"], period)
        _, end = period_bounds(period)
        return {"period": period, "reset_at": end.isoformat(), "plan_code": ent["plan_code"],
                "plan_source": ent["source"], "limits": ent["limits"],
                "limits_enforced": getattr(ctx, "enforce_quota", True), **used}

    # -- consents ------------------------------------------------------------
    @router.get("/api/account/consents", summary="동의 상태와 이력")
    async def consents(token=Depends(member)):
        return await call(store().consents, token["uid"])

    @router.post("/api/account/consents", summary="동의 또는 철회 기록")
    async def consent(req: ConsentRequest, token=Depends(member)):
        if req.decision == "granted" and req.policy_version != POLICY_VERSIONS[req.purpose]:
            raise HTTPException(409, "안내 문구가 바뀌었습니다. 새로고침 후 다시 확인해 주세요.")
        removed = await call(store().record_consent, token["uid"], req.purpose, req.policy_version, req.decision)
        return {**(await call(store().consents, token["uid"])), "removed": removed}

    # -- documents -----------------------------------------------------------
    # Retired: LocalGateway answers 410 before create/rename handlers can run.
    @router.post("/api/documents", summary="(종료) 문서 저장 — 항상 410", status_code=201, deprecated=True)
    async def create_document(req: SaveDocumentRequest, token=Depends(member)):
        uid = token["uid"]
        if not await call(store().has_consent, uid, "document_storage"):
            raise HTTPException(403, "문서 보관 동의가 필요합니다.")
        ent = await call(store().entitlement, uid)
        if getattr(ctx, "enforce_quota", True) and req.generation_mode == "suggest" and not ent["limits"].get("generation"):
            raise HTTPException(403, "현재 플랜에서 사용할 수 없는 기능입니다.")
        try:
            # Same validation as /api/accept (protected terms, ids, hash format).
            payload = ctx.accept_model(**req.model_dump(exclude={"title"}))
        except ValidationError:
            raise HTTPException(422, "입력값 또는 편집 선택을 확인해 주세요.") from None
        try:
            result = await ctx.engine_accept(payload)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "편집 엔진을 사용할 수 없습니다.") from None
        if result.get("status") == "rolled_back" or "output" not in result:
            raise HTTPException(422, "검증을 통과하지 못한 결과는 저장할 수 없습니다.")
        output = result["output"]
        fields = {
            "title": req.title, "sourceText": req.text, "resultText": output,
            "options": {"genre": req.genre, "allowStructure": req.allow_structure,
                        "required": list(req.required), "generationMode": req.generation_mode},
            "acceptedEditIds": list(req.selected_ids), "keptOriginal": not req.selected_ids,
            "sourceSha256": req.source_sha256,
            "resultSha256": hashlib.sha256(output.encode()).hexdigest(),
            "engineVersion": result.get("version"), "charCount": code_points(req.text),
        }
        return await call(store().create_document, uid, fields, int(ent["limits"]["maxDocuments"]))

    @router.get("/api/documents", summary="저장한 문서 목록")
    async def list_documents(limit: int = Query(default=20, ge=1, le=100),
                             cursor: Optional[str] = Query(default=None, pattern=DOC_ID_PATTERN),
                             token=Depends(member)):
        return await call(store().list_documents, token["uid"], limit, cursor)

    @router.get("/api/documents/{doc_id}", summary="문서 상세")
    async def get_document(doc_id: str = Path(pattern=DOC_ID_PATTERN), token=Depends(member)):
        return await call(store().get_document, token["uid"], doc_id)

    @router.patch("/api/documents/{doc_id}", summary="(종료) 문서 제목 변경 — 항상 410", deprecated=True)
    async def rename_document(req: RenameRequest, doc_id: str = Path(pattern=DOC_ID_PATTERN), token=Depends(member)):
        return await call(store().rename_document, token["uid"], doc_id, req.title, req.expected_version)

    @router.delete("/api/documents/{doc_id}", summary="문서 삭제")
    async def delete_document(doc_id: str = Path(pattern=DOC_ID_PATTERN), token=Depends(member)):
        await call(store().delete_document, token["uid"], doc_id)
        return {"deleted": True}

    # -- preferences ----------------------------------------------------------
    @router.get("/api/account/preferences", summary="문체·편집 기본 설정")
    async def get_preferences(token=Depends(member)):
        saved = await call(store().preferences, token["uid"])
        return preferences_view(saved)

    @router.put("/api/account/preferences", summary="문체·편집 기본 설정 저장")
    async def put_preferences(req: PreferencesRequest, token=Depends(member)):
        return preferences_view(await call(store().set_preferences, token["uid"], req.model_dump()))

    # -- feedback -------------------------------------------------------------
    @router.post("/api/feedback", summary="편집 선택 통계 (동의 시에만)", status_code=201)
    async def feedback(req: FeedbackRequest, token=Depends(member)):
        if not await call(store().has_consent, token["uid"], "feedback_stats"):
            raise HTTPException(403, "편집 선택 통계 제공 동의가 필요합니다.")
        stored = await call(store().add_feedback, token["uid"], [e.model_dump() for e in req.events], req.engine_version)
        return {"stored": stored}

    @router.get("/api/feedback/summary", summary="내가 제공한 편집 선택 통계")
    async def feedback_summary(token=Depends(member)):
        return {"counts": await call(store().feedback_summary, token["uid"])}

    # -- support --------------------------------------------------------------
    @router.get("/api/support/reply-email", summary="본인의 문의 답변 이메일 기본값")
    async def reply_email(token=Depends(ctx.claims)):
        data = await active_member_data(token)
        # Never use the login alias or a previous ticket's reply address.
        address = None
        provider = _sign_in_provider(token)
        if data.get("username"):
            address = data.get("recoveryEmailLower")
        elif (provider in SOCIAL_EMAIL_PROVIDERS and data.get("socialProvider") in (None, provider)
              and _email_allowed(data, provider)):
            # Custom sign-ins may also have an unrelated Firebase email.
            # Prefer the current provider's address over a stale profile snapshot.
            claim = CUSTOM_EMAIL_CLAIMS.get(provider, "email")
            address = token.get(claim)
            if address is None and data.get("socialProvider") == provider:
                address = data.get("emailLower")
        return {"contact_email": _social_email(address)}

    @router.post("/api/support/guest-tickets", summary="로그인 전 계정 문의", status_code=201)
    async def guest_ticket(req: GuestTicketRequest):
        ctx.recovery_limits.check("ticket", req.contact_email)
        ticket_id = await call(store().create_guest_ticket, req.topic, req.contact_email, req.username, req.message)
        return {"ticket_id": ticket_id}

    @router.post("/api/support/tickets", summary="문의 접수", status_code=201)
    async def create_ticket(req: TicketRequest, token=Depends(member)):
        username = (await active_member_data(token)).get("username")
        fields = {"category": req.category, "subject": req.subject, "message": req.message,
                  "contactEmail": req.contact_email}
        return await call(store().create_ticket, token["uid"], username, fields)

    @router.get("/api/support/tickets", summary="내 문의 목록")
    async def my_tickets(token=Depends(member)):
        return {"tickets": await call(store().list_tickets, token["uid"])}

    @router.get("/api/admin/support/tickets", summary="문의 목록 (관리자)")
    async def all_tickets(status: Optional[Literal["open", "closed"]] = None,
                          after: Optional[str] = Query(default=None, pattern=DOC_ID_PATTERN),
                          token=Depends(ctx.admin)):
        rows = await call(store().list_tickets, None, status, 51, after)
        result = {"tickets": rows[:50]}
        if len(rows) > 50:
            result["next_cursor"] = rows[49]["id"]
        return result

    @router.post("/api/admin/support/tickets/{ticket_id}", summary="문의 상태 변경 (관리자)")
    async def set_ticket_status(req: TicketStatusRequest, ticket_id: str = Path(pattern=DOC_ID_PATTERN), token=Depends(ctx.admin)):
        return await call(store().set_ticket_status, token["uid"], ticket_id, req.status)

    # -- admin operations dashboard ---------------------------------------------
    @router.get("/api/admin/accounts/{uid}/payments", summary="회원별 결제 내역 (관리자)")
    async def admin_payments(uid: str = Path(pattern=UID_PATTERN),
                             after: Optional[str] = Query(default=None, min_length=1, max_length=1500,
                                                          pattern=r"^[^/]+$"),
                             token=Depends(ctx.admin)):
        return await call(store().payment_history, uid, after)

    @router.get("/api/admin/revenue", summary="결제 승인·환불 집계 (관리자)")
    async def admin_revenue(days: int = Query(default=7, ge=1, le=90),
                            start: Optional[str] = None, end: Optional[str] = None, token=Depends(ctx.admin)):
        period = report_dates(days, start, end)
        return await call(store().revenue, days, period)

    @router.get("/api/operator-info", summary="공개 운영자 및 문의 정보")
    async def public_operator():
        return await call(store().operator_info)

    @router.put("/api/admin/operator-info", summary="공개 운영자 및 문의 정보 변경")
    async def update_operator(req: OperatorInfo, token=Depends(ctx.admin)):
        return await call(store().save_operator_info, token["uid"], req)

    @router.get("/api/admin/policies", summary="정책 문서 목록 (관리자)")
    async def admin_policies(token=Depends(ctx.admin)):
        return {"policies": await call(store().list_policies)}

    @router.post("/api/admin/policies", summary="정책 문서 등록 (관리자)", status_code=201)
    async def admin_policy_create(req: PolicyRequest, token=Depends(ctx.admin)):
        return await call(store().save_policy, token["uid"], None, req.model_dump())

    @router.put("/api/admin/policies/{policy_id}", summary="정책 문서 수정 (관리자)")
    async def admin_policy_update(req: PolicyRequest, policy_id: str = Path(pattern=DOC_ID_PATTERN),
                                  token=Depends(ctx.admin)):
        return await call(store().save_policy, token["uid"], policy_id, req.model_dump())

    @router.delete("/api/admin/policies/{policy_id}", summary="정책 문서 삭제 (관리자)")
    async def admin_policy_delete(policy_id: str = Path(pattern=DOC_ID_PATTERN), token=Depends(ctx.admin)):
        return await call(store().delete_policy, token["uid"], policy_id)

    # -- admin plan grant (13, 19) -----------------------------------------------
    @router.post("/api/admin/accounts/{uid}/plan", summary="플랜 지정 (관리자)")
    async def admin_plan(req: PlanRequest, uid: str = Path(pattern=UID_PATTERN), token=Depends(ctx.admin)):
        return await call(store().set_plan, token["uid"], uid, req.plan_code, req.reason, req.expires_on)

    # -- deletion -------------------------------------------------------------
    @router.delete("/api/admin/accounts/{uid}", summary="회원 계정 삭제 (관리자)")
    async def admin_delete_account(req: AdminDeleteRequest, uid: str = Path(pattern=UID_PATTERN),
                                   token=Depends(ctx.admin)):
        return await call(store().admin_delete_member, ctx.backend(), token["uid"], uid, req,
                          getattr(ctx, "release_billing", None))

    @router.post("/api/account/withdrawal", summary="카카오·네이버 탈퇴 본인 확인 시작")
    async def begin_withdrawal(token=Depends(member)):
        provider = _sign_in_provider(token)
        if provider not in ("kakao", "naver"):
            raise HTTPException(403, "로그인 방식을 확인해 주세요.")
        nonce = uuid.uuid4().hex
        await call(store()._user(token["uid"]).update, {"withdrawal": {
            "nonce": nonce, "provider": provider, "started": time.time(), "verified": False}})
        return {"nonce": nonce, "provider": provider}

    @router.delete("/api/account", summary="회원 탈퇴와 개인정보 삭제")
    async def delete_account(req: DeleteAccountRequest, request: Request, response: Response, token=Depends(member)):
        uid = token["uid"]
        provider = _sign_in_provider(token)
        if provider in ("kakao", "naver"):
            verified = req.withdrawal and await call(store().withdrawal_proof, uid, provider, req.withdrawal, True)
        else:
            verified = (provider in ("google.com", "apple.com", "password")
                        and not req.withdrawal and 0 <= time.time() - token.get("auth_time", 0) <= 300)
        if not verified:
            raise HTTPException(403, "탈퇴하려면 동일한 계정으로 다시 인증해 주세요.")
        release = getattr(ctx, "release_billing", None)
        try:
            social = await run_in_threadpool(social_keys, provider, token, ctx.backend())
            sub = await run_in_threadpool(lambda: store().db.collection("subscriptions").document(uid).get().to_dict() or {})
            if release is not None and not sub.get("autoRenew"):
                await run_in_threadpool(release, uid)        # PG billing key, if any, before the record goes
            removed = await run_in_threadpool(store().delete_member, uid, social=social)
        except Conflict:
            raise HTTPException(409, "자동 갱신 구독을 먼저 해지해 주세요.") from None
        except Exception:
            raise HTTPException(503, "탈퇴를 처리하지 못했습니다. 다시 시도해 주세요.") from None
        result = {"deleted": True, "removed": removed}
        if "rejoin_at" in removed:
            result["rejoin_at"] = removed.pop("rejoin_at")
        if provider != "password":
            from web_starter.social import COOKIE, revoke_grant
            if provider in ("kakao", "naver"):
                credential = request.cookies.get(COOKIE)
                response.delete_cookie(COOKIE, path="/api/account", httponly=True, secure=True, samesite="strict")
            else:
                credential = req.provider_token.get_secret_value() if req.provider_token else None
            # Apple needs the still-valid Firebase ID token. A provider outage
            # must not prevent deletion of the user's remaining login record.
            try:
                result["unlinked"] = await run_in_threadpool(
                    revoke_grant, ctx.social_config, provider, uid, req.withdrawal, credential, token,
                    req.firebase_key, request.headers["authorization"].partition(" ")[2].strip())
            except Exception:
                result["unlinked"] = False
        try:
            await run_in_threadpool(ctx.backend().delete_auth_user, uid)
        except Exception:
            raise HTTPException(503, "로그인 정보 삭제에 실패했습니다. 다시 시도해 주세요.") from None
        return result


class ReviewQuota:
    """Per-member quota around /api/review. Anonymous requests pass through."""

    def __init__(self, ctx):
        self.ctx = ctx

    async def begin(self, request: Request, text, generation_mode):
        header = request.headers.get("authorization")
        if not header:
            return None
        # A bad token is 401, never a silent fallback to anonymous use.
        token = await run_in_threadpool(self.ctx.claims, request)
        members = getattr(self.ctx.backend(), "members", None)
        if members is None:
            return None
        uid = token["uid"]
        try:
            user = await run_in_threadpool(lambda: members._user(uid).get().to_dict())
            if user and user.get("status") != "active":
                raise HTTPException(403, "이용이 제한된 계정입니다.")
            ent = await run_in_threadpool(members.entitlement, uid)
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(503, "사용량을 확인하지 못했습니다.") from None
        limits = ent["limits"]
        chars = code_points(text)
        enforce = getattr(self.ctx, "enforce_quota", True)
        # Beta: usage is still recorded, but plan limits do not block reviews.
        if enforce and chars > int(limits["maxCharsPerReview"]):
            raise HTTPException(413, f"현재 플랜은 한 번에 {int(limits['maxCharsPerReview']):,}자까지 분석할 수 있습니다.")
        if enforce and generation_mode == "suggest" and not limits.get("generation"):
            raise HTTPException(403, "현재 플랜에서 사용할 수 없는 기능입니다.")
        key = request.headers.get("idempotency-key") or uuid.uuid4().hex
        if not (8 <= len(key) <= 64) or not key.replace("-", "").isalnum():
            raise HTTPException(422, "요청 식별자를 확인해 주세요.")
        period = period_of()
        try:
            await run_in_threadpool(members.reserve, uid, key, chars, limits, period, enforce)
        except QuotaExceeded as exc:
            raise HTTPException(429, exc.message) from None
        except Duplicate:
            raise HTTPException(409, "이미 처리한 요청입니다.") from None
        except Exception:
            raise HTTPException(503, "사용량을 확인하지 못했습니다.") from None
        return _Reservation(members, uid, key, period, chars)


class _Reservation:
    def __init__(self, members, uid, key, period, chars):
        self.members, self.uid, self.key, self.period, self.chars = members, uid, key, period, chars
        self.started = time.monotonic()

    async def finish(self, success, category=None):
        try:
            await run_in_threadpool(self.members.finish, self.uid, self.key, self.period, self.chars, success,
                                    (time.monotonic() - self.started) * 1000, category)
        except Exception:
            pass  # The reservation expires by TTL; never fail a finished review over bookkeeping.
