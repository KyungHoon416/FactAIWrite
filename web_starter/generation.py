"""Opt-in neural proposals. Frozen weights, explicit human selection, no storage.

The checks below are conservative surface/structure guards, not semantic proof.
No generated text is rewritten here or substituted with a canned alternative.
"""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from difflib import SequenceMatcher
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import re
import threading
import time

# HWT_GENERATOR selects the model: v50 (frozen handoff, default) or v51
# (character pointer-generator, training/generator_v51). Switch only after the
# v51 evaluation gate in docs/15_GENERATOR_RETRAINING.md passes.
GENERATOR = os.environ.get("HWT_GENERATOR", "v50").strip().lower()
if GENERATOR not in ("v50", "v51"):
    raise ValueError("HWT_GENERATOR must be 'v50' or 'v51'")
MODEL_VERSION = "style_generator_" + GENERATOR
MODEL_DIR = (Path(__file__).resolve().parents[1] / "hwt_engine_v50/models" / MODEL_VERSION if GENERATOR == "v50"
             else Path(__file__).resolve().parents[1] / "models" / MODEL_VERSION)
MAX_UNITS = 12
MAX_CHARS = 180
REQUEST_BUDGET_SECONDS = 6.0
CALL_TIMEOUT_SECONDS = 2.0


class GenerationUnavailable(RuntimeError):
    pass


class GenerationTimedOut(GenerationUnavailable):
    pass


def model_digest():
    digest = hashlib.sha256()
    for name in ("weights.pt", "metadata.json"):
        payload = (MODEL_DIR / name).read_bytes()
        digest.update(name.encode() + b"\0" + payload)
    return digest.hexdigest()


@lru_cache(maxsize=1)
def load_generator(digest):
    if model_digest() != digest:
        raise GenerationUnavailable("model changed")
    if GENERATOR == "v51":
        from web_starter.generator_v51 import CharEditor
        editor = CharEditor.load(MODEL_DIR)
    else:
        # Import the runtime directly; importing a train module is unnecessary.
        from clre.pointer_editor import PointerEditor
        editor = PointerEditor.load(MODEL_DIR)
    if model_digest() != digest:
        raise GenerationUnavailable("model changed")
    return editor


class GeneratorRunner:
    """One model worker, no queue; late jobs retain the slot until they finish."""
    def __init__(self):
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="hwt-generation")
        self.slot = threading.BoundedSemaphore(1)

    def run(self, text, digest, timeout):
        if not self.slot.acquire(blocking=False):
            raise GenerationUnavailable("busy")
        try:
            future = self.executor.submit(lambda: load_generator(digest).generate(text))
        except Exception:
            self.slot.release()
            raise GenerationUnavailable("model_unavailable") from None
        future.add_done_callback(lambda _: self.slot.release())
        try:
            return future.result(timeout=timeout)
        except FutureTimeout:
            raise GenerationTimedOut("timeout") from None
        except Exception:
            raise GenerationUnavailable("model_unavailable") from None


RUNNER = GeneratorRunner()

# Surface endings are normalized only for comparing content retention. They
# never generate or replace output. Unknown words must remain unchanged.
ENDINGS = tuple(sorted({
    "하였습니다", "하겠습니다", "했습니다", "합니다", "했습니다", "하였다", "했다", "한다",
    "하였으며", "했으며", "하였고", "했고", "하여", "해서", "하고", "하며", "하면", "해",
    "습니다", "입니다", "였어요", "했어요", "해요", "이에요", "예요",
    "에게서", "으로", "에게", "에서", "부터", "까지", "을", "를", "은", "는", "이", "가", "의", "과", "와", "로", "에", "도",
}, key=lambda value: (-len(value), value)))
FUNCTION_WORDS = set(ENDINGS) | {"할", "수"}
WORD = re.compile(r"[가-힣]+|[A-Za-z0-9]+")
TEMPORAL = re.compile(r"이후에|이전에|한\s*뒤|한\s*후|(?<=[가-힣])후(?=\s)|(?<!\S)(?:후|전|뒤)(?=\s)")
RELATIONS = re.compile(r"하기 위해|기 위해|때문에|지만|거나|더라도|면(?=\s)|고서|면서|이므로|으므로")
CONNECTIVE = re.compile(r"(?P<stem>[가-힣]+?)(?P<ending>했으며|하고서|하면서|하고|하며|했고|해서|하여|해)(?=\s)")
BAD_ENDING = re.compile(r"(?:습니다|합니다|입니다|해요)(?=[가-힣])|(?:을을|를를|은은|는는)")


