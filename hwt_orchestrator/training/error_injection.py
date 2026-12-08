"""Rule-based Korean error injection (no LLM text).

Clean sentences come only from the project's own correct sentences
(developer-synthetic, ``project_synthetic``). Each rule corrupts a correct
sentence; the training pair is ``(corrupted -> original)`` so the target is
always the original, human-written project sentence.

    .venv/bin/python -m hwt_orchestrator.training.error_injection --out-dir model_store/datasets/inject_r1
"""
from __future__ import annotations

import argparse
import hashlib
import json
import random
import re
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "hwt_engine_v50" / "data"

# Clean-side fields only (sources of *_train files contain deliberate errors).
# Profile "r1" also used the wordy *source* side of the editorial/semantic files
# ("~에 대한 검토를 진행했습니다"). Those are grammatical but are exactly what the
# engine's style rules rewrite, so treating them as "keep" targets taught the
# editor to undo engine style edits. Profile "r2" (default) uses only the
# preferred/equivalent side.
PROFILES = {
    "r1": {"editorial_corpus_v50.jsonl": ("source", "candidate"), "semantic_train_v24.jsonl": ("source", "candidate"),
           "semantic_validation_v24.jsonl": ("source", "candidate"), "semantic_test_v24.jsonl": ("source", "candidate")},
    "r2": {"editorial_corpus_v50.jsonl": ("candidate",), "semantic_train_v24.jsonl": ("candidate",),
           "semantic_validation_v24.jsonl": ("candidate",), "semantic_test_v24.jsonl": ("candidate",)},
}
CLEAN_FIELDS = {
    "neural_train_v20.jsonl": ("reference",),
    "neural_protection_train_v23.jsonl": ("reference",),
    "extended_train_v28.jsonl": ("reference",),
    "pointer_train_v30.jsonl": ("reference",),
}
HANGUL = re.compile(r"[가-힣]")
VALID = re.compile(r"^[가-힣A-Za-z0-9 .,·%()\-~/]+$")


def jong(ch: str) -> int:
    """Final consonant index of a Hangul syllable (0 = none)."""
    return (ord(ch) - 0xAC00) % 28 if "가" <= ch <= "힣" else -1


# --- injection rules -------------------------------------------------------
# Every rule returns a list of corrupted variants of a correct sentence.

BOUND_NOUNS = ("수", "것", "때", "만큼", "뿐", "줄", "데")


def drop_space_before_bound_noun(s: str) -> list[str]:
    out = []
    for m in re.finditer(r"(?<=[가-힣]) (%s)(?=[ 이을를은는도가에의과와이])" % "|".join(BOUND_NOUNS), s):
        out.append(s[:m.start()] + s[m.start() + 1:])
    return out


def drop_space_after_particle(s: str) -> list[str]:
    out = []
    for m in re.finditer(r"(?<=[가-힣](?:을|를|이|가|은|는|에|과|와|로|도)) (?=[가-힣])", s):
        out.append(s[:m.start()] + s[m.end():])
    return out


def detach_particle(s: str) -> list[str]:
    out = []
    for m in re.finditer(r"(?<=[가-힣])(을|를)(?= )", s):
        stem = s[m.start() - 1]
        if (m.group(1) == "을") == (jong(stem) > 0):  # consistent particle only
            out.append(s[:m.start()] + " " + s[m.start():])
    return out


DOE = (("돼요", "되요"), ("돼서", "되서"), ("돼야", "되야"), ("됐", "됬"), ("할게요", "할께요"),
       ("며칠", "몇일"), ("않았", "안았"), ("않습", "안습"), ("않고", "안고"))


def spelling(s: str) -> list[str]:
    out = []
    for right, wrong in DOE:
        for m in re.finditer(re.escape(right), s):
            out.append(s[:m.start()] + wrong + s[m.end():])
    return out


PAIRS = {"을": "를", "를": "을", "은": "는", "는": "은", "과": "와", "와": "과", "이": "가", "가": "이"}


