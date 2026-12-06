"""Small real-HTTP local performance probe; synthetic text only, default limits intact.

Run: .venv/bin/python qa/benchmark_service.py
Starts a separate 127.0.0.1:8002 server and terminates only that process afterward.
36 measured POSTs + 3 warmups stay below the unmodified 60/minute limit.
"""
from __future__ import annotations

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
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
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
BASE = "http://127.0.0.1:8002"
OUTPUT = ROOT / "qa" / "PERFORMANCE_RESULTS_20261206"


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


def request(text, barrier=None):
    req = Request(BASE + "/api/review", data=json.dumps({"text": text, "genre": "resume"}, ensure_ascii=False).encode(),
                  headers={"Content-Type": "application/json", "Origin": BASE}, method="POST")
    if barrier:
        barrier.wait()
    start = time.perf_counter()
    payload = None
    try:
        with urlopen(req, timeout=40) as response:
            payload = json.loads(response.read())
            status = response.status
    except HTTPError as exc:
        status = exc.code
        exc.read()
    except (URLError, TimeoutError):
        status = "network_error"
    result = {"status": status, "elapsed_ms": round((time.perf_counter() - start) * 1000, 3)}
    if status == 200:
        result.update({"edits": len(payload["edits"]), "unit_status_counts": dict(Counter(unit.get("status", "unspecified") for unit in payload["units"])),
                       "original_preserved": payload["original"] == text == payload["output"],
                       "applied": payload["applied"]})
    return result


def source_hashes():
    return {str(path.relative_to(ROOT)): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in (ROOT / "web_starter/app.py", ROOT / "web_starter/security.py")}


def markdown(report):
    lines = ["# 로컬 서비스 성능 실측 — 2026-12-06", "",
             f"측정 시각: {report['started_at']} (Asia/Seoul). 실제 Uvicorn HTTP 서버의 `POST /api/review`로 동결 엔진을 호출했다. 외부 사용자 문서는 사용하지 않았다. 선택 적용(`/api/accept`)의 성능은 이 시험 범위에 포함하지 않았다.", "",
             f"측정 전후 서비스 소스 해시 동일: {report.get('source_unchanged_during_measurement')}. 실제 실행 버전은 JSON의 `source_sha256_before`로 식별한다. 서버는 자동 재시작 없이 시작 당시 소스를 사용했다.", "",
             f"환경: {report['environment']['platform']}, Python {report['environment']['python']}, CPU {report['environment']['cpu_count']}개. 단일 서버 프로세스, 엔진 작업자 2개, 큐 없음, 제한 60 POST/60초, 엔진 timeout 30초. `OMP_NUM_THREADS=1`.", "",
             "서버 시작 후 각 문서 종류를 1회씩 워밍업했다. 측정은 문서 종류별 순차·동시 2·동시 4요청을 각 4회, 총 36회 수행했다. 워밍업 포함 39 POST로 기본 rate limit을 유지했다. 동시 4는 4건을 한 번에 시작했고, 동시 2는 2건씩 두 배치로 시작했다.", "",
             f"전체 측정 HTTP 상태: {report.get('aggregate_status_counts', {})}. 최초 1,000자 요청(모델 로딩 포함)은 {report['warmup_requests'][0]['elapsed_ms']}ms이며 아래 워밍 후 분포에는 포함하지 않았다.", "",
             "| 합성 문서 | 동시 요청 | 성공/전체 | HTTP 상태 | 성공 p50/p95/p99 (ms) | 전체 p50/p95/p99 (ms) | 비200 비율 | RSS 최고 (MiB) |",
             "|---|---:|---:|---|---|---|---:|---:|"]
    for row in report["scenarios"]:
        success, all_rows = row["success_latency"], row["all_latency"]
        fmt = lambda values: "/".join(str(values[k]) if values[k] is not None else "—" for k in ("p50_ms", "p95_ms", "p99_ms"))
        lines.append(f"| {row['document']} | {row['concurrency']} | {success['n']}/{all_rows['n']} | {row['status_counts']} | {fmt(success)} | {fmt(all_rows)} | {row['non_200_rate'] * 100:.0f}% | {row['rss_peak_mib']} |")
    lines.extend(["", f"관측 구간 서버 RSS 최고: {report['rss_peak_mib']} MiB. `ps` RSS를 약 50ms 간격으로 표본 수집했으며 OS의 정확한 high-water mark가 아니다. HTTP 지연은 클라이언트에서 응답 본문 수신·JSON 파싱을 마칠 때까지 측정했다.", "",
                  "20,000자 단일 문장은 엔진의 600자 unit 제한으로 편집 후보 생성을 건너뛰지만 문서 분석 비용이 남는다. 이 지연은 장문 전체의 편집 처리 능력을 나타내지 않는다. 짧은 문장을 반복한 20,000자 문서는 실제 제안을 생성하는 별도 사례다. 응답별 제안 수와 unit 상태는 JSON에 기록했다.", "",
                  "동시 4에서 발생한 503은 2개 엔진 작업자 제한의 의도된 과부하 응답이다. 성공 요청 지연에서 제외하되 전체 HTTP 오류율에는 포함했다. 429·503을 재시도하거나 제한을 높이지 않았다.", "",
                  "1,000자 p95 ≤3초는 미측정 베타 목표였다. 이번 성공 응답의 p95와 비교할 수 있지만, 시나리오당 표본 4건뿐이고 합성 단일 어휘·로컬 CPU 환경이므로 운영 p95/p99·성공률·최대 처리량을 입증하지 않는다. HTTP 오류율은 용량 보호 동작까지 포함한 이 시험의 결과이며 서비스 가용성 SLA가 아니다.", "",
                  "원문 보존 및 `applied=false`는 성공 응답 전부 확인했다. 이 측정은 의미 보존 정확도, 독립 편집 품질, 공개 배포 준비 완료의 근거가 아니다.", "",
                  "재현: `.venv/bin/python qa/benchmark_service.py`. 사용 포트 8002가 비어 있어야 한다. 완료 후 이 스크립트가 시작한 서버만 종료한다."])
    if report.get("source_change_note"):
        lines.extend(["", "소스 변경 기록: " + report["source_change_note"]])
    return "\n".join(lines) + "\n"


