# HWT 검증 기록

2026-12-06의 새 기록은 날짜가 붙은 파일이다. 기존 `WEB_TEST_RESULTS.txt`, `BROWSER_TEST_RESULTS.txt` 등은 인수인계 당시 기록으로 보존한다.

## 사용자 프론트엔드 검사

2026-12-07 사용자 화면 검증 범위·실행 결과·한계는 [프론트엔드 검증 보고서](../docs/FRONTEND_TEST_REPORT.md)에 정리했습니다. 운영 배포 후 `user_hosting_smoke.py --revision <커밋>`은 사용자 사이트 정적 파일과 Git을 대조하고 합성 문서를 실제 공개 API로 검토·적용합니다. 로컬 회원 체험 검사는 운영 사이트에서 실행하지 않습니다.

## 실행

프로젝트 루트에서:

```sh
.venv/bin/python -m unittest discover -s qa -v
node --check web_starter/static/app.js
```

엔진 원본 테스트(전체 인수인계본에서만 실행, 공개 저장소에는 미포함):

```sh
cd hwt_engine_v50
../.venv/bin/python -m unittest discover -s tests
```

브라우저는 실제 로컬 서버를 실행한 다음 별도 터미널에서:

```sh
.venv/bin/python -m pip install -r qa/requirements.txt
.venv/bin/python qa/browser_smoke.py
.venv/bin/python qa/browser_smoke.py --generation
```

macOS에 Google Chrome이 있으면 자동 선택한다. 그 외에는 Playwright Chromium을 설치하거나 `--browser`/`HWT_CHROMIUM`으로 실행 파일을 지정한다. 서버 주소는 `--url`/`HWT_BASE_URL`로 지정할 수 있다. 모든 정상 경로는 실제 엔진을 사용하고, 오류·stale·rollback·클립보드 거부만 테스트에서 장애를 주입한다. 기본 rate limit은 60 POST/60초라 반복 실행 시 직전 실행과 최소60초 간격을 둔다.

성능 검사는 HTTP 문서 수신이 종료(410)되었으므로 서버를 띄우지 않고, 종료된 경로가 쓰던 `review` 함수를 서비스의 엔진 실행기(작업자 2개, 초과 시 503)로 직접 호출해 측정한다. 결과는 `ENGINE_PERFORMANCE_RESULTS.json/.md`에 쓴다:

```sh
.venv/bin/python qa/benchmark_service.py
```

## 결과 파일

2단계 프론트 확장 검증:

| 파일 | 범위 |
|---|---|
| `FRONTEND_BROWSER_RESULTS_20261206.json` | 회원·플랜·이력·사용량·관리자 및 초기화·모바일 10개 시나리오 |
| `FRONTEND_EDITOR_REGRESSION_20261206.json` | 새 프론트에서 기존 편집기 브라우저 19개 회귀 |
| `FRONTEND_TEST_RESULTS_20261206.txt` | 서비스·생성·패키지 59개 검사 |
| `FRONTEND_RELEASE_RESULTS_20261206.json` | 42개 파일 패키지 무결성, 최종 자산 일치 |
| `artifacts/portal-*.png` | 요금제·문서 이력·관리자·모바일 화면 |

실행: 서버가 켜진 상태에서 `.venv/bin/python qa/portal_smoke.py`. 실제 인증·결제·관리자 서버를 시험하는 것이 아니라 화면 체험과 실제 편집기 연결을 검증한다.

0.2.0의 생성 연결 검증:

| 파일 | 범위 |
|---|---|
| `GENERATION_FINAL_RESULTS_20261206.json` | 서비스 59, JS 구문·계약 일치, 엔진 349 무결성 요약 |
| `GENERATION_TEST_RESULTS_20261206.txt` | 서비스 59개 상세 로그: 기존 41 + 생성 18 |
| `GITHUB_EXPORT_TEST_RESULTS_20261206.txt` | 공개 Git 추적 파일만 복사한 폴더에서 서비스 59개 재검증; 비공개 인수인계 자료 없이 실행 |
| `GENERATION_BROWSER_RESULTS_20261206.json/.txt` | 기존 13 + 생성 6, 총 19개 브라우저 시나리오 |
| `GENERATION_RESTART_SMOKE_20261206.json` | 마지막 보호 검사 반영 후 서버의 실제 생성·혼합 적용 재확인 |
| `GENERATOR_EXPLORATION_20261206.json` | 합성 탐색 40회 원시 생성 결과와 제한 검사: 독립 품질 평가 아님 |
| `GENERATION_RELEASE_RESULTS_20261206.json` | 40파일 ZIP·해시 검증, 압축 해제한 패키지의 실제 생성·혼합 적용 |
| `artifacts/generation-desktop.png`, `artifacts/generation-mobile.png` | 실제 생성 제안을 선택 적용·복사한 화면 |

아래는 생성 기능 연결 전 0.1.0의 기록이며 그대로 보존합니다.

| 파일 | 범위 |
|---|---|
| `BASELINE_RESULTS_20261206.json/.md/.txt` | 수정 전 엔진569·웹11, 전체376·엔진349 무결성 |
| `FINAL_RESULTS_20261206.json` | 최종 서비스41, JS 구문, 엔진349 무결성 |
| `FINAL_TEST_RESULTS_20261206.txt` | 서비스41 상세 로그 |
| `BROWSER_RESULTS_20261206.json/.txt` | 실제 브라우저13개 시나리오 및 한계 |
| `PERFORMANCE_RESULTS_20261206.json/.md` | (기록 보존) HTTP 문서 수신 종료 전 실제 HTTP review36회+워밍업3회, 동시성·지연·RSS·오류율 |
| `ENGINE_PERFORMANCE_RESULTS.json/.md` | 엔진 실행기 직접 호출 36회+워밍업3회, 동시성·지연·RSS·과부하 응답 (HTTP 미포함) |
| `RELEASE_RESULTS_20261206.json` | 최종32파일 ZIP 무결성·독립 실행 검증 |
| `artifacts/desktop.png`, `artifacts/mobile.png` | 합성 예문의 실제 적용 화면 |

보안 검사에는 Host·Origin·JSON·길이·streaming·수신 timeout·빈도·동시 실행·늦은 worker·모델 장애·오류 비노출·보호 표현·구조 옵션·계약 일치가 포함된다. 패키지 검사는 소스 트리와 분리한 새 프로세스에서 실제 review/부분 적용과 비공개 경로 차단을 확인한다.

전체 WCAG2.2AA, 스크린리더 실기, Safari/모바일 실제 기기, 공개 서비스 침투/지속 부하·의존성 취약점·독립 사람 편집 품질 평가는 미완료다. 짧은 합성 입력의 작은 표본으로 상용 준비 완료나 범용 정확도를 주장하지 않는다.
