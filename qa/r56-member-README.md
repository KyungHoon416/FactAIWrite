# 회원 교정과 R56 로컬 실행

저장소 루트에서 PowerShell을 열고 아래 명령을 실행합니다. 이 PC에서는 필요한 실행 환경을 저장소 밖에 준비했습니다.

```powershell
.\qa\run-r56-member.ps1 -Mode serve
```

터미널에 표시된 `http://127.0.0.1:<포트>/#editor`를 엽니다. 테스트용 아이디와 비밀번호로 가입하고 이메일은 `example.test` 도메인을 사용하세요. 문서를 입력해 **기본 교정 → 동의하고 교정**을 선택하면 실제 R56이 실행됩니다. 창을 열어 둔 상태에서 같은 주소의 다른 탭으로 동시 요청을 확인할 수 있습니다. 작업이 끝나면 터미널에서 **Ctrl+C**로 종료합니다.

- `serve`는 매번 임시 Firebase Auth·Firestore 에뮬레이터와 로컬 FastAPI, Node 게이트웨이를 시작합니다. 임시 회원에게 기본 교정 20회가 제공됩니다. 종료 시 시험 계정과 잔액도 사라집니다.
- 실제 계정, 결제 승인, 운영 키가 필요하지 않습니다. 실사용 문서와 계정 비밀번호는 입력하지 마세요. 이 명령은 배포나 서버 공개를 수행하지 않습니다.
- **게이트웨이에서 출력한 주소**로 접속해야 합니다. 원래의 `uvicorn` 서버만 실행하면 회원용 R56 경로가 없습니다. 기존 `scripts/r56-local.mjs`는 비회원 전용 데모입니다.
- 포트를 고정하려면 실행 전 PowerShell에서 `$env:R56_PORT = '8057'`을 설정합니다. 이때 주소는 `http://127.0.0.1:8057/#editor`입니다. 같은 포트의 `/pages/editor/` 북마크도 로컬 회원 편집기로 연결됩니다. 포트를 따로 지정하지 않으면 사용 가능한 포트를 자동으로 선택합니다.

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

### 문서 유형과 교정 후보 선택

| 회원 화면에서 선택하거나 불러온 유형 | R56 요청값 |
|---|---|
| 일반 문서, 블로그 | `general` |
| 이력서, 기존 자기소개서 유형 | `resume` |
| 업무 문서 | `business` |
| 논문, 불러온 학술 문서 | `academic` |

R56 회원 화면에서는 **논문**을 메뉴에서 직접 선택할 수 있습니다. 직접 입력과 파일 읽기 모두 유니코드 코드 포인트 1,000자까지 허용합니다.

1. **문장 교정**에서 맞춤법·띄어쓰기·문체 제안을 하나씩 켜거나 끕니다. 키보드로는 스페이스 또는 Enter를 누릅니다.
2. R56이 검증한 별도 문단안이 있으면 **문단 재작성**에서 원문과 제안을 비교합니다. 추가 문단안 없이 문장 제안만 있으면 **문단별 비교**에서 기본 교정을 문단별로 고릅니다. 두 보기의 선택 상태는 따로 유지됩니다.
3. 회원 화면의 **문단 재작성**에서 검증된 대안이 있을 때만 추천안과 대안을 고르는 메뉴가 나타납니다. 안별로 문단 선택을 기억합니다. ‘측정값의 차이가 크지 안았다.’처럼 뜻을 확인할 표현은 기본으로 원문을 유지합니다. 직접 선택한 표현은 모든 안에 공통으로 반영됩니다.
4. **선택 적용**으로 현재 미리보기를 확정하고 **복사하기**로 복사합니다. 모드 전환·선택·되돌리기·적용·복사에는 교정 요청이나 추가 차감이 없습니다. 문서 이력은 저장하지 않습니다.

여러 문단에 기본 교정이 한 건 이상 있는 초안에서 세 문장 이상의 문단을 추가로 검사합니다. 한 문단에 보호 문구가 있으면 건너뜁니다. 직접 확인할 부정 표현이 있으면 해당 문장을 제외하고 나머지 서술을 검사합니다. 문단별로 기본 교정, 어순 조정, 문장 연결 등의 구분을 표시합니다.