# 하였/되었 and 했/됐 are the same word in two spellings. The frozen engine's
# tense detector misses 였, so compare grammar on a contracted view only.
CONTRACTIONS = ((re.compile(r"하였"), "했"), (re.compile(r"되었"), "됐"))


def contracted(text):
    for pattern, value in CONTRACTIONS:
        text = pattern.sub(value, text)
    return text


# Idioms that contain 없/아니 but are not negation. Only these are exempt from the
# engine's character-level risk patterns; real negation (않, 못, 아니다…) stays blocked.
NON_NEGATION_IDIOMS = re.compile(r"끊임없|어김없|틀림없|빈틈없|뿐만\s*아니라|뿐\s*아니라")


def risk_view(text):
    return NON_NEGATION_IDIOMS.sub(lambda m: "□" * len(m.group()), text)


def content_anchors(text):
    # Whitespace tokenization plus suffix removal preserves unknown nouns,
    # modifiers and action stems, including repeated mentions and their order.
    result = []
    for word in WORD.findall(text):
        if word in FUNCTION_WORDS:
            continue
        suffix = next((ending for ending in ENDINGS if word.endswith(ending) and len(word) - len(ending) >= 2), None)
        stem = word[:-len(suffix)] if suffix else word
        result.append(stem)
    return result


def temporal_trace(text):
    return [re.sub(r"\s+", "", match) for match in TEMPORAL.findall(text)]


def grammatical_trace(text):
    from clre.korean_nlp import _particle
    normalized = re.sub(r"할수(?=\s)", "할 수", text)
    words = WORD.findall(normalized)
    standalone = Counter(word for word in words if word in FUNCTION_WORDS)
    particles = [part for word in words if (part := _particle(word)) is not None]
    connectors = [(m["stem"], "hae" if m["ending"] in {"해서", "하여", "해"} else m["ending"])
                  for m in CONNECTIVE.finditer(text)]
    return standalone, particles, connectors


def candidate_checks(source, candidate, required, allow_structure):
    from clre.document_context import context_audit
    from clre.korean_nlp import _modality
    from clre.reconstruction import PROTECTED, RISK
    from clre.style_core import SCOPE, invariants
    from clre.unified_editorial import pair_evidence
    if not isinstance(candidate, str) or not candidate.strip() or candidate != candidate.strip():
        return None, "empty_or_whitespace", False
    try:
        candidate.encode("utf-8")
    except UnicodeEncodeError:
        return None, "invalid_unicode", False
    if len(candidate) > MAX_CHARS or not .65 <= len(candidate) / max(1, len(source)) <= 1.35:
        return None, "length", False
    if candidate == source:
        return None, "unchanged", False
    if any(mark in candidate for mark in ("\r", "\n", "\x00")):
        return None, "linebreaks", False
    if re.findall(r"[^가-힣A-Za-z0-9\s.,!?]", source) != re.findall(r"[^가-힣A-Za-z0-9\s.,!?]", candidate):
        return None, "opaque_symbols", False
    if re.findall(r"[.!?]+$", source) != re.findall(r"[.!?]+$", candidate):
        return None, "sentence_ending", False
    if PROTECTED.search(candidate) or RISK.search(risk_view(candidate)) or SCOPE.search(candidate):
        return None, "protected_or_risk", False
    if len(BAD_ENDING.findall(candidate)) > len(BAD_ENDING.findall(source)):
        return None, "repetition", False
    source_words, target_words = WORD.findall(source), WORD.findall(candidate)
    for size in (1, 2, 3):
        a = Counter(tuple(source_words[i:i + size]) for i in range(len(source_words) - size + 1))
        b = Counter(tuple(target_words[i:i + size]) for i in range(len(target_words) - size + 1))
        if any(count > max(1, a[phrase]) for phrase, count in b.items()):
            return None, "repetition", False
    source_content, target_content = content_anchors(source), content_anchors(candidate)
    if Counter(source_content) != Counter(target_content):
        return None, "content_change", False
    view_source, view_candidate = contracted(source), contracted(candidate)
    if grammatical_trace(view_source) != grammatical_trace(view_candidate):
        return None, "grammar_markers", False
    if temporal_trace(source) != temporal_trace(candidate) or RELATIONS.findall(source) != RELATIONS.findall(candidate):
        return None, "relation_change", False
    if _modality(view_source) != _modality(view_candidate):
        return None, "tense_or_polarity", False
    structure = source_content != target_content or re.findall(r"[.!?]", source) != re.findall(r"[.!?]", candidate)
    if structure and not allow_structure:
        return None, "structure_disabled", True
    compact_source, compact_target = re.sub(r"\s+", "", source), re.sub(r"\s+", "", candidate)
    if SequenceMatcher(None, compact_source, compact_target, autojunk=False).ratio() < .72:
        return None, "large_change", structure
    local = {"start": 0, "end": len(source), "original": source, "replacement": candidate}
    checks = pair_evidence(source, candidate, [local], required)
    checks.update(invariants(source, candidate))
    checks["document_context"] = context_audit(source, candidate)["passed"]
    checks["content_anchors"] = True
    checks["relation_markers"] = True
    checks["tense_and_polarity"] = True
    checks["bounded_change"] = True
    if not all(checks.values()):
        return None, "preservation_checks", structure
    return checks, None, structure


