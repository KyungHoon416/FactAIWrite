# 회원 교정과 R56 로컬 실행

저장소 루트에서 PowerShell을 열고 아래 명령을 실행합니다. 이 PC에서는 필요한 실행 환경을 저장소 밖에 준비했습니다.

```powershell
.\qa\run-r56-member.ps1 -Mode serve
```

터미널에 표시된 `http://127.0.0.1:<포트>/#editor`를 엽니다. 테스트용 아이디와 비밀번호로 가입하고 이메일은 `example.test` 도메인을 사용하세요. 문서를 입력해 **기본 교정 → 동의하고 교정**을 선택하면 실제 R56이 실행됩니다. 창을 열어 둔 상태에서 같은 주소의 다른 탭으로 동시 요청을 확인할 수 있습니다. 작업이 끝나면 터미널에서 **Ctrl+C**로 종료합니다.

- `serve`는 매번 임시 Firebase Auth·Firestore 에뮬레이터와 로컬 FastAPI, Node 게이트웨이를 시작합니다. 임시 회원에게 기본 교정 20회가 제공됩니다. 종료 시 시험 계정과 잔액도 사라집니다.
- 실제 계정, 결제 승인, 운영 키가 필요하지 않습니다. 실사용 문서와 계정 비밀번호는 입력하지 마세요. 이 명령은 배포나 서버 공개를 수행하지 않습니다.
- **게이트웨이에서 출력한 주소**로 접속해야 합니다. 원래의 `uvicorn` 서버만 실행하면 회원용 R56 경로가 없습니다. 기존 `scripts/r56-local.mjs`는 비회원 전용 데모입니다.

## 교정이 실행되는 경로

1. [회원 서버](../web_starter/app.py)는 가입, 세션, 설정, 플랜, 이용 내역을 처리합니다. [게이트웨이](../scripts/r56-member.mjs)는 같은 출처에서 API와 정적 파일을 제공하고 상태 응답에 `accounts=firebase`와 `review_engine=rank56`을 표시합니다.
2. [기존 편집기](../web_starter/static/app.js)는 회원, 원문, 유형, 보호어가 동의 시점과 같은지 확인합니다. 기존 검증 모듈을 불러온 뒤 인증 토큰, 1회 동의 헤더, 요청별 UUID를 붙여 `POST /api/rank56`을 한 번 보냅니다. 본문에는 `text`, `genre`, `required`만 들어갑니다.
3. 게이트웨이가 Firebase Admin으로 토큰과 취소 여부를 검증하고 회원 서버의 `GET /api/usage`에서 한도를 확인합니다. [사용량 처리](../scripts/r56-usage.mjs)는 기존 회원별 Firestore 문서와 예약 컬렉션을 사용합니다. 원문이나 교정문은 전달하지 않습니다.
4. [서비스 연결부](../scripts/r56-service.mjs)가 [기존 병렬 모듈](../scripts/r56-parallel.mjs)로 한 문서를 처리합니다. [실행 어댑터](../scripts/r56-platform.mjs)는 원본 ZIP을 읽고 Windows 실행 인수 길이, 압축 해제 도구, 유니코드 줄 구분자를 처리합니다. 긴 기존 실행 코드는 메모리 파이프로 전달합니다. 엔진의 Python 소스는 ZIP에서 읽으며 디스크에는 실행에 필요한 JSON과 가중치만 일시적으로 풀립니다.
5. Python 3.12의 호출 계측으로 `audit48.rank56` 진입 1회를 확인합니다. 합류 이후 중복 생성 여부는 엔진 회귀 검사에서 별도로 검증합니다. 교정 결과를 검증하고 사용량을 확정한 뒤 응답합니다. 기존 회원용 제안 선택, 밑줄, 적용, 복사 흐름을 사용합니다.

### 회원 교정 속도 측정

```powershell
.\qa\run-r56-member.ps1 -Mode latency
```

- 서버가 열리기 전에 [작업자 관리 모듈](../scripts/r56-pool.mjs)이 독립된 작업자 묶음 2개를 준비합니다. 묶음마다 핵심 3개와 신경망 작업자 4개를 실행합니다. 준비용 고정 문장에는 회원 정보와 사용량이 연결되지 않습니다. 시작 시간이 길어지고 대기 중에도 모델 메모리를 사용합니다.
- 각 교정은 별도의 파이프를 통해 전송합니다. 요청마다 원본 ZIP 무결성을 확인하고, 문서 하나가 작업자 한 묶음을 독점하며, 엔진을 한 번 실행합니다. 이전 응답과 입력을 캐시하지 않습니다. 기존 엔진의 배치 처리 루프가 문서별 임시 변수와 입력 캐시를 정리합니다. 교정 실패나 취소로 통신이 중단되면 해당 작업자 묶음을 종료하고 다시 준비합니다. 정상 종료 시 작업자와 임시 모델 폴더를 정리합니다.
- [브라우저 시험](r56-member-latency.mjs)은 로그인한 계정으로 1,000자 20건을 순서대로 실행하고 두 계정으로 1,000자와 500자를 20쌍 동시에 실행합니다. 첫 교정 클릭부터 동의 버튼을 즉시 누르고 미리보기와 제안이 보인 뒤 다음 애니메이션 프레임까지를 `clickMs`로 측정합니다. `consentMs`는 동의 클릭 후 구간입니다. 60건 중 한 건이라도 첫 클릭 기준 3,000ms를 넘으면 실패합니다.
- 서버 기동과 로그인은 측정 전에 완료합니다. 사용자가 동의 내용을 읽는 시간은 개인마다 다릅니다. 실제 문서의 문장 수와 후보 수, PC 자원 상황, 장애 후 재준비 여부에 따라 결과가 달라집니다. 속도 측정은 다른 부하 시험과 분리해 실행합니다.

