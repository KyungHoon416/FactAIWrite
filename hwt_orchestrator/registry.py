"""Model registry: frozen engine checkpoints (baseline) + retrained versions.

``model_store/registry.json`` is the single source of truth for which model
version is active. Engine files are referenced by path and SHA-256 only.

    .venv/bin/python -m hwt_orchestrator.registry rebuild
    .venv/bin/python -m hwt_orchestrator.registry show
"""
from __future__ import annotations

import argparse
import hashlib
import json
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STORE = ROOT / "model_store"
REGISTRY = STORE / "registry.json"
INVENTORY = ROOT / "qa" / "NEURAL_INVENTORY_20261208.json"

# Retrained families: model_store/<family>/<version>/ -> baseline engine checkpoint.
FAMILIES = {"gap_editor": "gap_42_v29"}


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load() -> dict:
    return json.loads(REGISTRY.read_text(encoding="utf-8")) if REGISTRY.exists() else {}


def save(reg: dict) -> None:
    STORE.mkdir(exist_ok=True)
    REGISTRY.write_text(json.dumps(reg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def rebuild() -> dict:
    old = load()
    inv = json.loads(INVENTORY.read_text(encoding="utf-8"))
    models = {}
    for m in inv["models"]:
        models[m["model_id"]] = {
            "model_id": m["model_id"], "family": m["family"], "origin": "engine", "status": "baseline",
            "path": m["path"], "weights_sha256": m["weights_sha256"], "parameters": m.get("parameters"),
            "architecture": m.get("architecture"), "duplicate_of": m.get("duplicate_of", []),
        }
    for family, base in FAMILIES.items():
        for d in sorted((STORE / family).glob("r*")):
            train = json.loads((d / "train_report.json").read_text(encoding="utf-8"))
            ev_path = d / "eval_report.json"
            ev = json.loads(ev_path.read_text(encoding="utf-8")) if ev_path.exists() else None
            prev = old.get("models", {}).get(f"{family}:{d.name}", {})
            # Span-level gate (matches the service) when present; older reports used the
            # sentence-level gate.
            gate = (ev or {}).get("span_service_gate") or (ev or {}).get("service_gate") or {}
            status = prev.get("status") if prev.get("status") in ("active", "retired") else (
                "candidate_passed" if gate.get("passed") else "candidate_rejected" if ev else "trained")
            models[f"{family}:{d.name}"] = {
                "model_id": f"{family}:{d.name}", "family": family, "version": d.name, "origin": "retrained",
                "status": status, "previous": base, "path": str((d / "weights.pt").relative_to(ROOT)),
                "weights_sha256": sha(d / "weights.pt"), "parameters": train["parameters"],
                "architecture": train["class"], "dataset": train["dataset"],
                "training": {k: train[k] for k in ("optimizer", "lr", "batch_size", "max_epochs", "early_stopping",
                                                   "train_rows", "validation_rows", "best_valid_loss")},
                "trained_at": time.strftime("%Y-%m-%d", time.localtime((d / "weights.pt").stat().st_mtime)),
                "evaluation": None if not ev else {
                    "span_service_gate": ev.get("span_service_gate"),
                    "span_verified_injection_test": {k: ev["results"]["candidate"].get("span_verified_injection_test", {}).get(k)
                                                     for k in ("fix_rate", "keep_rate", "partial_fix_rate",
                                                               "unsupported_change_rate")},
                    "service_gate": ev["service_gate"], "raw_gate": ev["gate"],
                    "verified_engine_benchmark": {k: ev["results"]["candidate"]["verified_engine_benchmark"][k]
                                                  for k in ("fix_rate", "keep_rate", "harmful_change_rate")},
                    "verified_injection_test": {k: ev["results"]["candidate"]["verified_injection_test"][k]
                                                for k in ("fix_rate", "keep_rate", "harmful_change_rate")},
                },
            }
    reg = {
        "schema": 1,
        "updated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "active": old.get("active", {"gap_editor": "gap_42_v29"}),
        "releases": old.get("releases", []),
        "models": models,
    }
    save(reg)
    return reg


def main() -> None:
    ap = argparse.ArgumentParser(); ap.add_argument("cmd", choices=("rebuild", "show")); a = ap.parse_args()
    reg = rebuild() if a.cmd == "rebuild" else load()
    print("active:", reg["active"])
    for k, m in reg["models"].items():
        if m["origin"] == "retrained":
            print(k, m["status"], m["parameters"], m["evaluation"] and m["evaluation"]["service_gate"]["passed"])
    print("models:", len(reg["models"]))


if __name__ == "__main__":
    main()