def summary(mode, digest=None):
    return {"status": "disabled" if mode == "off" else "complete", "mode": mode,
            "attempted": 0, "suggested": 0, "rejected": 0, "skipped": 0,
            "limit": MAX_UNITS, "max_unit_chars": MAX_CHARS,
            "budget_seconds": REQUEST_BUDGET_SECONDS, "call_timeout_seconds": CALL_TIMEOUT_SECONDS,
            "model_version": MODEL_VERSION, "model_sha256": digest,
            "failure": None, "rejection_counts": {}, "skip_counts": {},
            "semantic_equivalence_verified": False, "human_review_required": True}


def rebind_id(edit, report, digest, service_version):
    data = [service_version, report["version"], report["source_sha256"], report["genre"],
            report["allow_structure"], report["required"], "suggest", digest,
            edit["start"], edit["end"], edit["original"], edit["replacement"], edit["rule"], edit["source"]]
    return hashlib.sha256(json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()[:24]


def augment(report, mode, service_version):
    from clre.document_editor import compose
    from clre.document_context import context_audit
    from clre.reconstruction import PROTECTED, RISK
    from clre.style_core import SCOPE
    from clre.unified_editorial import pair_evidence
    report["generation_mode"] = mode
    report["service_version"] = service_version
    for edit in report["edits"]:
        edit.update(source="rule", default_selected=True)
    info = summary(mode)
    report["generation"] = info
    if mode == "off" or report["status"] == "rolled_back":
        return report
    try:
        digest = model_digest()
        info["model_sha256"] = digest
    except Exception:
        digest = "unavailable"
        info.update(status="unavailable", failure="model_unavailable")
    rule_edits = list(report["edits"])
    for edit in rule_edits:
        edit["id"] = rebind_id(edit, report, digest, service_version)
    if info["status"] == "unavailable":
        return report
    deadline = time.monotonic() + REQUEST_BUDGET_SECONDS
    rejected = Counter()
    skipped = Counter()
    proposals = []
    for unit in report["units"]:
        source = unit["text"]
        if unit["protected"] or PROTECTED.search(source):
            skipped["protected"] += 1
            continue
        if RISK.search(risk_view(source)) or SCOPE.search(source):
            skipped["risk_or_scope"] += 1
            continue
        if any(term in source for term in report["required"]):
            skipped["required"] += 1
            continue
        if len(source) > MAX_CHARS or "\n" in source or "\r" in source:
            skipped["unit_length"] += 1
            continue
        if info["attempted"] >= MAX_UNITS:
            skipped["call_limit"] += 1
            info["status"] = "partial"
            continue
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            skipped["time_budget"] += 1
            info.update(status="budget_exceeded", failure="timeout")
            continue
        info["attempted"] += 1
        try:
            raw = RUNNER.run(source, digest, min(CALL_TIMEOUT_SECONDS, remaining))
        except GenerationTimedOut:
            info.update(status="budget_exceeded", failure="timeout")
            skipped["time_budget"] += 1
            break
        except GenerationUnavailable as exc:
            info.update(status="unavailable", failure="busy" if str(exc) == "busy" else "model_unavailable")
            break
        except Exception:
            info.update(status="unavailable", failure="model_unavailable")
            break
        if not isinstance(raw, dict) or raw.get("terminated") is not True:
            rejected["unterminated"] += 1
            continue
        candidate = raw.get("candidate")
        checks, failure, structure = candidate_checks(source, candidate, [], report["allow_structure"])
        if failure:
            rejected[failure] += 1
            continue
        local_rules = [{**edit, "start": edit["start"] - unit["start"], "end": edit["end"] - unit["start"]}
                       for edit in rule_edits if edit["unit"] == unit["id"]]
        if candidate == compose(source, local_rules)[0]:
            rejected["duplicate_rule"] += 1
            continue
        proposal = dict(start=unit["start"], end=unit["end"], original=source, replacement=candidate,
                        rule="neural_generation", reason="생성 모델의 검토 제안입니다. 의미와 사실을 직접 확인해 주세요.",
                        source="generator", default_selected=False, requires_human_review=True,
                        semantic_equivalence_verified=False, structure=structure, priority=0,
                        unit=unit["id"], paragraph=unit["paragraph"], checks=checks,
                        preview_start=None, preview_end=None)
        output, _ = compose(report["original"], [proposal])
        global_checks = pair_evidence(report["original"], output, [proposal], report["required"])
        global_checks["document_context"] = context_audit(report["original"], output)["passed"]
        if not all(global_checks.values()):
            rejected["document_checks"] += 1
            continue
        proposal["id"] = rebind_id(proposal, report, digest, service_version)
        proposals.append(proposal)
    info.update(suggested=len(proposals), rejected=sum(rejected.values()), skipped=sum(skipped.values()),
                rejection_counts=dict(rejected), skip_counts=dict(skipped))
    report["edits"].extend(proposals)
    if proposals:
        report["status"] = "review_required"
    return report


def accept_selected(report, selected_ids):
    from clre.document_editor import compose
    from clre.document_context import context_audit
    from clre.unified_editorial import pair_evidence
    available = {edit["id"]: edit for edit in report["edits"]}
    if any(edit_id not in available for edit_id in selected_ids):
        if report["generation"]["failure"]:
            raise GenerationUnavailable("cannot revalidate generation")
        raise ValueError("unknown or stale edit ID")
    chosen = [available[edit_id] for edit_id in selected_ids]
    text = report["original"]
    output, mapped = compose(text, chosen)  # Reject overlapping selections, even rule vs generation.
    checks = pair_evidence(text, output, chosen, report["required"])
    checks["document_context"] = context_audit(text, output)["passed"]
    for unit in report["units"]:
        local = [{**edit, "start": edit["start"] - unit["start"], "end": edit["end"] - unit["start"]}
                 for edit in chosen if edit["unit"] == unit["id"]]
        if local:
            result = compose(unit["text"], local)[0]
            protected = [term for term in report["required"] if term in unit["text"]]
            checks["unit_" + str(unit["id"])] = all(pair_evidence(unit["text"], result, local, protected).values())
            for edit in local:
                if edit["source"] == "generator":
                    verified, reason, _ = candidate_checks(edit["original"], edit["replacement"], protected, report["allow_structure"])
                    checks["generation_" + str(unit["id"])] = verified is not None and reason is None
    ok = all(checks.values())
    return {"status": "user_selected" if ok else "rolled_back", "output": output if ok else text,
            "edits": mapped if ok else [], "checks": checks, "applied": ok and bool(mapped),
            "semantic_equivalence_verified": False, "generation_mode": "suggest", "generation": report["generation"]}