### 그대로 둔 화면과 데이터 연결

| 회원 화면에서 선택하거나 불러온 유형 | R56 요청값 |
|---|---|
| 일반 문서, 블로그 | `general` |
| 이력서, 기존 자기소개서 유형 | `resume` |
| 업무 문서 | `business` |
| 기존 `HWTEditor.load`에 학술 유형이 명시된 문서 | `academic` |

기존 메뉴의 네 항목을 유지했습니다. 회원 메뉴에 학술 전용 선택 항목은 없습니다. 학술 표본은 문서를 불러올 때 유형을 지정한 후 같은 버튼으로 검사합니다. 문서 이력이나 보관 버튼을 제공하지 않습니다. 필요한 교정문은 복사할 수 있습니다. 회원의 직접 입력과 파일 읽기 모두 유니코드 코드 포인트 1,000자까지 허용합니다.

응답의 `audit56`에는 원본 엔진의 `rows`, `preview`, `alternative`, `previewIds`, `warnings56`, `generated56`, `detected56`을 보존합니다. 원본 후보에 검토 대기 항목이 들어갈 수 있어 회원의 미리보기와 복사 결과에는 기존 편집기 검사를 통과한 `pass` 제안만 사용합니다. 문장부호가 없는 줄 끝의 여백은 분석 전 분리하고 승인된 수정 위치를 원문의 유니코드 좌표로 복원합니다. 보호어, 범위, 원문, 교정문 일치 여부를 다시 검사합니다.

### 오류와 복구

- 이전 교정 주소 `/api/ai-review`, `/api/review`, `/api/accept`는 이 게이트웨이에서 410으로 종료합니다. R56 오류가 발생해도 이전 엔진을 다시 실행하지 않습니다.
- 로컬 프로세스 하나가 동시에 처리하는 문서는 최대 2건입니다. 요청 수신 시간은 10초, 엔진 제한은 30초, 화면의 대기 제한은 45초입니다. 중복 요청은 409, 잔여량 부족은 429, 처리 용량 초과와 엔진 오류는 503입니다.
- 서버는 동일 회원의 사용량 쓰기를 순서대로 처리합니다. 요청별 예약은 Firestore 트랜잭션으로 보호하고 쓰기 승인 응답 유실을 확인합니다. 실패·시간 초과·처리 중 연결 해제 시 예약을 해제합니다. 10분이 지난 미완료 R56 기본 제공량 예약이 다음 교정을 막으면 같은 회원·기간에 한해 복구합니다. 이전 서버의 예약이나 다른 회원의 이용 내역은 변경하지 않습니다.
- 결제 테스트용 횟수와 일반 횟수를 분리합니다. 영구적인 DB 장애나 확정 직후의 통신 단절은 별도로 사용 내역을 대조해야 합니다. 로컬 에뮬레이터 결과만으로 운영 복구를 보장할 수 없습니다.
- 로컬 연결을 중지하려면 실행 중인 터미널에서 종료합니다. 구 버전 전체로 돌아갈 때는 보관한 Git 기준본의 정적 파일과 원래 서버를 함께 사용합니다. 원본 엔진·기존 배포 설정과 인증 키를 변경하지 않았습니다.

## 자동 검사

```powershell
.\qa\run-r56-member.ps1 -Mode all
```

| 모드 | 검사 항목 |
|---|---|
| `latency` | 회원 단독·동시 60건의 교정 클릭부터 화면 표시까지 측정 |
| `modules` | 작업자 재사용과 단독 실행 결과 일치, 취소 후 교체 및 종료 검사, HTTP 경계, 사용자별 사용량·횟수권, 오류, 원문 위치, 실제 엔진 결과와 취소 |
| `auth-only` | 임시 회원가입, 로그아웃, 재로그인, FastAPI 세션 |
| `smoke` | 회원 교정 성공 8건, 4종 각 500자, 기존 결과에서 다시 교정, 보호어·고유명사, 1,000자와 1,001자 파일, 실패 시 차감 취소 |
| `parallel` | 기본 검사, 새로고침 취소, 3개 탭의 200·200·503, 같은 키의 200·409, 마지막 1회의 200·429 |
| `isolation` | 다른 두 계정의 교정 분리, 검증기 누락 시 전송 차단, 시간 초과 및 장기 미완료 예약 복구 |
| `examples` | ZIP 검증 문서 33건을 로그인한 브라우저에서 처리하고 원본 필드 7개씩 대조 |
| `engine` | 병렬 실행·직렬 비교, 원본 상태와 편집기 검증 회귀 검사 |
| `all` | `modules`, `parallel`, `isolation`, `examples`, `engine` 순서로 실행 |
| `session` | 2분 간격으로 41회 제출해 80분 동안 실제 토큰 갱신과 차감을 확인 |
| `idle` | 첫 교정 후 초기 토큰 만료 시각에서 2분이 지날 때까지 탭을 그대로 두고 다시 교정 |

