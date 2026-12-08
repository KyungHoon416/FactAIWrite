"""Neural correction stage that runs after the frozen engine review.

Order per editable sentence (unit):
  1. edit_router_v32     routes the unit: its probabilities, together with the
                         engine's own particle-path signal, decide whether the
                         particle specialist (attention_editor_v23) also runs.
  2. gap_editor          active version from the registry (spacing / spelling /
                         particle correction).
  3. validators          deterministic licence check for every difference.
  4. semantic_pair_v24   cross-check: reject if it predicts a meaning change.
  5. editorial_rank_v50  score; picks between competing specialist candidates.
  6. engine checks       pair_evidence + context_audit per unit and document.

Only verified corrections are added, as span edits with ``source="neural"``.
Every model call is recorded; models that did not run are listed with a reason.
The engine package is imported read-only and never modified.
"""
from __future__ import annotations

import hashlib
import json
import os
import threading
import time
import uuid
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

    def run(self, name, fn, *args):
        t = time.perf_counter()
        try:
            return fn(*args)
        finally:
            self.calls[name] += 1
            self.ms[name] += (time.perf_counter() - t) * 1000

    def reject(self, reason):
        self.rejections[reason] = self.rejections.get(reason, 0) + 1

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
                not_invoked.append({"model_id": model_id, "reason": "no_eligible_input"})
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
            "models_not_invoked": not_invoked,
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

def _unit_candidates(s: str, models: dict, tracker: Tracker, genre: str) -> list[dict]:
    """Collect verified corrections for one unit.

    A specialist's whole-sentence output is split into word-level spans and each
    span is licensed on its own, so one bad change does not discard a good fix in
    the same sentence. The surviving spans form one candidate sentence.
    """
    from clre.neural_grammar import legal_paths
    from hwt_orchestrator.validators import verify_correction
    probs = tracker.run("edit_router_v32", models["edit_router_v32"].predict, s)
    specialists = ["gap_editor"]
    if probs.get("grammar", 0) >= 0.05 or len(legal_paths(s)) > 1:
        specialists.append("attention_editor_v23")
    found = {}
    for name in specialists:
        out = tracker.run(name, models[name].generate, s)
        cand = out.get("candidate")
        if not out.get("terminated", True) or not cand or cand == s:
            continue
        tracker.candidates[name] += 1
        spans = span_edits(s, cand)
        if not spans:
            tracker.reject("span_split"); continue
        good = []
        for a, b, repl in spans:
            verdict = verify_correction(s, s[:a] + repl + s[b:])
            if verdict["ok"]:
                good.append((a, b, repl))
            else:
                tracker.reject("verifier:" + (verdict["reason"] or "unknown"))
        if not good:
            continue
        pieces, pos = [], 0
        for a, b, repl in good:
            pieces += [s[pos:a], repl]; pos = b
        merged = "".join(pieces) + s[pos:]
        verdict = verify_correction(s, merged)
        if not verdict["ok"]:
            tracker.reject("verifier_combined:" + (verdict["reason"] or "unknown")); continue
        found.setdefault(merged, {"candidate": merged, "models": [], "types": verdict["types"], "router": probs})
        found[merged]["models"].append(name)
    return list(found.values())