def particle_swap(s: str) -> list[str]:
    out = []
    for m in re.finditer(r"(?<=[가-힣])(을|를|은|는|과|와|이|가)(?=[ ,.])", s):
        stem, p = s[m.start() - 1], m.group(1)
        needs_batchim = p in "을은과이"
        if (jong(stem) > 0) != needs_batchim:
            continue  # not a well-formed particle; skip (e.g. part of a word)
        out.append(s[:m.start()] + PAIRS[p] + s[m.end():])
    for m in re.finditer(r"(?<=[가-힣])(으로|로)(?=[ ,.])", s):
        stem, p = s[m.start() - 1], m.group(1)
        j = jong(stem)
        if p == "으로" and j > 0 and j != 8:
            out.append(s[:m.start()] + "로" + s[m.end():])
        elif p == "로" and j == 0:
            out.append(s[:m.start()] + "으로" + s[m.end():])
    return out


RULES = {
    "spacing_bound_noun": ("gap", drop_space_before_bound_noun),
    "spacing_after_particle": ("gap", drop_space_after_particle),
    "spacing_detached_particle": ("gap", detach_particle),
    "spelling": ("gap", spelling),
    "particle": ("grammar", particle_swap),
}

# --- r4 additions (real-document review 2026-12-08: typos seen in a cover letter) ---
# Ending typos of 습니다 (the clean corpus has 1,148 such sentences).
ENDING_TYPOS = ("습니디", "습나다", "슴니다", "습니니다")
# Past/future syllables whose final ㅆ is often typed as ㅅ (했 -> 햇, 겠 -> 겟).
# Ambiguous stems (낫, 짓, 잇, 웃, 씻, 벗, 빗, 솟) are never used.
PAST_SYLLABLES = "했았었겠됐왔봤졌셨웠렸였갔섰썼냈쳤켰혔"
PAST_NEXT = ("습", "다", "고", "지")


def _drop_ssang(ch: str) -> str:
    return chr(ord(ch) - 1)  # jong ㅆ (20) -> ㅅ (19)


def ending_typo(s: str) -> list[str]:
    out = []
    for m in re.finditer("습니다", s):
        for typo in ENDING_TYPOS:
            out.append(s[:m.start()] + typo + s[m.end():])
        if m.start() > 0 and jong(s[m.start() - 1]) == 20:  # 했습니다 -> 했읍니다 (old spelling)
            out.append(s[:m.start()] + "읍니다" + s[m.end():])
    return out


def past_typo(s: str) -> list[str]:
    out = []
    for i, ch in enumerate(s):
        if ch in PAST_SYLLABLES and s.startswith(PAST_NEXT, i + 1):
            out.append(s[:i] + _drop_ssang(ch) + s[i + 1:])
    return out


def negation_spacing(s: str) -> list[str]:
    return [s[:m.start()] + "지" + s[m.end():] for m in re.finditer(r"지 (?=않|못)", s)]


def duplicate_word(s: str) -> list[str]:
    out = []
    for m in re.finditer(r"(?<![가-힣])[가-힣]{2,}", s):
        token = m.group()
        head = token if len(token) <= 2 else token[:2]
        out.append(s[:m.start()] + head + " " + s[m.start():])
    return out


RULES_R4 = {
    **RULES,
    "ending_typo": ("gap", ending_typo),
    "past_typo": ("gap", past_typo),
    "spacing_negation": ("gap", negation_spacing),
    "duplicate_word": ("gap", duplicate_word),
}
# r5: r4 without duplicate_word. Learning to delete repeated words taught r4 to
# delete syllables across real sentences ("맡은바 업무를 수행" -> "맡는업를 행").
RULES_R5 = {k: v for k, v in RULES_R4.items() if k != "duplicate_word"}
RULE_SETS = {"base": RULES, "r4": RULES_R4, "r5": RULES_R5}


# --- corpus ------------------------------------------------------------------

def benchmark_sentences() -> set[str]:
    seen = set()
    for path in DATA.glob("*benchmark*.jsonl"):
        for line in path.read_text(encoding="utf-8").splitlines():
            r = json.loads(line)
            for k in ("source", "reference", "candidate", "text"):
                if isinstance(r.get(k), str):
                    seen.add(r[k].strip())
    return seen


