"""Local engine performance probe through the service's own engine runner; synthetic text only.

Run: .venv/bin/python qa/benchmark_service.py

HTTP document intake (POST /api/review) is retired and answers 410 before the
body is read, so this no longer measures over HTTP. It calls the same review
function the retired route used, through the service's EngineRunner (2 workers,
no queue, 30 s timeout, 503 on overload), in this process. HTTP parsing, the
gateway and the rate limit are not part of the measurement. The earlier HTTP
results (qa/PERFORMANCE_RESULTS_20261206.*) are kept as a historical record.
"""
from __future__ import annotations

import asyncio
from collections import Counter
from datetime import datetime
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import threading
import time
from zoneinfo import ZoneInfo

os.environ.setdefault("OMP_NUM_THREADS", "1")
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))  # run as a script from any directory

from fastapi import HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from web_starter.app import EngineRunner, create_app, resolve_neural_mode, review  # noqa: E402
from web_starter.security import Limits  # noqa: E402

OUTPUT = ROOT / "qa" / "ENGINE_PERFORMANCE_RESULTS"
SAMPLES = 4


def synthetic(length):
    unit = "실무 경험을 축적했습니다. 자료를 검토하여 전달했습니다.\n"
    return (unit * (length // len(unit))) + "가" * (length % len(unit))


def percentile(values, percent):
    if not values:
        return None
    rows = sorted(values)
    position = (len(rows) - 1) * percent / 100
    lower = int(position)
    upper = min(lower + 1, len(rows) - 1)
    return round(rows[lower] + (rows[upper] - rows[lower]) * (position - lower), 3)


def summary(values):
    return {"n": len(values), "p50_ms": percentile(values, 50),
            "p95_ms": percentile(values, 95), "p99_ms": percentile(values, 99),
            "min_ms": round(min(values), 3) if values else None,
            "max_ms": round(max(values), 3) if values else None}


def rss(pid):
    try:
        return int(subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)], text=True).strip()) / 1024
    except (ValueError, subprocess.CalledProcessError):
        return None


async def call(runner, text, start_gate):
    await start_gate.wait()
    start = time.perf_counter()
    payload = None
    try:
        payload = await runner.run(review, text, "resume", False, [])
        status = "ok"
    except HTTPException as exc:
        status = str(exc.status_code)
    result = {"status": status, "elapsed_ms": round((time.perf_counter() - start) * 1000, 3)}
    if payload is not None:
        result.update({"edits": len(payload["edits"]),
                       "unit_status_counts": dict(Counter(unit.get("status", "unspecified") for unit in payload["units"])),
                       "original_preserved": payload["original"] == text == payload["output"],
                       "applied": payload["applied"], "neural_mode": payload.get("neural_mode")})
    return result


async def batch(runner, text, concurrency):
    """Start `concurrency` calls at once on one event loop, like concurrent HTTP requests did."""
    gate = asyncio.Event()
    tasks = [asyncio.create_task(call(runner, text, gate)) for _ in range(concurrency)]
    await asyncio.sleep(0)
    gate.set()
    return list(await asyncio.gather(*tasks))


def source_hashes():
    return {str(path.relative_to(ROOT)): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in (ROOT / "web_starter/app.py", ROOT / "web_starter/security.py")}


def http_intake_status():
    """Record that the HTTP route is retired (fixed 410, nothing processed)."""
    app = create_app()
    try:
        client = TestClient(app, base_url="http://127.0.0.1:8000")
        return client.post("/api/review", json={"text": "합성 확인", "genre": "resume"}).status_code
    finally:
        app.state.engine_runner.executor.shutdown(wait=True)