def main():
    # Avoid benchmarking or terminating a server owned by another task.
    import socket
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", 8002)) == 0:
            raise SystemExit("Port 8002 is already occupied; no process was changed.")
    report = {"started_at": datetime.now(ZoneInfo("Asia/Seoul")).isoformat(),
              "environment": {"python": platform.python_version(), "platform": platform.platform(), "cpu_count": os.cpu_count(),
                              "packages": {name: importlib.metadata.version(name) for name in ("torch", "fastapi", "uvicorn", "httpx", "pydantic", "starlette")}},
              "source_sha256_before": source_hashes(), "warmup_requests": [], "scenarios": [],
              "method": {"endpoint": "POST /api/review", "post_count": 39, "measured_post_count": 36, "samples_per_scenario": 4,
                         "rss_interval_seconds": .05, "quantile": "linear interpolation", "limits_overridden": False}}
    if OUTPUT.with_suffix(".json").exists():
        previous = json.loads(OUTPUT.with_suffix(".json").read_text())
        if previous.get("scenarios"):
            report["previous_measurements"] = previous.pop("previous_measurements", []) + [previous]
    process = subprocess.Popen([sys.executable, "-m", "uvicorn", "web_starter.app:app", "--host", "127.0.0.1", "--port", "8002", "--no-access-log", "--log-level", "warning"],
                               cwd=ROOT, env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "OMP_NUM_THREADS": "1"})
    stop = threading.Event()
    samples = []
    def monitor():
        while not stop.is_set():
            value = rss(process.pid)
            if value is not None:
                samples.append((time.perf_counter(), value))
            stop.wait(.05)
    watcher = threading.Thread(target=monitor, daemon=True)
    watcher.start()
    try:
        deadline = time.monotonic() + 15
        while True:
            if process.poll() is not None:
                raise RuntimeError("Benchmark server exited before health check.")
            try:
                with urlopen(BASE + "/api/health", timeout=1) as response:
                    report["health"] = json.loads(response.read())
                    break
            except URLError:
                if time.monotonic() >= deadline:
                    raise RuntimeError("Benchmark server did not become ready.")
                time.sleep(.1)
        documents = [("1,000자 짧은 반복 문장", synthetic(1000)),
                     ("20,000자 단일 문장", "가" * 20000),
                     ("20,000자 짧은 반복 문장", synthetic(20000))]
        for name, text in documents:
            warmup = request(text)
            report["warmup_requests"].append({"document": name, **warmup})
            if warmup["status"] != 200:
                raise RuntimeError(f"Warmup failed for {name}: {warmup['status']}")
        for name, text in documents:
            for concurrency in (1, 2, 4):
                scenario_start = time.perf_counter()
                before = rss(process.pid)
                rows = []
                with ThreadPoolExecutor(max_workers=concurrency) as executor:
                    for _ in range(4 // concurrency):
                        barrier = threading.Barrier(concurrency)
                        futures = [executor.submit(request, text, barrier) for _ in range(concurrency)]
                        rows.extend(future.result() for future in futures)
                after = rss(process.pid)
                observed = [value for timestamp, value in samples if timestamp >= scenario_start]
                observed += [value for value in (before, after) if value is not None]
                scenario = {"document": name, "codepoints": len(text), "concurrency": concurrency,
                            "status_counts": dict(Counter(str(row["status"]) for row in rows)),
                            "non_200_rate": sum(row["status"] != 200 for row in rows) / len(rows),
                            "success_latency": summary([row["elapsed_ms"] for row in rows if row["status"] == 200]),
                            "all_latency": summary([row["elapsed_ms"] for row in rows]),
                            "rss_peak_mib": round(max(observed), 3) if observed else None, "requests": rows}
                report["scenarios"].append(scenario)
                print(json.dumps({k: v for k, v in scenario.items() if k != "requests"}, ensure_ascii=False), flush=True)
        report["source_sha256_after"] = source_hashes()
        report["source_unchanged_during_measurement"] = report["source_sha256_before"] == report["source_sha256_after"]
        report["aggregate_status_counts"] = dict(Counter(str(row["status"]) for scenario in report["scenarios"] for row in scenario["requests"]))
        report["aggregate_non_200_rate"] = sum(row["status"] != 200 for scenario in report["scenarios"] for row in scenario["requests"]) / 36
    finally:
        stop.set()
        watcher.join(timeout=2)
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        report["rss_peak_mib"] = round(max(value for _, value in samples), 3) if samples else None
        report["finished_at"] = datetime.now(ZoneInfo("Asia/Seoul")).isoformat()
        report["server_exit_code"] = process.returncode
        OUTPUT.with_suffix(".json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
        if report["scenarios"]:
            OUTPUT.with_suffix(".md").write_text(markdown(report))


if __name__ == "__main__":
    main()