def clean_sentences(profile: str = "r2") -> tuple[list[str], Counter]:
    banned = benchmark_sentences()
    stats, out, seen = Counter(), [], set()
    for name, fields in {**CLEAN_FIELDS, **PROFILES[profile]}.items():
        for line in (DATA / name).read_text(encoding="utf-8").splitlines():
            r = json.loads(line)
            for f in fields:
                # Only sentences the project marks as acceptable: meaning-changed or
                # dispreferred candidates are deliberately odd and are skipped.
                if f == "candidate" and r.get("label") not in (1, "equivalent"):
                    stats["excluded_label"] += 1; continue
                s = (r.get(f) or "").strip()
                if not s or s in seen:
                    continue
                if s in banned:
                    stats["excluded_benchmark_overlap"] += 1; continue
                if not (8 <= len(s) <= 160 and VALID.match(s) and HANGUL.search(s)):
                    stats["excluded_format"] += 1; continue
                seen.add(s); out.append(s); stats[f"from:{name}"] += 1
    return sorted(out), stats


def split_of(sentence: str) -> str:
    """Deterministic split by sentence hash so a base never crosses splits."""
    h = int(hashlib.sha256(sentence.encode()).hexdigest()[:8], 16) % 100
    return "test" if h < 10 else "validation" if h < 20 else "train"


def build(seed: int = 42, max_per_rule: int = 2, keep_ratio: float = 0.6, profile: str = "r2",
          keep_copies: int = 1, rule_set: str = "base") -> tuple[dict, dict]:
    rng = random.Random(seed)
    rules = RULE_SETS[rule_set]
    bases, stats = clean_sentences(profile)
    rows = {"train": [], "validation": [], "test": []}
    for base in bases:
        split = split_of(base)
        made = []
        for rule, (route, fn) in rules.items():
            variants = sorted(set(v for v in fn(base) if v != base))
            rng.shuffle(variants)
            for v in variants[:max_per_rule]:
                made.append({"source": v, "reference": base, "rule": rule, "route": route})
        # Double errors: two different rules on one sentence (realistic texts mix errors).
        if len(made) >= 2 and rng.random() < 0.3:
            a, b = rng.sample(made, 2)
            if a["rule"] != b["rule"]:
                for v in rules[b["rule"]][1](a["source"]):
                    if v != a["source"]:
                        made.append({"source": v, "reference": base, "rule": a["rule"] + "+" + b["rule"],
                                     "route": a["route"]}); break
        rows[split].extend(made)
        if not made or rng.random() < keep_ratio:
            # Extra copies only in train: they rebalance "leave correct text alone".
            for _ in range(keep_copies if split == "train" else 1):
                rows[split].append({"source": base, "reference": base, "rule": "keep", "route": "identity"})
    for split, items in rows.items():
        rng.shuffle(items)
        for i, r in enumerate(items):
            r["id"] = f"inj-{split}-{i:05d}"
            r["provenance"] = "rule_injection_over_project_synthetic"
    summary = {
        "profile": profile, "rule_set": rule_set, "seed": seed, "max_per_rule": max_per_rule, "keep_ratio": keep_ratio, "keep_copies": keep_copies,
        "base_sentences": len(bases), "base_stats": dict(stats),
        "split_rows": {k: len(v) for k, v in rows.items()},
        "split_rules": {k: dict(Counter(r["rule"] for r in v)) for k, v in rows.items()},
        "leakage_check": {
            "train_test_reference_overlap": len({r["reference"] for r in rows["train"]} & {r["reference"] for r in rows["test"]}),
            "train_validation_reference_overlap": len({r["reference"] for r in rows["train"]} & {r["reference"] for r in rows["validation"]}),
            "benchmark_overlap": len(set(bases) & benchmark_sentences()),
        },
        "llm_generated_text": False,
    }
    return rows, summary


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", type=Path, required=True)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--profile", choices=sorted(PROFILES), default="r2")
    ap.add_argument("--keep-ratio", type=float, default=0.6)
    ap.add_argument("--keep-copies", type=int, default=1)
    ap.add_argument("--max-per-rule", type=int, default=2)
    ap.add_argument("--rules", choices=sorted(RULE_SETS), default="base")
    args = ap.parse_args()
    rows, summary = build(args.seed, args.max_per_rule, args.keep_ratio, args.profile, args.keep_copies, args.rules)
    args.out_dir.mkdir(parents=True, exist_ok=True)
    for split, items in rows.items():
        with (args.out_dir / f"{split}.jsonl").open("w", encoding="utf-8") as f:
            for r in items:
                f.write(json.dumps(r, ensure_ascii=False) + "\n")
    (args.out_dir / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
