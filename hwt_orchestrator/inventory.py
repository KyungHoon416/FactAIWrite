"""Discover every HWT checkpoint, load it through its own engine class, count
the parameters of the real model instance and run one real inference.

Read-only with respect to ``hwt_engine_v50``. Usage:
    .venv/bin/python -m hwt_orchestrator.inventory --out qa/NEURAL_INVENTORY_<date>.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENGINE = ROOT / "hwt_engine_v50"
MODELS = ENGINE / "models"
if str(ENGINE) not in sys.path:
    sys.path.insert(0, str(ENGINE))

# Synthetic probes only (no user documents).
PROBES = {
    "particle": "보고서을 작성했습니다.",
    "spacing": "프로젝트를진행했습니다.",
    "plain": "팀원들과 협력하여 문제를 해결했습니다.",
}


def _family(name: str) -> tuple[str, str]:
    """Return (family, loader key) for a checkpoint folder name."""
    if name == "neural_editor_v20":
        return "neural_editor", "neural_editor"
    if name.endswith("_v22"):
        return "morph_editor", "morph"
    if name.endswith(("_v23", "_v26", "_v27")):
        return "attention_or_constrained_editor", "attention"
    if name.endswith("_v24"):
        return "semantic_pair", "semantic"
    if name.endswith("_v28"):
        return "extended_editor", "extended"
    if name.endswith("_v29"):
        return "gap_editor", "gap"
    if name.startswith("pointer_") or name == "style_generator_v50":
        return "pointer_generator", "pointer"
    if name.endswith("_v31"):
        return "coverage_editor", "coverage"
    if name == "edit_router_v32":
        return "edit_router", "router"
    if name == "editorial_rank_v50":
        return "editorial_rank", "rank"
    return "unknown", "unknown"


def load(key: str, folder: Path):
    """Load through the engine's own class. Returns (wrapper, nn.Module)."""
    if key == "neural_editor":
        from clre.neural_editor import NeuralEditor
        w = NeuralEditor.load(folder); return w, w.model
    if key == "morph":
        from clre.morph_editor import MorphEditor
        w = MorphEditor.load(folder); return w, w.model
    if key == "attention":
        from clre.attention_editor import AttentionEditor
        w = AttentionEditor.load(folder); return w, w.model
    if key == "semantic":
        from clre.semantic_learning import SemanticModel
        w = SemanticModel.load(folder / "weights.pt"); return w, w.network
    if key == "extended":
        from clre.extended_editor import ExtendedEditor
        w = ExtendedEditor.load(folder); return w, w.model
    if key == "gap":
        from clre.gap_editor import GapEditor
        w = GapEditor.load(folder); return w, w.model
    if key == "pointer":
        from clre.pointer_editor import PointerEditor
        w = PointerEditor.load(folder); return w, w.model
    if key == "coverage":
        from clre.coverage_editor import CoverageEditor
        w = CoverageEditor.load(folder); return w, w.model
    if key == "router":
        from clre.edit_router import EditRouter
        w = EditRouter.load(folder); return w, w.model
    if key == "rank":
        from clre.editorial_rank import load_ranker
        w = load_ranker(); return w, w
    raise ValueError(f"no loader for {folder.name}")


def infer(key: str, wrapper, text: str):
    """One real forward pass; returns a JSON-safe summary."""
    if key == "semantic":
        return {"scores": wrapper.scores(text, text)}
    if key == "router":
        return {"probabilities": wrapper.predict(text)}
    if key == "rank":
        return {"score_identity": wrapper.score(text, text, "resume")}
    out = wrapper.generate(text)
    return {"candidate": out.get("candidate"), "terminated": out.get("terminated", True),
            "changed": out.get("candidate") != text}


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run() -> dict:
    import torch
    torch.set_num_threads(2)
    rows, by_hash = [], defaultdict(list)
    for folder in sorted(p for p in MODELS.iterdir() if p.is_dir()):
        weights = folder / "weights.pt"
        if not weights.exists():
            continue
        family, key = _family(folder.name)
        digest = sha256(weights)
        by_hash[digest].append(folder.name)
        row = {"model_id": folder.name, "family": family, "path": str(weights.relative_to(ROOT)),
               "weights_sha256": digest, "weights_bytes": weights.stat().st_size}
        meta = folder / "metadata.json"
        if meta.exists():
            m = json.loads(meta.read_text(encoding="utf-8"))
            row["metadata"] = {k: (v if not isinstance(v, (list, dict)) else f"{type(v).__name__}[{len(v)}]")
                               for k, v in m.items()}
        try:
            t = time.perf_counter()
            wrapper, net = load(key, folder)
            row["load_ms"] = round((time.perf_counter() - t) * 1000, 1)
            row["architecture"] = type(net).__name__
            row["parameters"] = sum(p.numel() for p in net.parameters())
            row["trainable_parameters"] = sum(p.numel() for p in net.parameters() if p.requires_grad)
            row["loadable"] = True
        except Exception as exc:  # noqa: BLE001 - recorded, not hidden
            row.update(loadable=False, load_error=f"{type(exc).__name__}: {exc}"[:300])
            rows.append(row)
            continue
        probes = {}
        for name, text in PROBES.items():
            try:
                t = time.perf_counter()
                result = infer(key, wrapper, text)
                result["ms"] = round((time.perf_counter() - t) * 1000, 2)
                probes[name] = result
            except Exception as exc:  # noqa: BLE001
                probes[name] = {"error": f"{type(exc).__name__}: {exc}"[:200]}
        row["probes"] = probes
        row["inference_ok"] = all("error" not in v for v in probes.values())
        rows.append(row)

    for row in rows:
        twins = [n for n in by_hash[row["weights_sha256"]] if n != row["model_id"]]
        row["duplicate_of"] = twins
    unique, seen = [], set()
    for row in rows:
        if row.get("loadable") and row["weights_sha256"] not in seen:
            seen.add(row["weights_sha256"]); unique.append(row)
    legacy = ENGINE / "models" / "editorial_ranker.json"
    legacy_info = None
    if legacy.exists():
        d = json.loads(legacy.read_text(encoding="utf-8"))
        legacy_info = {"model_id": "editorial_ranker_json", "format": "json",
                       "parameters": sum(len(r) for r in d["w"]) + len(d["b"]) + len(d["v"])}
    return {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "engine_root": str(ENGINE.relative_to(ROOT)),
        "probes": PROBES,
        "checkpoint_files": len(rows),
        "loadable_checkpoints": sum(bool(r.get("loadable")) for r in rows),
        "inference_ok_checkpoints": sum(bool(r.get("inference_ok")) for r in rows),
        "unique_weight_sets": len(unique),
        "total_parameters_all_checkpoints": sum(r.get("parameters", 0) for r in rows),
        "total_parameters_unique_weight_sets": sum(r["parameters"] for r in unique),
        "legacy_json_ranker": legacy_info,
        "models": rows,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()
    report = run()
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        args.out.write_text(text + "\n", encoding="utf-8")
    for r in report["models"]:
        print(f"{r['model_id']:30} {r['family']:32} {r.get('parameters', '-'):>8} "
              f"load={r.get('loadable')} infer={r.get('inference_ok')} dup={','.join(r['duplicate_of']) or '-'}")
    print({k: v for k, v in report.items() if k not in ("models", "probes")})


if __name__ == "__main__":
    main()