def neural_corrections(report: dict, service_version: str, cfg: dict, loaded: dict) -> tuple[dict, Tracker]:
    """Add verified neural correction edits to an engine report (in place)."""
    from clre.document_editor import compose
    from clre.document_context import context_audit
    from clre.unified_editorial import pair_evidence
    from clre.reconstruction import PROTECTED
    models = loaded["models"]
    tracker = Tracker()
    if report["status"] == "rolled_back":
        tracker.skip("engine_rolled_back"); return report, tracker
    text, genre, required = report["original"], report["genre"], report["required"]
    rule_edits = [e for e in report["edits"] if e.get("source") == "rule"]
    proposals = []
    for unit in report["units"]:
        s = unit["text"]
        if unit.get("protected") or PROTECTED.search(s):
            tracker.skip("protected"); continue
        if len(s) > MAX_UNIT_CHARS or "\n" in s or "\r" in s:
            tracker.skip("unit_length"); continue
        cands = _unit_candidates(s, models, tracker, genre)
        scored = []
        for c in cands:
            c["rank_score"] = tracker.run("editorial_rank_v50", models["editorial_rank_v50"].score, s, c["candidate"], genre)
            scored.append(c)
        if not scored:
            continue
        best = max(scored, key=lambda c: (c["rank_score"], len(c["models"])))
        spans = span_edits(s, best["candidate"])
        if not spans:
            tracker.reject("span_split"); continue
        unit_rules = [e for e in rule_edits if e["unit"] == unit["id"]]
        for a, b, repl in spans:
            start, end = unit["start"] + a, unit["start"] + b
            if any(start < e["end"] and e["start"] < end for e in unit_rules):
                tracker.reject("overlaps_rule_edit"); continue
            local = s[:a] + repl + s[b:]
            # Meaning cross-check per span: judged together, two independent
            # orthographic fixes in one sentence can look like a meaning change.
            sem = tracker.run("semantic_pair_v24", models["semantic_pair_v24"].scores, s, local)
            if sem.get("changed", 0) >= SEMANTIC_CHANGE_REJECT:
                tracker.reject("semantic_change"); continue
            protected = [t for t in required if t in s]
            checks = pair_evidence(s, local, [{"start": a, "end": b, "original": s[a:b], "replacement": repl}], protected)
            checks["document_context"] = context_audit(s, local)["passed"]
            if not all(checks.values()):
                tracker.reject("engine_unit_checks"); continue
            from hwt_orchestrator.validators import verify_correction
            v = verify_correction(s, local)
            if not v["ok"]:
                tracker.reject("span_verifier"); continue
            edit_type = v["types"][0] if len(v["types"]) == 1 else "+".join(v["types"])
            proposals.append({
                "start": start, "end": end, "original": text[start:end], "replacement": repl,
                "rule": "neural_correction", "reason": "신경망 교정 제안: " + {"spacing": "띄어쓰기", "spelling": "맞춤법",
                                                                        "particle": "조사"}.get(edit_type, edit_type),
                "source": "neural", "default_selected": True, "structure": False, "priority": 1,
                "preview_start": None, "preview_end": None,
                "unit": unit["id"], "paragraph": unit["paragraph"], "checks": checks,
                "edit_type": edit_type, "model_id": cfg["gap_id"] if "gap_editor" in best["models"] else best["models"][0],
                "models": [cfg["gap_id"] if m == "gap_editor" else m for m in best["models"]],
                "rank_score": round(best["rank_score"], 4),
                "router": {k: round(v_, 4) for k, v_ in best["router"].items()},
                "semantic": {k: round(v_, 4) for k, v_ in sem.items()},
                "requires_human_review": True, "semantic_equivalence_verified": False,
            })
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
            tracker.reject("document_checks"); return []
        mid = len(batch) // 2
        left = admit(batch[:mid], base)
        return left + admit(batch[mid:], base + left)

    kept = admit(proposals, defaults)
    for p in kept:
        p["id"] = edit_id(report, p, cfg["release_id"], service_version)
        for m in p["models"]:
            key = "gap_editor" if m == cfg["gap_id"] else m
            if key in tracker.accepted:
                tracker.accepted[key] += 1
    selected_by_default = neural_default_selected()
    for p in kept:
        p["default_selected"] = selected_by_default
    if kept and not selected_by_default:
        # Offered for individual selection only: the preview, its checks and the
        # rule edits' preview offsets stay exactly as the engine produced them.
        # admit() above already verified every kept edit together with the rule
        # defaults, so any combination a user selects is re-checked at accept.
        report["edits"] = sorted(report["edits"] + kept, key=lambda e: e["start"])
        report["status"] = "review_required"
        for unit in report["units"]:
            if any(e["unit"] == unit["id"] for e in kept) and unit.get("status") == "unchanged":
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
            if any(e["unit"] == unit["id"] for e in kept) and unit.get("status") == "unchanged":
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
    chosen = [e for e in report["edits"] if e["id"] in set(selected_ids) and e.get("source") == "neural"]
    for e in chosen:
        unit = next(u for u in report["units"] if u["id"] == e["unit"])
        a, b = e["start"] - unit["start"], e["end"] - unit["start"]
        local = unit["text"][:a] + e["replacement"] + unit["text"][b:]
        if not verify_correction(unit["text"], local)["ok"]:
            return False
    return True
