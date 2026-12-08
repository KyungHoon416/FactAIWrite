"""Compare a retrained editor with its frozen baseline on held-out data.

    .venv/bin/python -m hwt_orchestrator.training.evaluate --family gap \
        --candidate model_store/gap_editor/r1 --data model_store/datasets/inject_r1 --out qa/...json
"""
from __future__ import annotations

import argparse
import json
from collections import Counter
from pathlib import Path

from hwt_orchestrator.inventory import ROOT, MODELS, load
from hwt_orchestrator.model_benchmark import benchmark_rows, score

class Verified:
    """Editor wrapper: keep a candidate only if the rule verifier licenses it."""
    def __init__(self, editor):
        self.editor = editor

    def generate(self, text):
        from hwt_orchestrator.validators import verify_correction
        out = self.editor.generate(text)
        cand = out.get("candidate")
        ok = out.get("terminated", True) and verify_correction(text, cand)["ok"]
        return {"candidate": cand if ok else text, "terminated": True}


class SpanVerified:
    """Same filtering as the service (orchestrator._unit_candidates): split the
    candidate into word spans, keep only individually licensed spans, then
    re-verify the merged result."""
    def __init__(self, editor):
        self.editor = editor

    def generate(self, text):
        from hwt_orchestrator.orchestrator import span_edits
        from hwt_orchestrator.validators import verify_correction
        out = self.editor.generate(text)
        cand = out.get("candidate")
        if not out.get("terminated", True) or not cand or cand == text:
            return {"candidate": text, "terminated": True}
        good = [(a, b, r) for a, b, r in (span_edits(text, cand) or [])
                if verify_correction(text, text[:a] + r + text[b:])["ok"]]
        if not good:
            return {"candidate": text, "terminated": True}
        pieces, pos = [], 0
        for a, b, r in good:
            pieces += [text[pos:a], r]; pos = b
        merged = "".join(pieces) + text[pos:]
        return {"candidate": merged if verify_correction(text, merged)["ok"] else text, "terminated": True}


# Engine benchmark rows whose label conflicts with standard Korean. They are kept
# in every reported number and only excluded from the service gate, by id.
KNOWN_LABEL_CONFLICTS = {
    "자료을 확인한 이후에 결과를 공유했습니다.":
        "grammar-015 (neural_benchmark_v22, group preserve) keeps the particle error 자료을; "
        "changing it to 자료를 is grammatically correct",
}

RAW_OVEREDIT_MARGIN = 0.15  # absolute rate above the frozen baseline gap_42_v29

BASELINES = {"gap": ("gap", MODELS / "gap_42_v29"), "extended": ("extended", MODELS / "extended_42_v28")}


def by_rule(editor, rows: list[dict]) -> dict:
    out = {}
    for rule in sorted({r["rule"].split("+")[0] if "+" not in r["rule"] else "multi" for r in rows}):
        sub = [r for r in rows if (r["rule"] if "+" not in r["rule"] else "multi") == rule]
        res = score(editor, sub)
        out[rule] = {"n": res["n"], "exact_rate": res["exact_rate"], "harmful_change_rate": res["harmful_change_rate"]}
    return out


