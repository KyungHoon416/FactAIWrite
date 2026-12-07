"""Compare style_generator_v50 and v51 on the held-out test split and benchmarks.

    .venv/bin/python training/generator_v51/evaluate.py [--limit 500]

Metrics per model (greedy decoding, CPU, one sentence at a time):
- terminated: produced an end token within the length limit
- exact: output equals the reference
- copy_ok: for sentences already in house style, output equals the source
- edit_pass: for sentences needing an edit, output differs from the source AND
  passes the service's candidate_checks (what users could actually be shown)
- unsafe_pass: output differs from the reference but still passes the checks
  (a suggestion the checks would allow but the reference did not intend)
- p50/p95 latency in ms
The test split uses verbs/objects never seen in training. Writes
models/style_generator_v51/EVAL.json.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import statistics
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "hwt_engine_v50"))
sys.path.insert(0, str(ROOT))


def load_rows(limit):
    rows = [json.loads(l) for l in (ROOT / "training/generator_v51/data/pairs.jsonl").read_text(encoding="utf-8").splitlines()]
    test = [r for r in rows if r["split"] == "test"]
    return test[:limit] if limit else test


def long_rows(rows, minimum=60):
    return [r for r in rows if len(r["source"]) >= minimum]


def evaluate(name, generate, rows):
    import torch
    from web_starter.generation import candidate_checks
    torch.set_num_threads(1)
    counts = dict(n=len(rows), terminated=0, exact=0, copy_total=0, copy_ok=0, edit_total=0, edit_pass=0,
                  unsafe_pass=0, errors=0)
    latencies, failures = [], []
    for r in rows:
        src, ref = r["source"], r["reference"]
        started = time.perf_counter()
        try:
            out = generate(src)
        except Exception as exc:  # v50 raises on some inputs
            counts["errors"] += 1
            failures.append({"source": src, "error": type(exc).__name__})
            continue
        latencies.append((time.perf_counter() - started) * 1000)
        cand, ended = out.get("candidate", ""), out.get("terminated") is True
        counts["terminated"] += ended
        counts["exact"] += cand == ref
        if src == ref:
            counts["copy_total"] += 1
            counts["copy_ok"] += cand == src
        else:
            counts["edit_total"] += 1
            if ended and cand != src and candidate_checks(src, cand, [], False)[1] is None:
                counts["edit_pass"] += 1
        if ended and cand not in (src, ref) and candidate_checks(src, cand, [], False)[1] is None:
            counts["unsafe_pass"] += 1
        if cand != ref and len(failures) < 5:
            failures.append({"source": src, "reference": ref, "output": cand})
    def rate(a, b):
        return round(counts[a] / counts[b], 4) if counts[b] else None
    return {"model": name, **counts,
            "terminated_rate": rate("terminated", "n"), "exact_rate": rate("exact", "n"),
            "copy_rate": rate("copy_ok", "copy_total"), "edit_pass_rate": rate("edit_pass", "edit_total"),
            "p50_ms": round(statistics.median(latencies), 1) if latencies else None,
            "p95_ms": round(sorted(latencies)[int(len(latencies) * .95) - 1], 1) if latencies else None,
            "examples": failures[:5]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=500)
    args = parser.parse_args()
    from web_starter.generator_v51 import CharEditor
    from clre.pointer_editor import PointerEditor
    v50 = PointerEditor.load(ROOT / "hwt_engine_v50/models/style_generator_v50")
    v51 = CharEditor.load()
    rows = load_rows(args.limit)
    every = [json.loads(l) for l in (ROOT / "training/generator_v51/data/pairs.jsonl").read_text(encoding="utf-8").splitlines()]
    real = [r for r in every if r["split"] == "real_test"]
    report = {"test_split": "held-out verbs/objects; real_test = held-out project documents", "limit": args.limit,
              "results": {}}
    for subset, data in (("all", rows), ("long_60plus", long_rows(rows)), ("real_test", real)):
        report["results"][subset] = [evaluate("v50", v50.generate, data), evaluate("v51", v51.generate, data)]
    out = ROOT / "models/style_generator_v51/EVAL.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    for subset, pair in report["results"].items():
        for r in pair:
            print(subset, {k: r[k] for k in ("model", "n", "terminated_rate", "exact_rate", "copy_rate",
                                             "edit_pass_rate", "unsafe_pass", "errors", "p50_ms", "p95_ms")})


if __name__ == "__main__":
    main()
