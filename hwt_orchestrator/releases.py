"""Which model version is active, with deploy/rollback history.

* Local: ``model_store/active_release.json`` (git-ignored runtime state).
* Hosted (Cloud Run is read-only): Firestore document
  ``serviceConfig/modelRelease`` written through the Admin SDK only
  (client rules deny everything outside the listed collections).

A deploy target must be the frozen baseline or a registry entry whose
evaluation gate passed, and its weights must be present with the registered
SHA-256 in this process. ``HWT_GAP_VERSION`` overrides everything (local tests).
"""
from __future__ import annotations

import hashlib
import json
import os
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STORE = ROOT / "model_store"
LOCAL_FILE = STORE / "active_release.json"
FAMILY = "gap_editor"
BASELINE = "gap_42_v29"
HISTORY_LIMIT = 50
CACHE_SECONDS = 30.0


def registry() -> dict:
    path = STORE / "registry.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"active": {}, "models": {}}


def weights_dir(version: str) -> Path:
    if version.startswith(FAMILY + ":"):
        entry = registry()["models"].get(version) or {}
        return ROOT / Path(entry.get("path", "missing/weights.pt")).parent
    return ROOT / "hwt_engine_v50" / "models" / version


def deployable(version: str) -> tuple[bool, str]:
    """(ok, reason). Only gate-passed candidates or the baseline, present and intact."""
    reg = registry()
    if version != BASELINE:
        entry = reg["models"].get(version)
        if not entry or entry.get("family") != FAMILY:
            return False, "unknown_version"
        if entry.get("status") not in ("candidate_passed", "active"):
            return False, "evaluation_gate_not_passed"
        expected = entry.get("weights_sha256")
    else:
        expected = (reg["models"].get(BASELINE) or {}).get("weights_sha256")
    weights = weights_dir(version) / "weights.pt"
    if not weights.is_file():
        return False, "weights_not_in_this_image"
    if expected and hashlib.sha256(weights.read_bytes()).hexdigest() != expected:
        return False, "weights_hash_mismatch"
    return True, "ok"


def targets() -> list[dict]:
    reg, out = registry(), []
    for version in [BASELINE] + sorted(k for k, m in reg["models"].items() if m.get("family") == FAMILY):
        ok, reason = deployable(version)
        m = reg["models"].get(version) or {}
        out.append({"version": version, "deployable": ok, "reason": reason, "status": m.get("status"),
                    "parameters": m.get("parameters"),
                    "evaluation": m.get("evaluation")})
    return out


class LocalStore:
    kind = "local_file"

    def __init__(self, path: Path = LOCAL_FILE):
        self.path = Path(path)

    def read(self) -> dict:
        return json.loads(self.path.read_text(encoding="utf-8")) if self.path.exists() else {}

    def write(self, state: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        tmp.replace(self.path)


class FirestoreStore:
    """Admin-SDK document; ``db_provider`` is called lazily (no credentials at import)."""
    kind = "firestore"

    def __init__(self, db_provider):
        self._provider = db_provider

    def _ref(self):
        return self._provider().collection("serviceConfig").document("modelRelease")

    def read(self) -> dict:
        snap = self._ref().get()
        return (snap.to_dict() or {}) if snap.exists else {}

    def write(self, state: dict) -> None:
        self._ref().set(state)


_lock = threading.Lock()
_store = LocalStore()
_cache = {"at": 0.0, "version": None}


def use_store(store) -> None:
    global _store
    with _lock:
        _store = store
        _cache.update(at=0.0, version=None)


def store_kind() -> str:
    return _store.kind


def active_version() -> str:
    """Active gap_editor version (env override > store > registry default > baseline)."""
    override = os.environ.get("HWT_GAP_VERSION")
    if override:
        return override
    now = time.monotonic()
    with _lock:
        if _cache["version"] and now - _cache["at"] < CACHE_SECONDS:
            return _cache["version"]
    try:
        state = _store.read()
    except Exception:  # noqa: BLE001 - store outage keeps the last known version
        state = {}
    version = state.get("active", {}).get(FAMILY) or registry().get("active", {}).get(FAMILY) or BASELINE
    if not deployable(version)[0]:
        version = BASELINE
    with _lock:
        _cache.update(at=now, version=version)
    return version


def deploy(version: str, actor: str, reason: str) -> dict:
    ok, why = deployable(version)
    if not ok:
        raise ValueError(why)
    with _lock:
        state = _store.read()
        previous = state.get("active", {}).get(FAMILY) or registry().get("active", {}).get(FAMILY) or BASELINE
        record = {"family": FAMILY, "version": version, "previous": previous, "actor": actor,
                  "reason": reason, "at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "action": "deploy"}
        state["active"] = {**state.get("active", {}), FAMILY: version}
        state["history"] = (state.get("history", []) + [record])[-HISTORY_LIMIT:]
        _store.write(state)
        _cache.update(at=0.0, version=None)
    return record


def rollback(actor: str, reason: str) -> dict:
    with _lock:
        state = _store.read()
        history = [h for h in state.get("history", []) if h.get("family") == FAMILY]
        if not history:
            raise ValueError("no_previous_release")
        current = state.get("active", {}).get(FAMILY, BASELINE)
        target = history[-1]["previous"]
        if not deployable(target)[0]:
            target = BASELINE
        record = {"family": FAMILY, "version": target, "previous": current, "actor": actor, "reason": reason,
                  "at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "action": "rollback"}
        state["active"] = {**state.get("active", {}), FAMILY: target}
        state["history"] = (state.get("history", []) + [record])[-HISTORY_LIMIT:]
        _store.write(state)
        _cache.update(at=0.0, version=None)
    return record


def history() -> list[dict]:
    try:
        return _store.read().get("history", [])
    except Exception:  # noqa: BLE001
        return []