def main() -> None:
    import torch
    torch.set_num_threads(2)
    ap = argparse.ArgumentParser()
    ap.add_argument("--family", choices=sorted(BASELINES), required=True)
    ap.add_argument("--candidate", type=Path, required=True)
    ap.add_argument("--data", type=Path, required=True)
    ap.add_argument("--out", type=Path)
    a = ap.parse_args()
    key, base_dir = BASELINES[a.family]
    test = [json.loads(l) for l in (a.data / "test.jsonl").read_text(encoding="utf-8").splitlines()]
    bench = benchmark_rows()
    report = {"family": a.family, "baseline": base_dir.name, "candidate": str(a.candidate),
              "test_rows": len(test), "test_rules": dict(Counter(r["rule"] for r in test)),
              "engine_benchmark_rows": len(bench), "results": {}}
    for name, folder in (("baseline", base_dir), ("candidate", a.candidate)):
        editor, net = load(key, folder)
        report["results"][name] = {
            "parameters": sum(p.numel() for p in net.parameters()),
            "injection_test": score(editor, test),
            "injection_test_by_rule": by_rule(editor, test),
            "engine_benchmark": score(editor, bench),
            "verified_injection_test": score(Verified(editor), test),
            "verified_engine_benchmark": score(Verified(editor), bench),
            "span_verified_injection_test": score(SpanVerified(editor), test),
            "span_verified_engine_benchmark": score(SpanVerified(editor), bench),
            "span_verified_engine_benchmark_gate": score(
                SpanVerified(editor), [r for r in bench if r["source"] not in KNOWN_LABEL_CONFLICTS]),
        }
    b, c = report["results"]["baseline"], report["results"]["candidate"]
    def gain(part, metric):
        return round(c[part][metric] - b[part][metric], 4)
    report["delta"] = {p: {m: gain(p, m) for m in ("fix_rate", "keep_rate", "harmful_change_rate", "exact_rate",
                                                    "partial_fix_rate", "unsupported_change_rate")}
                       for p in ("injection_test", "engine_benchmark", "verified_injection_test", "verified_engine_benchmark",
                                 "span_verified_injection_test", "span_verified_engine_benchmark",
                                 "span_verified_engine_benchmark_gate")}
    # Promotion gate: must improve held-out fixing without more harm on either set.
    d = report["delta"]
    report["gate"] = {
        "injection_fix_improved": d["injection_test"]["fix_rate"] > 0,
        "injection_harm_not_worse": d["injection_test"]["harmful_change_rate"] <= 0,
        "benchmark_fix_not_worse": d["engine_benchmark"]["fix_rate"] >= -0.01,
        "benchmark_harm_not_worse": d["engine_benchmark"]["harmful_change_rate"] <= 0.01,
    }
    report["gate"]["passed"] = all(report["gate"].values())
    # Service gate: the orchestrator only ever applies verified candidates, so the
    # deployable comparison is model+verifier vs baseline+verifier.
    report["service_gate"] = {
        "verified_injection_fix_improved": d["verified_injection_test"]["fix_rate"] > 0,
        "verified_benchmark_fix_not_worse": d["verified_engine_benchmark"]["fix_rate"] >= -0.01,
        "verified_benchmark_harm_not_worse": d["verified_engine_benchmark"]["harmful_change_rate"] <= 0,
        "verified_benchmark_keep_not_worse": d["verified_engine_benchmark"]["keep_rate"] >= -0.01,
    }
    report["service_gate"]["passed"] = all(report["service_gate"].values())
    # Service gate v2 (2026-12-08): the service verifies span by span, so the
    # deployable comparison applies the same filtering to candidate and baseline.
    report["span_service_gate"] = {
        "fix_improved": d["span_verified_injection_test"]["fix_rate"] > 0,
        "benchmark_fix_not_worse": d["span_verified_engine_benchmark_gate"]["fix_rate"] >= -0.01,
        "benchmark_unsupported_not_worse": d["span_verified_engine_benchmark_gate"]["unsupported_change_rate"] <= 0,
        "benchmark_keep_not_worse": d["span_verified_engine_benchmark_gate"]["keep_rate"] >= -0.01,
        "injection_unsupported_not_worse": d["span_verified_injection_test"]["unsupported_change_rate"] <= 0,
        # Raw over-editing on unfamiliar sentences (no verifier). r4 rewrote 68% of
        # engine-benchmark sentences and mangled real documents; the verifier hid it.
        "raw_overediting_bounded": c["engine_benchmark"]["unsupported_change_rate"]
                                   <= b["engine_benchmark"]["unsupported_change_rate"] + RAW_OVEREDIT_MARGIN,
    }
    report["span_service_gate"]["passed"] = all(report["span_service_gate"].values())
    report["span_service_gate_excluded"] = KNOWN_LABEL_CONFLICTS
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if a.out:
        a.out.write_text(text + "\n", encoding="utf-8")
    for name in ("baseline", "candidate"):
        r = report["results"][name]
        print(name, r["parameters"], "inject:", {k: r["injection_test"][k] for k in ("fix_rate", "keep_rate", "harmful_change_rate")},
              "bench:", {k: r["engine_benchmark"][k] for k in ("fix_rate", "keep_rate", "harmful_change_rate")})
        print("   verified inject:", {k: r["verified_injection_test"][k] for k in ("fix_rate", "keep_rate", "harmful_change_rate")},
              "verified bench:", {k: r["verified_engine_benchmark"][k] for k in ("fix_rate", "keep_rate", "harmful_change_rate")})
        keys = ("fix_rate", "keep_rate", "partial_fix_rate", "unsupported_change_rate")
        print("   span-verified inject:", {k: r["span_verified_injection_test"][k] for k in keys},
              "span-verified bench:", {k: r["span_verified_engine_benchmark"][k] for k in keys})
        print("   by_rule:", r["injection_test_by_rule"])
    print("gate", report["gate"]); print("service_gate", report["service_gate"])
    print("span_service_gate", report["span_service_gate"])


if __name__ == "__main__":
    main()
