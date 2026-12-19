# FactAIwrite 문서 편집실

## R56 회원 교정부터 확인하려면

**[9차까지 개발 체크리스트](R56_CHECKLIST.md)** · [10차 시작 안내](docs/r56-phase10/START.md) · [개발 요청 프롬프트](docs/r56-phase10/PROMPT.txt) · [Windows 실행 환경 준비](qa/r56-member-README.md) · [로컬 성능 검증 결과](qa/R56_RESULTS.md)

`codex/r56-parallel-editor` 브랜치에서 회원용 R56은 별도 제공된 원본 ZIP과 로컬 에뮬레이터를 사용합니다. 준비가 끝나면 저장소 루트의 PowerShell에서 `.\qa\run-r56-member.ps1 -Mode serve`를 실행하고 표시되는 주소를 여세요. 로그인과 동의 후 `POST /api/rank56`을 사용합니다. 문서 보관 기능은 제공하지 않습니다. 운영 배포는 진행하지 않았습니다.

## 기존 FastAPI 단독 실행 경로

> 기본 교정은 로그인 후 HWT 엔진을 호출합니다. 화면은 응답의 엔진 버전과 실제로 호출된 모델 및 파라미터 합계를 보여 줍니다. 매번 전송에 동의할 때만 원문, 문서 유형, 보호 표현을 `POST /api/ai-review`로 보냅니다. `X-AI-Consent: review-once-v1` 헤더가 없으면 본문을 읽기 전에 거부합니다. 기존 분석·적용·문서 저장 경로의 410 응답은 유지합니다. 선택 적용은 브라우저에서 처리합니다.
>
> 공개 저장소에는 추가 신경망 모델 일부가 없습니다. 이 경우 HWT 기본 엔진 결과만 표시합니다. 운영 반영 전에는 기존 모델이 포함된 환경에서 `neural_execution.models_invoked` 및 경고를 확인하고, 동의 안내와 처리방침을 검토하세요. 합성 문장 테스트는 `python -m unittest qa.test_ai_review qa.test_document_intake_retired qa.test_gateway_security`로 실행합니다.

