"""Request-scoped correction pipeline around the read-only HWT engine.

Both specialists run on each editable segment. Router scores are diagnostic.
Local changes from the editors and bounded contextual rules are deduplicated,
licensed, checked for meaning and ranked before document-wide verification.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from difflib import SequenceMatcher
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENGINE = ROOT / "hwt_engine_v50"
MAX_UNIT_CHARS = 180
SEMANTIC_CHANGE_REJECT = 0.5
NOTE = ("parameters_invoked는 실제 추론에 참여한 모델의 구성 파라미터 합계입니다. "
        "개별 파라미터의 연산 기여도를 뜻하지 않습니다.")


# --------------------------------------------------------------------------- config

def neural_default_selected() -> bool:
    """Neural corrections start unselected unless HWT_NEURAL_DEFAULT_SELECTED=1.

    Real-document checks (2026-12-08) found wrong corrections reaching the
    preview, so a person must opt in to each one until quality is proven."""
    value = os.environ.get("HWT_NEURAL_DEFAULT_SELECTED", "0").strip()
    if value not in ("0", "1"):
        raise ValueError("HWT_NEURAL_DEFAULT_SELECTED must be '0' or '1'")
    return value == "1"


def neural_mode_default() -> str:
    mode = os.environ.get("HWT_NEURAL_MODE", "off").strip().lower()
    if mode not in ("off", "standard"):
        raise ValueError("HWT_NEURAL_MODE must be 'off' or 'standard'")
    return mode


def _registry() -> dict:
    path = ROOT / "model_store" / "registry.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"active": {}, "models": {}}


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


@lru_cache(maxsize=4)
def model_config(gap_id: str) -> dict:
    """Model set for one gap_editor version; weights verified against the registry."""
    from hwt_orchestrator import releases
    ok, why = releases.deployable(gap_id)
    if not ok:
        raise ValueError(f"gap editor {gap_id} is not deployable: {why}")
    spec = {
        "edit_router_v32": ENGINE / "models" / "edit_router_v32",
        "gap_editor": releases.weights_dir(gap_id),
        "attention_editor_v23": ENGINE / "models" / "attention_editor_v23",
        "semantic_pair_v24": ENGINE / "models" / "semantic_pair_v24",
        "editorial_rank_v50": ENGINE / "models" / "editorial_rank_v50",
    }
    digests = {name: _sha(folder / "weights.pt") for name, folder in spec.items()}
    release = hashlib.sha256(json.dumps([gap_id, sorted(digests.items())]).encode()).hexdigest()[:16]
    return {"gap_id": gap_id, "dirs": spec, "sha256": digests, "release_id": release}


def active_models() -> dict:
    from hwt_orchestrator import releases
    return model_config(releases.active_version())


@lru_cache(maxsize=2)
def load_models(gap_id: str) -> dict:
    """Load every model once per process and version (weights stay warm)."""
    import sys
    if str(ENGINE) not in sys.path:
        sys.path.insert(0, str(ENGINE))
    from clre.edit_router import EditRouter
    from clre.gap_editor import GapEditor
    from clre.attention_editor import AttentionEditor
    from clre.semantic_learning import SemanticModel
    from clre.editorial_rank import load_ranker
    d = model_config(gap_id)["dirs"]
    objs = {
        "edit_router_v32": EditRouter.load(d["edit_router_v32"]),
        "gap_editor": GapEditor.load(d["gap_editor"]),
        "attention_editor_v23": AttentionEditor.load(d["attention_editor_v23"]),
        "semantic_pair_v24": SemanticModel.load(d["semantic_pair_v24"] / "weights.pt"),
        "editorial_rank_v50": load_ranker(),
    }
    nets = {"edit_router_v32": objs["edit_router_v32"].model, "gap_editor": objs["gap_editor"].model,
            "attention_editor_v23": objs["attention_editor_v23"].model,
            "semantic_pair_v24": objs["semantic_pair_v24"].network, "editorial_rank_v50": objs["editorial_rank_v50"]}
    params = {k: sum(p.numel() for p in v.parameters()) for k, v in nets.items()}
    return {"models": objs, "parameters": params}


def reset_caches() -> None:
    from hwt_orchestrator import releases
    model_config.cache_clear(); load_models.cache_clear(); _available.cache_clear()
    releases._cache.update(at=0.0, version=None)


# Process-wide aggregate counters for /api/models/status (counts only, no text).
_STATS_LOCK = threading.Lock()
STATS = {"started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "reviews": {"off": 0, "standard": 0},
         "neural_stage_errors": 0, "model_calls": {}, "edits_added": 0, "rejections": {}}


def _record(mode: str, tracker, added: int, error: bool) -> None:
    with _STATS_LOCK:
        STATS["reviews"][mode] = STATS["reviews"].get(mode, 0) + 1
        STATS["neural_stage_errors"] += int(error)
        STATS["edits_added"] += added
        if tracker is not None:
            for name, n in tracker.calls.items():
                STATS["model_calls"][name] = STATS["model_calls"].get(name, 0) + n
            for reason, n in tracker.rejections.items():
                STATS["rejections"][reason] = STATS["rejections"].get(reason, 0) + n


def stats() -> dict:
    with _STATS_LOCK:
        return json.loads(json.dumps(STATS))


@lru_cache(maxsize=1)
def _available() -> tuple[int, int]:
    """Unique engine weight sets + retrained versions present on disk."""
    reg = _registry()
    seen, total = set(), 0
    for m in reg.get("models", {}).values():
        if m.get("weights_sha256") and m["weights_sha256"] not in seen and m.get("parameters"):
            seen.add(m["weights_sha256"]); total += m["parameters"]
    return len(seen), total


# --------------------------------------------------------------------------- tracking

class Tracker:
    ROLES = {"edit_router_v32": "routing", "gap_editor": "correction_candidates",
             "attention_editor_v23": "particle_candidates", "semantic_pair_v24": "meaning_cross_check",
             "editorial_rank_v50": "candidate_scoring"}

    def __init__(self):
        self.calls = {k: 0 for k in self.ROLES}
        self.ms = {k: 0.0 for k in self.ROLES}
        self.candidates = {k: 0 for k in self.ROLES}
        self.accepted = {k: 0 for k in self.ROLES}
        self.rejections: dict[str, int] = {}
        self.skips: dict[str, int] = {}
        self.failures: dict[str, int] = {}
        # These rows belong only to the response. Never include in stats,
        # execution summaries, logs, member events or a cross-request cache.
        self.review_rows: list[dict] = []
        self.pending_individual: list[dict] = []
        self.units = self.segments = self.protected = 0
        self.total = self.contextual = self.duplicates = self.kept = 0

    def fail(self, name):
        self.failures[name] = self.failures.get(name, 0) + 1

    def coverage(self):
        return {"units": self.units, "segments": self.segments, "protected_spans": self.protected,
                "candidates": self.total, "context_candidates": self.contextual, "duplicates": self.duplicates,
                "rejected": sum(self.rejections.values()), "accepted": self.kept, "model_errors": self.failures}

    def run(self, name, fn, *args):
        t = time.perf_counter()
        try:
            result = fn(*args)
            self.calls[name] += 1
            return result
        finally:
            self.ms[name] += (time.perf_counter() - t) * 1000

    def reject(self, reason, proposal):
        self.rejections[reason] = self.rejections.get(reason, 0) + 1
        row = {k: proposal[k] for k in ("start", "end", "original", "replacement")}
        row.update(sources=proposal["proposal_sources"], reason=reason, selectable=False, safety="locked")
        self.review_rows.append(row)
        return row

    def skip(self, reason):
        self.skips[reason] = self.skips.get(reason, 0) + 1


def _generator_record(report: dict) -> tuple[dict | None, dict | None]:
    """style_generator_v50 runs in web_starter.generation (generation_mode="suggest"),
    outside the orchestrator. Report it here too so the execution record is complete:
    (invoked entry, not-invoked entry)."""
    g = report.get("generation") or {}
    attempted = int(g.get("attempted") or 0)
    if attempted:
        params = (_registry().get("models", {}).get("style_generator_v50") or {}).get("parameters")
        return ({"model_id": "style_generator_v50", "parameters": params, "calls": attempted, "ms": None,
                 "candidates": attempted, "candidates_accepted": int(g.get("suggested") or 0),
                 "role": "sentence_generation_suggestions"}, None)
    if report.get("generation_mode", g.get("mode", "off")) == "off":
        reason = "generation_mode_off"
    elif g.get("failure"):
        reason = "generation_" + g["failure"]
    else:
        reason = "no_eligible_input"
    return None, {"model_id": "style_generator_v50", "reason": reason}


def execution_summary(tracker: Tracker | None, mode: str, report: dict, cfg: dict | None = None,
                      loaded: dict | None = None) -> dict:
    n_avail, p_avail = _available()
    base = {"mode": mode, "models_available": n_avail, "parameters_available": p_avail, "note": NOTE}
    # The engine's own lattice scores every rule candidate with editorial_rank_v50.
    engine_rank_calls = int(report.get("candidate_count") or 0)
    gen_invoked, gen_not_invoked = _generator_record(report)
    if tracker is None:
        invoked = []
        if engine_rank_calls:
            invoked.append({"model_id": "editorial_rank_v50", "parameters": 74313, "calls": engine_rank_calls,
                            "ms": None, "candidates": 0, "candidates_accepted": 0, "role": "rule_candidate_scoring"})
        loaded_ids, loaded_params = ["editorial_rank_v50"], 74313
        not_invoked = [{"model_id": "neural_orchestrator", "reason": "neural_mode_off" if mode == "off"
                        else "neural_stage_unavailable"}]
    else:
        invoked, not_invoked = [], []
        for name, role in Tracker.ROLES.items():
            calls = tracker.calls[name] + (engine_rank_calls if name == "editorial_rank_v50" else 0)
            model_id = cfg["gap_id"] if name == "gap_editor" else name
            if calls:
                invoked.append({"model_id": model_id, "parameters": loaded["parameters"][name], "calls": calls,
                                "ms": round(tracker.ms[name], 2), "candidates": tracker.candidates[name],
                                "candidates_accepted": tracker.accepted[name], "role": role})
            else:
                reason = "model_error" if name in tracker.failures else (
                    "no_verified_candidates" if tracker.segments and name in ("semantic_pair_v24", "editorial_rank_v50")
                    else "no_eligible_input")
                not_invoked.append({"model_id": model_id, "reason": reason})
        loaded_ids = [cfg["gap_id"] if k == "gap_editor" else k for k in loaded["parameters"]]
        loaded_params = sum(loaded["parameters"].values())
    if gen_invoked:
        invoked.append(gen_invoked)
        loaded_ids = loaded_ids + ["style_generator_v50"]
        loaded_params += gen_invoked["parameters"] or 0
    else:
        not_invoked.append(gen_not_invoked)
    return {**base, "release_id": cfg["release_id"] if cfg and tracker is not None else None,
            "models_loaded": loaded_ids, "parameters_loaded": loaded_params,
            "models_invoked": invoked, "parameters_invoked": sum(m["parameters"] or 0 for m in invoked),
            "models_not_invoked": not_invoked, "coverage": tracker.coverage() if tracker is not None else None,
            "rejection_counts": tracker.rejections if tracker else {}, "skip_counts": tracker.skips if tracker else {}}


# --------------------------------------------------------------------------- spans

def span_edits(src: str, cand: str) -> list[tuple[int, int, str]] | None:
    """Split a whole-sentence candidate into word-level span edits (a, b, replacement)."""
    ops = SequenceMatcher(None, src, cand, autojunk=False).get_opcodes()
    posmap = {}
    for tag, i1, i2, j1, j2 in ops:
        posmap.setdefault(i1, j1); posmap[i2] = j2
        if tag == "equal":
            for p in range(i1, i2 + 1):
                posmap[p] = j1 + (p - i1)
    ranges = []
    for tag, i1, i2, _, _ in ops:
        if tag == "equal":
            continue
        a, b = i1, i2
        while a > 0 and src[a - 1] != " ":
            a -= 1
        while b < len(src) and src[b] != " ":
            b += 1
        if ranges and a <= ranges[-1][1]:
            ranges[-1] = (ranges[-1][0], max(b, ranges[-1][1]))
        else:
            ranges.append((a, b))
    out = []
    for a, b in ranges:
        if a not in posmap or b not in posmap or a >= b:
            return None
        out.append((a, b, cand[posmap[a]:posmap[b]]))
    rebuilt, pos = [], 0
    for a, b, r in out:
        rebuilt += [src[pos:a], r]; pos = b
    rebuilt.append(src[pos:])
    return out if "".join(rebuilt) == cand else None


def edit_id(report: dict, edit: dict, release_id: str, service_version: str) -> str:
    data = [service_version, report["version"], report["source_sha256"], report["genre"], report["allow_structure"],
            report["required"], "neural", release_id, edit["start"], edit["end"], edit["original"],
            edit["replacement"], edit["rule"], edit["source"]]
    return hashlib.sha256(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()[:24]


# --------------------------------------------------------------------------- stage

def _protected_mask(text: str, required: list[str]) -> bytearray:
    """Mask real protected spans, including repetitions and overlapping terms."""
    from clre.document_editor import protected_spans
    from clre.reconstruction import PROTECTED

    spans, unmatched = protected_spans(text)
    if unmatched:
        return bytearray(b"\1") * len(text)
    mask = bytearray(len(text))
    for a, b in spans:
        mask[a:b] = b"\1" * (b - a)
    # Engine spans include paired delimiters, URLs and emails. Extend the
    # DOI/ISBN marker to the identifier itself, even when it contains hyphens.
    for match in re.finditer(r"\b(?:doi\b[:\s]*\S+|ISBN\b[:\s]*(?:[\dX-][ \t]*)+)", text, re.I):
        mask[match.start():match.end()] = b"\1" * len(match[0])
    for m in PROTECTED.finditer(text):
        mask[m.start():m.end()] = b"\1" * len(m[0])
    for term in set(required):
        if not term:
            continue
        start = text.find(term)
        while start >= 0:
            mask[start:start + len(term)] = b"\1" * len(term)
            start = text.find(term, start + 1)
    return mask


def _segments(text: str, units: list[dict], mask: bytearray):
    """Use original code point offsets even across quotes, CRLF and long lines."""
    limit = MAX_UNIT_CHARS - 4  # room for insertions during pair verification
    for unit in units:
        pos, end = unit["start"], unit["end"]
        if unit.get("protected") and not any(mask[pos:end]):
            continue  # unknown protection from a future engine version
        while pos < end:
            if mask[pos] or text[pos].isspace():
                pos += 1
                continue
            stop = pos
            while stop < end and not mask[stop] and text[stop] not in "\r\n" and stop - pos < limit:
                stop += 1
            if stop < end and not mask[stop] and not text[stop].isspace():
                # Prefer the end of a word. A single oversized token still
                # advances, but cannot be rewritten across the artificial seam.
                split = next((i for i in range(stop - 1, pos, -1) if text[i].isspace()), None)
                if split is not None:
                    stop = split
            segment = text[pos:stop].rstrip()
            if any(c.isalnum() for c in segment):
                yield unit, pos, segment
            pos = stop


def _seam_windows(text, windows, mask):
    for (unit, left, first), (next_unit, right, second) in zip(windows, windows[1:]):
        end = left + len(first)
        if next_unit["id"] != unit["id"] or right - end > 24 or any(mask[end:right]):
            continue
        if any(ch in "\r\n" for ch in text[end:right]):
            continue
        a, b = max(left, end-68), min(right + len(second), right+68)
        if a > left:
            a = next((i+1 for i in range(a, end-16) if text[i].isspace()), a)
        if b < right+len(second):
            b = next((i for i in range(b, right+16, -1) if text[i].isspace()), b)
        yield unit, a, text[a:b], right-a


def _particle_candidate(editor, s):
    # Preserve the trained path decoder where it actually runs. Its copy-only
    # shortcut otherwise bypasses the network, so score the raw token actions
    # and limit them to verified particle corrections below.
    out = editor.generate(s)
    if out.get("model_scored") is False:
        return {"candidate": editor.raw(s), "particles_only": True}
    return out


def _unit_candidates(s: str, models: dict, tracker: Tracker, pool, profile, seam=None) -> list[dict]:
    """Run both editors for every segment and consolidate identical local edits."""
    from hwt_orchestrator.validators import contextual_edits, verify_correction
    from hwt_orchestrator.document_review import phrases
    jobs = {
        "gap_editor": pool.submit(tracker.run, "gap_editor", models["gap_editor"].generate, s),
        "attention_editor_v23": pool.submit(tracker.run, "attention_editor_v23", _particle_candidate,
                                            models["attention_editor_v23"], s),
    }
    try:
        probs = tracker.run("edit_router_v32", models["edit_router_v32"].predict, s)
    except Exception:
        tracker.fail("edit_router_v32")
        probs = {}

    found = {}

    def nominate(a, b, repl, source, particles_only=False, reason=None, license_info=None):
        if seam is not None and not (a < seam + 12 and b > seam - 12):
            return
        if s[a:b] == repl:
            return
        tracker.total += 1
        if source in tracker.candidates:
            tracker.candidates[source] += 1
        else:
            tracker.contextual += 1
        local = s[:a] + repl + s[b:]
        if local in found:
            tracker.duplicates += 1
        entry = found.setdefault(local, {"span": (a, b, repl), "sources": [], "router": probs,
                                         "particles_only": True})
        entry["sources"].append(source)
        if license_info:
            entry["license_info"] = license_info
        if reason:
            entry["reason"] = reason
        entry["particles_only"] &= particles_only
        if b - a < entry["span"][1] - entry["span"][0]:
            entry["span"] = (a, b, repl)

    for name, job in jobs.items():
        try:
            out = job.result()
        except Exception:
            tracker.fail(name)
            continue
        cand = out.get("candidate")
        if not out.get("terminated", True) or not cand or cand == s:
            continue
        spans = span_edits(s, cand)
        if not spans:
            nominate(0, len(s), cand, name, reason="span_split")
            continue
        for a, b, repl in spans:
            nominate(a, b, repl, name, out.get("particles_only", False))
    for a, b, repl, _ in contextual_edits(s):
        nominate(a, b, repl, "context_rule")

    for a, b, repl, kind, explanation in phrases(s, profile):
        nominate(a, b, repl, "style_rule", license_info=(kind, explanation))

    for local, c in found.items():
        c["candidate"] = local
        if c.get("reason"):
            continue
        if not local.strip() or len(local) > MAX_UNIT_CHARS:
            c["reason"] = "candidate_length"
            continue
        if "license_info" in c:
            c["types"] = [c["license_info"][0]]
            continue
        verdict = verify_correction(s, local)
        if not verdict["ok"]:
            c["reason"] = "verifier:" + (verdict["reason"] or "unknown")
        elif c["particles_only"] and verdict["types"] != ["particle"]:
            c["reason"] = "verifier:particle_only"
        else:
            c["types"] = verdict["types"]
    return list(found.values())


def _segment_edits(text, unit, offset, s, genre, cfg, models, tracker, pool, existing, profile, seam=None):
    from clre.document_context import context_audit
    from clre.unified_editorial import pair_evidence

    from hwt_orchestrator.validators import individual_license

    scored = []
    for c in _unit_candidates(s, models, tracker, pool, profile, seam):
        a, b, repl = c["span"]
        start, end = offset + a, offset + b
        local = c["candidate"]
        sources = [cfg["gap_id"] if name == "gap_editor" else name for name in c["sources"]]
        proposal = {"start": start, "end": end, "original": text[start:end], "replacement": repl,
                    "proposal_sources": sources}
        reason = c.get("reason")
        # Fail closed. Only a bounded orthographic or wording alternative proposed
        # by the gap editor may go through a second independent verification.
        if reason and not (reason in {"verifier:unlicensed_replace", "verifier:unlicensed_insert",
                                     "verifier:unlicensed_delete"} and "gap_editor" in c["sources"]
                           and individual_license(s, local)):
            tracker.reject(reason, proposal)
            continue
        if ((a == 0 and start and text[start - 1].isalnum() and s[0].isalnum()) or
                (b == len(s) and end < len(text) and text[end].isalnum() and s[-1].isalnum())):
            tracker.reject("word_boundary", proposal)
            continue
        if any(start < e["end"] and e["start"] < end for e in existing):
            tracker.reject("overlaps_rule_edit", proposal)
            continue
        try:
            sem = tracker.run("semantic_pair_v24", models["semantic_pair_v24"].scores, s, local)
            changed = sem["changed"]
            safe_meaning = not isinstance(changed, bool) and 0 <= changed < SEMANTIC_CHANGE_REJECT
        except Exception:
            tracker.fail("semantic_pair_v24")
            tracker.reject("model_error", proposal)
            continue
        if not safe_meaning:
            tracker.reject("semantic_change", proposal)
            continue
        checks = pair_evidence(s, local, [{"start": a, "end": b, "original": s[a:b], "replacement": repl}])
        checks["document_context"] = context_audit(s, local)["passed"]
        if not all(checks.values()):
            tracker.reject("engine_unit_checks", proposal)
            continue
        if reason:
            # Never expose these as preselected edits or as server accept IDs.
            tracker.pending_individual.append(tracker.reject(reason, proposal))
            continue
        try:
            rank = tracker.run("editorial_rank_v50", models["editorial_rank_v50"].score, s, local, genre)
        except Exception:
            tracker.fail("editorial_rank_v50")
            tracker.reject("model_error", proposal)
            continue
        names = [cfg["gap_id"] if m == "gap_editor" else m for m in c["sources"] if m in tracker.ROLES]
        edit_type = "+".join(c["types"])
        label = {"spacing": "띄어쓰기", "spelling": "맞춤법", "particle": "조사", "duplicate": "중복 표현", "style": "문체"}
        scored.append({
            **proposal,
            "rule": "phrase_correction" if "license_info" in c else "neural_correction" if names else "contextual_correction",
            "reason": c["license_info"][1] if "license_info" in c else (
                ("신경망 교정 제안 · " if names else "문맥 규칙 제안 · ") + "·".join(label[t] for t in c["types"])),
            "source": "neural" if names else "rule", "default_selected": False, "structure": False, "priority": 1,
            "preview_start": None, "preview_end": None,
            "unit": unit["id"], "paragraph": unit["paragraph"], "checks": checks,
            "edit_type": edit_type, "model_id": names[0] if names else None, "models": names,
            "context_rule": "context_rule" in c["sources"] or "style_rule" in c["sources"], "rank_score": round(rank, 4),
            "router": {k: round(v, 4) for k, v in c["router"].items()},
            "semantic": {k: round(v, 4) for k, v in sem.items()},
            "requires_human_review": True, "semantic_equivalence_verified": False,
        })
    # Independent edits survive together. Only competing spans need a winner.
    chosen = []
    for e in sorted(scored, key=lambda x: (-(len(x["models"]) + x["context_rule"]), -x["rank_score"], x["start"])):
        if any(e["start"] < prev["end"] and prev["start"] < e["end"] for prev in chosen):
            tracker.reject("conflicting_span", e)
        else:
            chosen.append(e)
    return sorted(chosen, key=lambda e: e["start"])


def neural_corrections(report: dict, service_version: str, cfg: dict, loaded: dict) -> tuple[dict, Tracker]:
    """Add verified corrections to an engine report (in place)."""
    from clre.document_editor import compose
    from clre.document_context import context_audit
    from clre.unified_editorial import pair_evidence

    tracker = Tracker()
    if report["status"] == "rolled_back":
        tracker.skip("engine_rolled_back")
        return report, tracker
    text, genre, required = report["original"], report["genre"], report["required"]
    mask = _protected_mask(text, required)
    from hwt_orchestrator.document_review import writing_notes
    profile = report.get("document_type") or genre
    report["writing_notes"] = writing_notes(report, mask, profile)
    tracker.protected = sum(1 for i, v in enumerate(mask) if v and (not i or not mask[i - 1]))
    existing = {}
    for e in report["edits"]:
        existing.setdefault(e["unit"], []).append(e)
    proposals = []
    seen = set()
    windows = list(_segments(text, report["units"], mask))
    with ThreadPoolExecutor(max_workers=2, thread_name_prefix="proofread") as pool:
        for unit, offset, s in windows:
            seen.add(unit["id"])
            tracker.segments += 1
            proposals.extend(_segment_edits(text, unit, offset, s, genre, cfg, loaded["models"], tracker,
                                            pool, existing.get(unit["id"], ()), profile))
        # Cross-check only real split boundaries. Never combine separate units
        # or inspect through a quote, required expression or newline.
        grouped = {}
        for row in proposals:
            grouped.setdefault(row["unit"], []).append(row)
        for unit, offset, s, seam in _seam_windows(text, windows, mask):
            tracker.segments += 1
            extra = _segment_edits(text, unit, offset, s, genre, cfg, loaded["models"], tracker,
                                   pool, existing.get(unit["id"], ()), profile, seam)
            current = grouped.setdefault(unit["id"], [])
            for e in extra:
                if any(e["start"] == p["start"] and e["end"] == p["end"] and
                       e["replacement"] == p["replacement"] for p in current):
                    tracker.duplicates += 1
                elif any(e["start"] < p["end"] and p["start"] < e["end"] for p in current):
                    tracker.reject("conflicting_span", e)
                else:
                    current.append(e)
                    proposals.append(e)
    proposals.sort(key=lambda e: e["start"])
    tracker.units = len(seen)
    for unit in report["units"]:
        if unit["id"] not in seen:
            tracker.skip("protected" if any(mask[unit["start"]:unit["end"]]) else "no_eligible_text")
    if tracker.failures:
        report.setdefault("warnings", []).append("neural_stage_unavailable:partial")
    # Document-level transaction: keep neural edits that pass together with the rule preview.
    defaults = [e for e in report["edits"] if e.get("default_selected", True) and e.get("preview_start") is not None]

    def passes(edits):
        try:
            preview, _ = compose(text, edits)
        except ValueError:
            return False
        checks = pair_evidence(text, preview, edits, required)
        checks["discourse_markers"] = context_audit(text, preview)["passed"]
        return all(checks.values())

    def admit(batch, base):
        # Check a whole batch at once; split in halves only when it fails.
        if not batch:
            return []
        if passes(base + batch):
            return batch
        if len(batch) == 1:
            tracker.reject("document_checks", batch[0]); return []
        mid = len(batch) // 2
        left = admit(batch[:mid], base)
        return left + admit(batch[mid:], base + left)

    kept = admit(proposals, defaults)
    tracker.kept = len(kept)
    if tracker.pending_individual:
        # Separate pool, checked against *all* ordinary edits (including
        # unchecked ones). A competing or unsafe row stays view-only.
        occupied = mask.copy()
        for e in report["edits"] + kept:
            occupied[e["start"]:e["end"]] = b"\1" * (e["end"] - e["start"])
        allowed = []
        for row in tracker.pending_individual:
            a, b = row["start"], row["end"]
            if any(occupied[a:b]):
                row["safety"] = "conflicting_span"
                continue
            occupied[a:b] = b"\1" * (b - a)
            allowed.append(row)
        if allowed:
            safe = passes(allowed) and passes(defaults + kept + allowed)
            for row in allowed:
                row.update(selectable=safe, safety="verified" if safe else "document_checks")
    report["review_candidates"] = sorted(tracker.review_rows, key=lambda row: (row["start"], row["end"]))
    for p in kept:
        p["id"] = edit_id(report, p, cfg["release_id"], service_version)
        for m in p["models"]:
            key = "gap_editor" if m == cfg["gap_id"] else m
            if key in tracker.accepted:
                tracker.accepted[key] += 1
    selected_by_default = neural_default_selected()
    for p in kept:
        p["default_selected"] = selected_by_default
    changed = {p["unit"] for p in kept}
    if kept and not selected_by_default:
        # Offered for individual selection only: the preview, its checks and the
        # rule edits' preview offsets stay exactly as the engine produced them.
        # admit() above already verified every kept edit together with the rule
        # defaults, so any combination a user selects is re-checked at accept.
        report["edits"] = sorted(report["edits"] + kept, key=lambda e: e["start"])
        report["status"] = "review_required"
        for unit in report["units"]:
            if unit["id"] in changed:
                unit["status"] = "review_required"
    elif kept:
        all_defaults = defaults + kept
        preview, mapped = compose(text, all_defaults)
        positions = {(e["start"], e["end"]): (e["preview_start"], e["preview_end"]) for e in mapped}
        for e in report["edits"] + kept:
            if (e["start"], e["end"]) in positions and (e in all_defaults):
                e["preview_start"], e["preview_end"] = positions[(e["start"], e["end"])]
        checks = pair_evidence(text, preview, all_defaults, required)
        checks["discourse_markers"] = context_audit(text, preview)["passed"]
        report["edits"] = sorted(report["edits"] + kept, key=lambda e: e["start"])
        report["preview"] = preview
        report["checks"] = checks
        report["status"] = "review_required"
        report["changed_units"] = len({e["unit"] for e in report["edits"] if e.get("default_selected", True)})
        for unit in report["units"]:
            if unit["id"] in changed:
                unit["status"] = "review_required"
    return report, tracker


def run(report: dict, mode: str, service_version: str) -> dict:
    """Entry point used by the web service after the engine review."""
    t = time.perf_counter()
    report["neural_mode"] = mode
    report["analysis_id"] = uuid.uuid4().hex
    tracker, cfg, loaded, error = None, None, None, False
    if mode == "standard":
        try:
            # Resolve the active version once so the whole request uses one model set.
            cfg = active_models()
            loaded = load_models(cfg["gap_id"])
            report, tracker = neural_corrections(report, service_version, cfg, loaded)
            error = bool(tracker.failures)
        except Exception as exc:  # noqa: BLE001 - neural stage must never break the rule review
            report.setdefault("warnings", []).append("neural_stage_unavailable:" + type(exc).__name__)
            tracker, error = None, True
    report["neural_execution"] = execution_summary(tracker, mode, report, cfg, loaded)
    report["release_id"] = report["neural_execution"]["release_id"]
    report.setdefault("timing_ms", {})["neural_stage"] = round((time.perf_counter() - t) * 1000, 2)
    _record(mode, tracker, sum(e.get("source") == "neural" for e in report["edits"]), error)
    return report


def reverify_selection(report: dict, selected_ids: list[str]) -> bool:
    """Accept-time re-check for selected neural edits (on top of engine checks)."""
    from hwt_orchestrator.validators import verify_correction
    selected = set(selected_ids)
    chosen = [e for e in report["edits"] if e["id"] in selected and
              (e.get("source") == "neural" or e["rule"] in ("contextual_correction", "phrase_correction"))]
    if not chosen:
        return True
    text = report["original"]
    mask = _protected_mask(text, report["required"])
    remaining = {e["id"] for e in chosen}
    by_unit = {}
    for edit in chosen:
        by_unit.setdefault(edit["unit"], []).append(edit)
    from hwt_orchestrator.document_review import phrases
    windows = list(_segments(text, report["units"], mask))
    seams = [(unit, offset, s) for unit, offset, s, _ in _seam_windows(text, windows, mask)]
    for unit, offset, s in windows + seams:
        for e in by_unit.get(unit["id"], ()):
            a, b = e["start"] - offset, e["end"] - offset
            if not 0 <= a < b <= len(s):
                continue
            if e["original"] != s[a:b]:
                return False
            local = s[:a] + e["replacement"] + s[b:]
            licensed = verify_correction(s, local)["ok"]
            if e["rule"] == "phrase_correction":
                profile = report.get("document_type") or report["genre"]
                licensed = any(s[:i] + repl + s[j:] == local for i, j, repl, _, _ in phrases(s, profile))
            if licensed:
                remaining.discard(e["id"])
    return not remaining
