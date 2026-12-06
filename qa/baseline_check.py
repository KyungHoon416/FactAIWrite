"""Reproduce the handoff tests without rewriting the frozen engine files.

Usage: .venv/bin/python qa/baseline_check.py [--snapshot PATH]
An optional service snapshot tests the original handoff while the UI is edited.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
PREFIX = ROOT / "qa" / "BASELINE_RESULTS_20261206"


def integrity():
    entries = [line.split("  ", 1) for line in (ROOT / "MANIFEST.sha256").read_text().splitlines()]
    mismatches = [path for expected, path in entries if not (ROOT / path).is_file()
                  or hashlib.sha256((ROOT / path).read_bytes()).hexdigest() != expected]
    return {"files_checked": len(entries), "mismatches": mismatches,
            "engine_files_checked": sum(path.startswith("hwt_engine_v50/") for _, path in entries),
            "engine_mismatches": [path for path in mismatches if path.startswith("hwt_engine_v50/")]}


def run(label, args, cwd, env, log):
    start = time.perf_counter()
    proc = subprocess.run(args, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    elapsed = time.perf_counter() - start
    log.write(f"\n[{label}] cwd={cwd}\nCommand: {' '.join(args)}\n")
    log.write(proc.stdout)
    log.write(f"\nExit: {proc.returncode}; elapsed: {elapsed:.3f}s\n")
    log.flush()
    count = re.search(r"Ran (\d+) tests? in", proc.stdout)
    result = {"name": label, "exit_code": proc.returncode, "seconds": round(elapsed, 3),
              "tests": int(count.group(1)) if count else None,
              "passed": proc.returncode == 0}
    print(json.dumps(result), flush=True)
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--snapshot", type=Path)
    args = parser.parse_args()
    service_root = args.snapshot.resolve() if args.snapshot else ROOT
    previous = json.loads(PREFIX.with_suffix(".json").read_text()) if PREFIX.with_suffix(".json").exists() else {}
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "OMP_NUM_THREADS": "1",
           "PYTHONPATH": os.pathsep.join((str(service_root), str(ROOT / "hwt_engine_v50")))}
    result = {"date": "2026-12-06", "python": sys.version, "executable": sys.executable,
              "platform": platform.platform(), "service_source": str(service_root),
              "handoff_integrity_before_changes": previous.get("handoff_integrity_before_changes", previous),
              "dependencies": {name: importlib.metadata.version(name) for name in
                               ("torch", "fastapi", "uvicorn", "httpx", "pydantic", "starlette")}}
    with PREFIX.with_suffix(".txt").open("w") as log:
        log.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
        result["tests"] = [run("handoff_web", [sys.executable, "-m", "unittest", "discover", "-s", "qa", "-p", "test_web_starter.py", "-v"], service_root, env, log),
                           run("frozen_engine", [sys.executable, "-m", "unittest", "discover", "-s", "tests", "-v"], ROOT / "hwt_engine_v50", env, log)]
    result["integrity_after_tests"] = integrity()
    PREFIX.with_suffix(".json").write_text(json.dumps(result, ensure_ascii=False, indent=2))
    print(json.dumps(result["integrity_after_tests"], ensure_ascii=False), flush=True)
    return 0 if all(test["passed"] for test in result["tests"]) and not result["integrity_after_tests"]["engine_mismatches"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