한국어 문서를 검토하고 사용자가 선택한 표현을 반영하는 서비스입니다. 운영 중인 [편집실](https://factai.co.kr/#editor)에서 기본 교정을 실행할 수 있습니다. HWT **5.0.0 (RC1)** 엔진은 그대로 유지합니다.

## 실행

프로젝트 루트에서 실행합니다. 이 작업에서 만든 `.venv`가 있으면 서버 실행 명령부터 시작할 수 있습니다.

```sh
python3.11 -m venv .venv
.venv/bin/python -m pip install -r web_starter/requirements-lock.txt
.venv/bin/python -m uvicorn web_starter.app:app --host 127.0.0.1 --port 8000 --no-access-log
```

브라우저에서 **http://127.0.0.1:8000**에 접속합니다. 서버는 `Ctrl+C`로 종료합니다. 로컬 실행은 계속 loopback 전용입니다. 터널이나 `0.0.0.0` 바인딩으로 로컬 서버를 공개하지 마세요. 공개 배포는 아래 **온라인 배포** 절차만 사용합니다.

## 온라인 배포 (Firebase Hosting + Cloud Run)

화면은 Firebase Hosting(`factaiwrite`)이 제공하고, `/api/**`는 Cloud Run 서비스 `hwt-api`(`asia-northeast3`)로 전달됩니다. `HWT_ACCOUNTS=firebase`에서는 Firebase 인증과 Firestore 회원 API를 사용합니다. 요금제 데이터는 `scripts/seed_plans.py`, 보안 규칙은 `firebase deploy --only firestore`로 반영합니다.

```sh
CLOUDSDK_PYTHON=python3.11 ./deploy/cloudrun/deploy.sh   # API: 해시 검증한 런타임 번들만 빌드
firebase deploy --only hosting --config firebase.json --project factaiwrite  # 사용자 Hosting
```

새 환경에 처음 배포할 때는 Hosting이 사용하는 Cloud Run 기본 주소가 아직 없어 허용 목록에 들어가지 않습니다. `deploy.sh`를 한 번 더 실행하세요. 요청 빈도 제한은 인스턴스마다 적용되며(최대 2대), 회원 분석은 서버에서 집계합니다. 무료 베타에서는 월별 분석 한도를 적용하지 않으며 문서 보관 한도는 유지합니다. 데이터 모델과 다음 단계는 [Firebase 설계](docs/13_FIREBASE_ARCHITECTURE.md)를 참고하세요. 배포본 확인: `.venv/bin/python qa/browser_smoke.py --url https://factaiwrite.web.app --generation --output <새 폴더>`

## 기본 교정과 결과 확인

1. 편집실에서 로그인한 뒤 문서를 입력하거나 파일을 엽니다. 로그인 전에 **기본 교정**을 누르면 입력을 유지한 채 로그인 화면으로 이동합니다.
2. 문서 유형과 보호할 표현을 확인합니다. **기본 교정**을 누르고 이번 교정을 위한 전송에 동의하면 검토가 시작됩니다.
3. 미리보기에는 **문체와 띄어쓰기** 제안이 밑줄로 표시됩니다. **교정 제안**에서 각 항목의 **변경하기** 또는 **원본 유지**를 선택하면 미리보기가 바로 바뀝니다.
4. **선택 결과 적용**을 누르면 변경한 표현과 유지한 표현을 확인할 수 있습니다. **결과 복사**로 필요한 결과를 따로 보관하세요.

원문이나 설정을 바꾸면 이전 제안과 선택이 무효화됩니다. 문서 이력은 만들지 않습니다. 새로고침하거나 탭을 닫으면 편집 중이던 내용이 사라집니다. [교정 제안의 기준과 평가 방법](docs/DOCUMENT_REVIEW.md)을 참고하세요.

## 범위

- 서버에서 검토한 교정 제안을 원문 위치에 맞춰 표시합니다. 선택과 적용은 브라우저에서 진행합니다.
- 엔진과 신경망 모델은 그대로 두고 문서 유형별 표현 규칙과 점검 안내를 제공합니다. 의미 보존은 사용자가 최종 확인해야 합니다.
- 요청 크기·빈도·동시 실행 제한, localhost/Host/Origin 확인, 입력이 포함되지 않은 오류, 보안 헤더를 적용합니다.

## 사용자 화면

[홈페이지](https://factaiwrite.web.app/)에서 시작하거나 [편집실](https://factaiwrite.web.app/#editor)로 바로 이동할 수 있습니다. [신경망 정보](https://factaiwrite.web.app/#models)는 서버가 제공하는 실행 정보와 아직 제공하지 않는 지표를 구분합니다. 편집실에서 제안의 원문 위치로 이동하고, 변경 전후를 비교하고, 원문을 복원할 수 있습니다. 사용자 홈페이지에는 관리자 미리보기가 없습니다.

[프론트엔드 인계 및 실행 가이드](docs/FRONTEND_HANDOFF.md) · [설계와 구성도](docs/FRONTEND_ARCHITECTURE.md) · [화면 명세](docs/UI_UX_SPECIFICATION.md) · [디자인 시스템](docs/DESIGN_SYSTEM.md) · [컴포넌트](docs/FRONTEND_COMPONENT_MAP.md) · [백엔드 요청사항](docs/FRONTEND_API_REQUIREMENTS.md) · [테스트 결과](docs/FRONTEND_TEST_REPORT.md)

## 검증과 패키지

```sh
.venv/bin/python -m unittest discover -s qa -v
node --test qa/editor-api.test.cjs
node qa/member_ui_smoke.cjs
.venv/bin/python -m pip install -r qa/requirements.txt
.venv/bin/python qa/browser_smoke.py --generation
.venv/bin/python qa/portal_smoke.py
.venv/bin/python scripts/package_local_release.py --output dist/hwt-local-0.2.0
```

브라우저 검사는 먼저 위 로컬 서버를 실행해야 합니다. Chromium이 없으면 `HWT_CHROMIUM`에 설치된 브라우저 실행 파일 경로를 지정합니다. 별도 Chromium 설치는 `.venv/bin/python -m playwright install chromium`으로 할 수 있습니다. 원본 인수인계본을 보유한 경우 기존 엔진 테스트는 `hwt_engine_v50` 디렉터리에서 `../.venv/bin/python -m unittest discover -s tests`로 실행합니다.

패키지는 개인정보·학습 데이터·과거 보고서·연구 API를 제외한 명시적 런타임 파일 목록만 포함합니다. 기존 출력 디렉터리를 덮어쓰지 않으므로 재생성 시 새 경로를 지정합니다. 원본 폴더 전체를 공개 저장소나 웹 서버로 업로드하지 마세요.

0.2.0 검증: 서비스 59/59, 브라우저 19/19 통과. 원본 인수인계본에서 동결 엔진 349개 파일의 해시가 유지됐습니다. [검증 기록](qa/GENERATION_FINAL_RESULTS_20261206.json)을 제공합니다. 생성 모델의 범용 품질 평가 결과는 아닙니다.

## GitHub 저장소의 포함 범위

공개 저장소에는 서비스 코드·계약·문서·서비스 테스트와 실행에 필요한 동결 엔진 모듈 25개, JSON 사전 2개, 모델 가중치 2개와 metadata 1개를 포함합니다. `RUNTIME_MANIFEST.sha256`은 이 엔진 파일 30개의 원본 해시를 기록하며 패키징할 때 검증합니다.

개인 참고 문서, 학습·선호 데이터, 연구용 API·학습 코드·원본 엔진 테스트·과거 모델, 전체 인수인계 manifest, 가상환경과 `dist/` 산출물은 Git으로 추적하지 않습니다. 클론 후에는 위 서비스 검사와 패키징 명령을 사용할 수 있습니다. 원본 인수인계 설명과 과거 보고서에 나오는 제외 파일·569개 엔진 테스트·로컬 ZIP 링크는 인수인계본 또는 로컬 산출물 기준입니다. ZIP은 패키징한 폴더를 압축해 생성할 수 있습니다.

## 문서

- [Firebase 배포 형태와 데이터 모델 (설계 초안)](docs/13_FIREBASE_ARCHITECTURE.md)
- [기존 프론트 확장 설계 기록](docs/12_FRONTEND_EXPANSION.md)
- [생성 모델 연결과 검증](docs/11_GENERATION_INTEGRATION.md)
- [엔진 규칙·모델 목록](docs/10_ENGINE_INVENTORY.md) — 0.1.0 시점 조사이며, 0.2.0 생성 기능은 위 문서 참조
- [구현·검증 보고서](docs/09_IMPLEMENTATION_REPORT.md)
- [화면 설계와 상태 흐름](docs/08_SCREEN_DESIGN.md)
- [서비스 API 계약](docs/07_SERVICE_API.md), [OpenAPI](contracts/service.openapi.json)
- [운영·회원·구독·동의 피드백 설계](docs/06_SERVICE_OPERATIONS.md)
- [테스트 실행 안내](qa/README.md)
- [인수인계 시작 문서](START_HERE.md), [원본 작업 지침](WORK_START_PROMPT.md)