5차에서는 자기소개서의 행동과 결과, 사업계획서의 짧은 계획과 설명, 논문의 방법과 관측 결과 구분, 일반 문서의 짧은 호흡을 고려해 순위를 정합니다. `rewrite.alternatives`에는 추가 검증을 통과한 독립적인 문서안이 최대 두 개 들어갑니다. 각 안은 기본 교정을 포함하며 모든 문단 선택 조합을 자체 검사합니다. `--compare`의 `linked`는 추천안의 문장 연결 수, `alternatives`는 별도 대안 수, `combinations`는 추천안과 대안에서 각각 확인한 문단 선택 조합 수의 합입니다.

R56의 `sem10`은 ‘했습니다’와 ‘했고’의 과거형을 다르게 집계합니다. 이 차이만 감지된 경우에는 원문과 정확히 대조한 어미 변환, 동일한 시제의 뒤 문장, 다른 네 의미 모델의 양방향 일치, 기존 점수 검사를 요구합니다. 이때 문단에 시점과 순서 확인 안내가 표시됩니다. 서로 다른 문단의 단순 쉼표 추가와 내용 변경은 각각 검증하고 문서 전체의 순서·수치·보호어와 역변환을 확인합니다.

6차에서는 R56의 두 디코더가 같은 순서와 어미를 출력할 때 목적과 행동을 분리하는 안을 만듭니다. 시간·장소 이동은 원문의 조사와 단어를 보존합니다. 인접 문장은 같은 문단 안에서 최대 180자까지 포함합니다. 문장 이동에 따른 검증은 다음 기준을 따릅니다.

- 목적과 행동을 분리할 때 ‘위해서였습니다’의 ‘해서’ 때문에 의미 검사에 인과·조건 순서 경고가 생길 수 있습니다. 원문에 별도 인과 표현이 없고 원래 목적과 행동이 정확히 복원되며 양방향 모델 판정이 일치할 때만 이 경고를 해소합니다.
- 주제 앞에 시점이나 장소를 배치할 때 다른 문단에 있는 ‘되어’ 등의 영향으로 같은 경고가 발생할 수 있습니다. 변경한 각 문단에서 해당 표지와 순서 경고가 없고 전체 문서의 모델 판정이 일치해야 합니다.
- ‘문단 재작성’에서 추천안과 대안을 직접 비교합니다. 검증을 통과한 기본 교정과 같은 위치를 다시 고치는 안은 제외합니다. 모든 문장을 새로 쓰는 기능은 지원하지 않습니다.

응답의 `audit56`에는 원본 엔진의 `rows`, `preview`, `alternative`, `previewIds`, `warnings56`, `generated56`, `detected56`을 보존합니다. 이 진단 자료의 미리보기에는 보류된 후보가 들어갈 수 있습니다. 편집기는 검증을 통과한 `edits`와 `rewrite`를 사용하고 `choices`는 사용자가 선택했을 때만 반영합니다. 서비스는 사용량 확정 전에 보호어, 원문 범위, 문장 위치, 미리보기 재구성, 문단안의 기본 교정 포함 여부를 점검합니다. 줄 끝 공백과 이모지가 있는 문서는 원문 위치를 복원하고 다시 검사합니다.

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
| `selection` | 회원 경로 확인, PC·모바일의 문장·문단 전환, 원문 복원, 뜻 확인, 필터, 선택 적용 및 복사, 추가 차감 방지 |
| `hour` | 실제 시계로 시작 시점부터 60분 시점까지 1분 간격 61회 제출, 로그인 토큰 갱신과 문서별 실행·사용량 대조 |
| `isolation` | 다른 두 계정의 교정 분리, 검증기 누락 시 전송 차단, 시간 초과 및 장기 미완료 예약 복구 |
| `examples` | ZIP 검증 문서 33건을 로그인한 브라우저에서 처리하고 원본 필드 7개씩 대조 |
| `engine` | 병렬 실행·직렬 비교, 원본 상태와 편집기 검증 회귀 검사 |
| `all` | `modules`, `parallel`, `selection`, `isolation`, `examples`, `engine` 순서로 실행 |
| `session` | 2분 간격으로 41회 제출해 80분 동안 실제 토큰 갱신과 차감을 확인 |
| `idle` | 첫 교정 후 초기 토큰 만료 시각에서 2분이 지날 때까지 탭을 그대로 두고 다시 교정 |