def markdown(report):
    env = report["environment"]
    lines = ["# 로컬 엔진 성능 실측 (엔진 실행기 직접 호출)", "",
             f"측정 시각: {report['started_at']} (Asia/Seoul). 합성 문서만 사용했다.", "",
             "HTTP 문서 수신(`POST /api/review`)은 종료되어 본문을 읽기 전에 410을 반환한다"
             f"(이번 실행에서 확인한 상태 코드: {report['http_review_status']}). 따라서 HTTP가 아니라, 종료된 경로가 쓰던 "
             "`review` 함수를 서비스의 `EngineRunner`(작업자 2개, 큐 없음, timeout 30초, 초과 시 503)로 같은 프로세스에서 호출했다. "
             "HTTP 파싱·게이트웨이·rate limit은 측정에 포함되지 않는다. 이전 HTTP 측정(`PERFORMANCE_RESULTS_20261206`)과 직접 비교하지 않는다.", "",
             f"신경망 교정 단계: `{report['neural_mode']}` (gap_editor: `{env['hwt_gap_version'] or '기본값'}`). "
             f"측정 전후 서비스 소스 해시 동일: {report.get('source_unchanged_during_measurement')}.", "",
             f"환경: {env['platform']}, Python {env['python']}, CPU {env['cpu_count']}개, `OMP_NUM_THREADS={env['omp_num_threads']}`.", "",
             f"각 문서 종류를 1회씩 워밍업한 뒤 문서 종류별 순차·동시 2·동시 4 호출을 각 {SAMPLES}회, 총 {report['method']['measured_calls']}회 측정했다. "
             "동시 호출은 하나의 이벤트 루프에서 한 번에 시작했다.", "",
             f"전체 결과: {report.get('aggregate_status_counts', {})}. 최초 1,000자 호출(모델 로딩 포함)은 {report['warmup_calls'][0]['elapsed_ms']}ms이며 아래 분포에는 포함하지 않았다.", "",
             "| 합성 문서 | 동시 호출 | 성공/전체 | 결과 | 성공 p50/p95/p99 (ms) | 전체 p50/p95/p99 (ms) | 실패 비율 | RSS 최고 (MiB) |",
             "|---|---:|---:|---|---|---|---:|---:|"]
    fmt = lambda values: "/".join(str(values[k]) if values[k] is not None else "—" for k in ("p50_ms", "p95_ms", "p99_ms"))
    for row in report["scenarios"]:
        success, all_rows = row["success_latency"], row["all_latency"]
        lines.append(f"| {row['document']} | {row['concurrency']} | {success['n']}/{all_rows['n']} | {row['status_counts']} | "
                     f"{fmt(success)} | {fmt(all_rows)} | {row['failure_rate'] * 100:.0f}% | {row['rss_peak_mib']} |")
    lines.extend(["", f"측정 프로세스 RSS 최고: {report['rss_peak_mib']} MiB (`ps` RSS를 약 50ms 간격으로 표본 수집, OS high-water mark 아님).", "",
                  "동시 4에서 나오는 503은 작업자 2개 제한의 의도된 과부하 응답이다. 성공 지연에서는 제외하고 실패 비율에는 포함했다.", "",
                  "20,000자 단일 문장은 600자 unit 제한으로 편집 후보 생성을 건너뛰지만 문서 분석 비용이 남는다. "
                  "짧은 문장을 반복한 20,000자 문서는 실제 제안을 생성하는 별도 사례다.", "",
                  "성공 호출 전부에서 원문 보존과 `applied=false`를 확인했다. 시나리오당 표본이 적고 합성 문서·로컬 CPU 환경이므로 "
                  "운영 지연·처리량·편집 품질의 근거가 아니다. 운영 사용자 편집은 브라우저에서 처리되며 서버 엔진을 호출하지 않는다.", "",
                  "재현: `.venv/bin/python qa/benchmark_service.py`"])
    return "\n".join(lines) + "\n"


