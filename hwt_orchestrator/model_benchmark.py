"""Baseline quality of every generating checkpoint on the engine's own
source/reference benchmarks (read-only). Results go to qa/.

    .venv/bin/python -m hwt_orchestrator.model_benchmark --out qa/MODEL_BASELINE_<date>.json
"""
from __future__ import annotations

import argparse
import json
import time
from collections import Counter
from pathlib import Path

from hwt_orchestrator.inventory import MODELS, ENGINE, _family, load

GENERATING = {"neural_editor", "morph", "attention", "extended", "gap", "pointer", "coverage"}


def benchmark_rows() -> list[dict]:
    rows, seen = [], set()
    files = sorted(ENGINE.glob("data/neural_benchmark_v*.jsonl")) + [ENGINE / "data/editorial_benchmark_v50.jsonl"]
    for path in files:
        for line in path.read_text(encoding="utf-8").splitlines():
            r = json.loads(line)
            if "source" in r and "reference" in r and r["source"] not in seen and len(r["source"]) <= 180:
                seen.add(r["source"])
                rows.append({"source": r["source"], "reference": r["reference"],
                             "group": r.get("group", "editorial_v50"), "file": path.name})
    return rows


def supported(source: str, output: str, reference: str) -> bool:
    """True if every word-level change in output also appears in the reference
    (a partial fix of a multi-error sentence is supported; a new change is not)."""
    from hwt_orchestrator.orchestrator import span_edits
    out_spans = span_edits(source, output)
    ref_spans = span_edits(source, reference) if reference != source else []
    return out_spans is not None and ref_spans is not None and set(out_spans) <= set(ref_spans)


def score(editor, rows: list[dict]) -> dict:
    stats, groups, times = Counter(), {}, []
    for r in rows:
        t = time.perf_counter()
        try:
            g = editor.generate(r["source"])
            cand, ended = g.get("candidate"), g.get("terminated", True)
        except Exception:  # noqa: BLE001 - counted as error
            stats["error"] += 1
            continue
        times.append((time.perf_counter() - t) * 1000)
        needs_edit = r["source"] != r["reference"]
        stats["n"] += 1
        stats["terminated"] += bool(ended)
        stats["exact"] += cand == r["reference"]
        stats["copy"] += cand == r["source"]
        if needs_edit:
            stats["needs_edit"] += 1
            stats["fixed"] += cand == r["reference"]
        else:
            stats["keep_cases"] += 1
            stats["kept"] += cand == r["source"]
        stats["harmful_change"] += cand not in (r["source"], r["reference"])
        if cand not in (r["source"], r["reference"]):
            if supported(r["source"], cand, r["reference"]):
                stats["partial_fix"] += 1
            else:
                stats["unsupported_change"] += 1
        gs = groups.setdefault(r.get("group") or r.get("rule", "all"), Counter())
        gs["n"] += 1; gs["exact"] += cand == r["reference"]
    n = max(stats["n"], 1)
    times.sort()
    return {
        "n": stats["n"], "errors": stats["error"],
        "exact_rate": round(stats["exact"] / n, 4),
        "fix_rate": round(stats["fixed"] / max(stats["needs_edit"], 1), 4),
        "keep_rate": round(stats["kept"] / max(stats["keep_cases"], 1), 4),
        "copy_rate": round(stats["copy"] / n, 4),
        # Strict: anything other than source or reference (partial fixes included).
        "harmful_change_rate": round(stats["harmful_change"] / n, 4),
        # Split of the strict number: only-correct-but-incomplete vs. real new changes.
        "partial_fix_rate": round(stats["partial_fix"] / n, 4),
        "unsupported_change_rate": round(stats["unsupported_change"] / n, 4),
        "terminated_rate": round(stats["terminated"] / n, 4),
        "p50_ms": round(times[len(times) // 2], 2) if times else None,
        "by_group": {k: f"{v['exact']}/{v['n']}" for k, v in sorted(groups.items())},
    }


def main() -> None:
    import torch
    torch.set_num_threads(2)
    ap = argparse.ArgumentParser(); ap.add_argument("--out", type=Path); args = ap.parse_args()
    rows = benchmark_rows()
    report = {"benchmark_rows": len(rows),
              "needs_edit_rows": sum(r["source"] != r["reference"] for r in rows),
              "provenance_note": "engine benchmarks are developer-targeted synthetic sentences; not real user text",
              "models": {}}
    for folder in sorted(p for p in MODELS.iterdir() if (p / "weights.pt").exists()):
        _, key = _family(folder.name)
        if key not in GENERATING:
            continue
        editor, _ = load(key, folder)
        report["models"][folder.name] = res = score(editor, rows)
        print(f"{folder.name:30} exact={res['exact_rate']:.3f} fix={res['fix_rate']:.3f} keep={res['keep_rate']:.3f} "
              f"harm={res['harmful_change_rate']:.3f} term={res['terminated_rate']:.3f} p50={res['p50_ms']}ms", flush=True)
    if args.out:
        args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print({k: v for k, v in report.items() if k != "models"})


if __name__ == "__main__":
    main()