`parallel`이 기본 모드입니다. `latency`, `hour`, `session`, `idle`은 단독으로 실행합니다. 시험 중 Chrome의 외부 요청은 차단합니다. 브라우저 복사는 사용자의 클립보드를 변경하지 않도록 쓰기 함수에 전달된 문자열을 대조합니다. 일반 회원 QA의 추가 횟수는 임시 Firestore에 넣습니다. 실제 결제를 승인하지 않습니다.

실행 환경을 준비한 뒤 `node qa/r56-member-smoke.mjs --selection` 또는 `node qa/r56-member-smoke.mjs --hour`로도 검사할 수 있습니다. `--selection`에서만 `R56_SCREENSHOTS`를 기존 폴더로 지정하면 합성 예문의 PC·모바일 비교 화면을 저장합니다.

이전 500자 표본을 비교하려면 `node qa/r56-member-smoke.mjs --compare`에 UTF-8 JSON 배열을 표준 입력으로 전달합니다. 각 항목은 `genre`(resume, business, academic, general 각 1건), `src`(500자), `clean`(기대 본문), `edits`(원문과 기대 표현으로 구성한 두 원소 배열 3개)를 갖습니다. 바꿀 원문은 문서에 한 번씩만 등장해야 합니다. 네 원문과 네 교정 완료본을 각각 검사합니다. 기대 표현은 브라우저 시험에서만 대조하며 교정 요청에 포함하지 않습니다. 재현용 [9차 합성 표본과 실행 명령](../docs/r56-phase10/START.md)은 저장소에 포함됩니다. 개인 문서와 추가 시험 결과는 저장소 밖에 둡니다.

네 원문에 모두 문단안이 있어야 통과합니다. 추가 문체 제안을 제외한 교정 결과와 직접 선택을 합쳐 `clean`과 문자 단위로 대조합니다. 모든 문단 선택 조합의 화면 표시와 적용 후 결과도 확인합니다. `basic`, `paragraph`, `manual`은 목표 12곳을 교정한 경로이며 `style`은 별도 문체 제안 수입니다.

`styledParagraphs`는 추천안에서 기본 교정과 쉼표 조정을 제외한 문체 제안이 하나 이상 있는 문단 수입니다. 한 번의 어순 조정도 한 문단으로 집계됩니다. `linked`는 인접 문장을 연결한 횟수입니다. 원문과 추천안, 대안에서 부정·시제·비교 방향·수량·행위 주체가 유지되는지 확인하고, 문체의 자연스러움은 문단 전체를 읽고 평가하세요.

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

추가 공개 표본은 위와 같이 준비된 환경에서 `$env:NODE_PATH = "$admin/node_modules;$qa/node_modules"`를 지정하고 UTF-8 JSON 배열을 표준 입력으로 `node qa/r56-member-smoke.mjs --texts`에 전달할 수 있습니다. 각 항목은 문자열(일반 문서) 또는 `{"text":"검사할 문장","genre":"resume"}` 형식입니다. 표본 본문과 인증 토큰은 결과 로그에 출력하지 않습니다.

문단 재작성안이 있는 경우 `--texts`는 제안이 있는 문단들을 한 번에 하나씩 켜거나 끄며 가능한 조합을 전부 검사합니다. 각 조합의 미리보기를 원문과 재작성안에서 해당 문단을 골라 합친 결과와 대조합니다. 문장이 분리되어도 단락 구분과 순서가 유지되어야 합니다. 제안이 있는 문단이 3개면 `PASS paragraph combinations 8`이 출력됩니다.

회원 선택 테스트의 `structural`은 추천안에서 문장을 연결·분리하거나 목적어를 주제로 바꾸거나 주어와 서술어를 재구성한 문단 수입니다. `includingAlternatives`는 별도 문서 대안까지 포함해 같은 문단을 한 번만 센 값입니다. 두 수를 더하지 않습니다. 각 대안은 따로 검증하므로 서로 다른 안의 변경을 한 문서에 동시에 적용할 수 있다는 뜻은 아닙니다.