def main():
    report = {"started_at": datetime.now(ZoneInfo("Asia/Seoul")).isoformat(),
              "environment": {"python": platform.python_version(), "platform": platform.platform(), "cpu_count": os.cpu_count(),
                              "omp_num_threads": os.environ.get("OMP_NUM_THREADS"),
                              "hwt_neural_mode": os.environ.get("HWT_NEURAL_MODE"),
                              "hwt_gap_version": os.environ.get("HWT_GAP_VERSION"),
                              "packages": {name: importlib.metadata.version(name) for name in ("torch", "fastapi", "pydantic", "starlette")}},
              "source_sha256_before": source_hashes(), "http_review_status": http_intake_status(),
              "neural_mode": resolve_neural_mode(None), "warmup_calls": [], "scenarios": [],
              "method": {"entry": "EngineRunner.run(review, text, 'resume', False, [])", "limits": {"engine_workers": Limits().engine_workers,
                                                                                 "engine_timeout_seconds": Limits().engine_timeout_seconds},
                         "measured_calls": 3 * 3 * SAMPLES, "samples_per_scenario": SAMPLES,
                         "rss_interval_seconds": .05, "quantile": "linear interpolation", "http": False}}
    if OUTPUT.with_suffix(".json").exists():
        previous = json.loads(OUTPUT.with_suffix(".json").read_text())
        if previous.get("scenarios"):
            report["previous_measurements"] = previous.pop("previous_measurements", []) + [previous]
    runner = EngineRunner(Limits())
    stop, samples, pid = threading.Event(), [], os.getpid()

    def monitor():
        while not stop.is_set():
            value = rss(pid)
            if value is not None:
                samples.append((time.perf_counter(), value))
            stop.wait(.05)

    watcher = threading.Thread(target=monitor, daemon=True)
    watcher.start()
    loop = asyncio.new_event_loop()
    try:
        documents = [("1,000자 짧은 반복 문장", synthetic(1000)),
                     ("20,000자 단일 문장", "가" * 20000),
                     ("20,000자 짧은 반복 문장", synthetic(20000))]
        for name, text in documents:
            warmup = loop.run_until_complete(batch(runner, text, 1))[0]
            report["warmup_calls"].append({"document": name, **warmup})
            if warmup["status"] != "ok":
                raise RuntimeError(f"Warmup failed for {name}: {warmup['status']}")
        for name, text in documents:
            for concurrency in (1, 2, 4):
                scenario_start = time.perf_counter()
                rows = []
                for _ in range(SAMPLES // concurrency):
                    rows.extend(loop.run_until_complete(batch(runner, text, concurrency)))
                observed = [value for timestamp, value in samples if timestamp >= scenario_start]
                scenario = {"document": name, "codepoints": len(text), "concurrency": concurrency,
                            "status_counts": dict(Counter(row["status"] for row in rows)),
                            "failure_rate": sum(row["status"] != "ok" for row in rows) / len(rows),
                            "success_latency": summary([row["elapsed_ms"] for row in rows if row["status"] == "ok"]),
                            "all_latency": summary([row["elapsed_ms"] for row in rows]),
                            "rss_peak_mib": round(max(observed), 3) if observed else None, "calls": rows}
                if not all(row.get("original_preserved", True) and not row.get("applied", False) for row in rows):
                    raise RuntimeError(f"Original not preserved or applied for {name}")
                report["scenarios"].append(scenario)
                print(json.dumps({k: v for k, v in scenario.items() if k != "calls"}, ensure_ascii=False), flush=True)
        report["source_sha256_after"] = source_hashes()
        report["source_unchanged_during_measurement"] = report["source_sha256_before"] == report["source_sha256_after"]
        report["aggregate_status_counts"] = dict(Counter(row["status"] for s in report["scenarios"] for row in s["calls"]))
    finally:
        loop.close()
        stop.set()
        watcher.join(timeout=2)
        runner.executor.shutdown(wait=True)
        report["rss_peak_mib"] = round(max(value for _, value in samples), 3) if samples else None
        report["finished_at"] = datetime.now(ZoneInfo("Asia/Seoul")).isoformat()
        OUTPUT.with_suffix(".json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
        if report["scenarios"]:
            OUTPUT.with_suffix(".md").write_text(markdown(report))


if __name__ == "__main__":
    main()