`parallel`이 기본 모드입니다. `latency`, `session`, `idle`은 별도로 측정해야 하므로 `all`에 포함하지 않았습니다. 시험 중 Chrome의 외부 요청은 차단합니다. 브라우저 복사는 사용자의 클립보드를 변경하지 않도록 쓰기 함수에 전달된 문자열을 대조합니다. 일반 회원 QA의 추가 횟수는 임시 Firestore에 넣습니다. 실제 결제를 승인하지 않습니다.

성공 시 `PASS`, 건수, 시간과 함께 종료 코드 0을 반환합니다. `engineMs`는 엔진 내부 처리 시간이고 `wallMs`는 브라우저에서 동의한 후 결과가 표시되기까지의 시간입니다. 문서별 실행 모델과 초기 확인만 한 모델, 건너뛴 모델 수를 별도로 기록합니다.

## 다른 Windows 컴퓨터에서 준비하기

검증에 사용한 버전은 Node.js 26.15.1, Python 3.12.14, Java 25, Chrome입니다. 저장소 밖에서 아래 환경을 준비합니다. 기존 전용 환경을 쓰려면 먼저 `R56_PYTHON`, `R56_NODE`, `R56_ZIP`에 파일 경로를 지정할 수 있습니다. 원본 ZIP의 SHA-256은 실행 스크립트와 원본 모듈에서 확인합니다.

```powershell
$homeDir = Join-Path $env:USERPROFILE '.local/share/FactAIWrite'
$qa = Join-Path $homeDir 'r56-member-qa'
$admin = Join-Path $homeDir 'r56-member-admin'
$venv = Join-Path $homeDir 'r56-venv'
New-Item -ItemType Directory -Path $qa, $admin -Force | Out-Null
python -m venv $venv
$env:R56_PYTHON = Join-Path $venv 'Scripts/python.exe'
& $env:R56_PYTHON -m pip install --only-binary=:all: torch==2.15.0 numpy==2.5.5 fastapi==0.128.2 uvicorn==0.48.0 httpx==0.28.1 firebase-admin==7.8.0 google-cloud-firestore==2.34.3 pydantic==2.14.4
& $env:R56_PYTHON -m pip check
npm.cmd install --prefix $qa --ignore-scripts --omit=optional --no-audit --no-fund --save-exact firebase-tools@16.0.1 firebase@12.6.0 playwright@1.62.1
npm.cmd install --prefix $admin --ignore-scripts --omit=optional --no-audit --no-fund --save-exact firebase-admin@13.6.0 '@google-cloud/firestore@7.11.6'
$env:JAVA = (Get-Command java.exe).Source
$env:PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = Join-Path $env:ProgramFiles 'Google/Chrome/Application/chrome.exe'
$env:R56_ZIP = (Resolve-Path -LiteralPath "$env:USERPROFILE/Downloads/HWT_FULL_v5_r56.zip").Path
$info = Get-Content -Raw (Join-Path $qa 'node_modules/firebase-tools/lib/emulator/downloadableEmulatorInfo.json') | ConvertFrom-Json
$env:R56_FIRESTORE_JAR = Join-Path $qa $info.firestore.downloadPathRelativeToCacheDir
if (!(Test-Path -LiteralPath $env:R56_FIRESTORE_JAR)) {
    Invoke-WebRequest -Uri $info.firestore.remoteUrl -OutFile $env:R56_FIRESTORE_JAR
}
if ((Get-FileHash -LiteralPath $env:R56_FIRESTORE_JAR).Hash -ne $info.firestore.expectedChecksumSHA256) {
    throw 'Firestore emulator SHA-256 mismatch'
}
.\qa\run-r56-member.ps1 -Mode all
```

Java 25가 별도로 없을 때는 `Get-Command java.exe` 줄 대신 아래 명령으로 전용 디렉터리에 준비할 수 있습니다.

```powershell
& $env:R56_PYTHON -m pip install --target (Join-Path $qa 'java25') --only-binary=:all: jdk4py==25.0.5.1
$env:JAVA = Join-Path $qa 'java25/jdk4py/java-runtime/bin/java.exe'
```

추가 공개 표본은 위와 같이 준비된 환경에서 `$env:NODE_PATH = "$admin/node_modules;$qa/node_modules"`를 지정하고 UTF-8 JSON 문자열 배열을 표준 입력으로 `node qa/r56-member-smoke.mjs --texts`에 전달할 수 있습니다. 표본 본문과 인증 토큰은 결과 로그에 출력하지 않습니다.
