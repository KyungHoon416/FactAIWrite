# FactAIWrite · R56 10차 인수인계

**[개발 요청 프롬프트](PROMPT.txt)** 전체를 새 컴퓨터의 Codex에 붙여넣으세요. 모든 명령은 저장소 루트에서 실행합니다. [1~9차 체크리스트](../../R56_CHECKLIST.md)에서 차수별 기록을 확인할 수 있습니다. [9차 원문·추천안 비교](comparison/index.html)는 서버 없이 브라우저에서 열립니다.

## 1. 다른 컴퓨터에서 시작

1. 브랜치를 받으면 `docs/r56-phase10/`에 비교 화면과 표본이 함께 들어옵니다. 별도 인수인계 ZIP은 필요하지 않습니다.
2. 원본 `HWT_FULL_v5_r56.zip`을 따로 복사해 다운로드 폴더에 압축 상태로 둡니다. Git과 이 자료에는 엔진 ZIP, 가중치, 계정 또는 실행 환경이 포함되지 않습니다.
3. GitHub 저장소 접근이 가능한 계정으로 아래 두 방법 중 하나를 사용하세요. 미커밋 작업이 있으면 먼저 보존하고 강제 초기화하지 마세요.

처음 받는 컴퓨터
```sh
git clone --branch codex/r56-parallel-editor https://github.com/KyungHoon416/FactAIWrite.git
cd FactAIWrite
```

기존 저장소의 루트
```sh
git status -sb
git fetch origin
git switch codex/r56-parallel-editor
git pull --ff-only origin codex/r56-parallel-editor
```

공통 확인
```sh
git branch --show-current
git log -1 --oneline
git merge-base --is-ancestor a7b173c HEAD
```
마지막 명령의 종료 코드가 0이면 9차 커밋이 포함돼 있습니다. [기준 커밋](https://github.com/KyungHoon416/FactAIWrite/commit/a7b173c4af3c66fd6319e158d9e072a0f21f1b2e) 이후 변경이 있으면 그대로 유지하고 비교에 사용한 HEAD를 기록합니다.

## 2. 완료 범위와 미완료 범위

| 항목 | 9차 상태 |
|---|---|
| R56 병렬 실행 | 핵심 작업자 3개와 신경망 작업자 4개를 한 묶음으로 구성하고 2묶음 준비. 문서별 실제 실행 모델과 준비 검사만 한 모델을 구분 |
| 회원 편집기 | 로컬 가입·세션·동의·실행·사용량 처리, 문장과 문단 선택, 대안 전환, 적용과 복사 연결 |
| 교정 | 맞춤법·띄어쓰기·문체 후보를 결합하고 보호어, 범위, 문단별 선택 조합 검사 |
| 9차 개선 | 독립 문단의 두 적용 순서 재검사, 의미 불일치 경고, 주어 혼동과 불필요한 축약 방지 |
| 미완료 | 기존 자기소개서와 논문에서 전체 의미 판정 충돌 2건. 검토용 안이 포함된 12/12이므로 의미 보존이 모두 확정된 수치는 아님 |
| 미완료 | 신규 표본 기준 표현 5건 미반영. 새 문단의 구조 재작성과 일반화, 자연스러움 평가 필요 |
| 미검증 | 운영 환경의 부하·복구·실사용 성능. 9차는 로컬 브랜치 검증만 진행 |

아래는 코드 기준 커밋 `a7b173c`에서 기록한 9차 로컬 결과입니다. 구조 변경은 문서별 단일 추천안만 집계합니다. 직접 선택과 자동 반영은 구분합니다.

| 500자 원문 | 기존 구조 변경 | 신규 구조 변경 | 기존 자동 일치 | 신규 자동 일치 |
|---|---:|---:|---:|---:|
| 자기소개서 | 3/3 | 1/3 | 3/3 | 2/3 |
| 사업계획서 | 3/3 | 1/3 | 3/3 | 1/3 |
| 논문 | 3/3 | 2/3 | 2/3 | 2/3 |
| 일반 문서 | 3/3 | 0/3 | 3/3 | 2/3 |
| 합계 | 12/12 | 4/12 | 11/12 | 7/12 |

기존 논문의 ‘안았다 → 않았다’는 뜻 확인 후 직접 선택한 1건입니다. 신규 미반영 5건에는 문체 제안도 포함됩니다. 표본 8건의 숫자와 주요 표현 45개가 유지됐지만 전체 의미와 자연스러움은 별도 판정해야 합니다.

- 엔진·병렬 174건, 회원 서비스 27건 통과. 실패 0건.
- 회원 편집기 원문 8건과 대조문 8건의 요청 16건 성공. 대조문 8건 모두 변경 없음. 기존 4종의 추천안·대안 선택 조합 92개 확인.
- `original.json`과 `fresh.json`은 각 4종의 원문·기대값·3개 교정 기준입니다. `all.json`은 원문과 대조문을 번갈아 배치한 입력 16개입니다. `baseline.json`은 각 원문의 9차 추천안과 직접 선택 후보를 포함합니다. 기대값과 기준 결과를 엔진에 넘기지 마세요.

## 3. 로컬 실행

Windows는 저장소의 [다른 Windows 컴퓨터에서 준비하기](../../qa/r56-member-README.md#다른-windows-컴퓨터에서-준비하기)를 먼저 따라 Python 전용 환경과 Node 의존성, Java, Chrome, Firestore 에뮬레이터를 준비합니다. 아래는 준비 후 저장소 루트에서 실행합니다. PowerShell의 파이프가 한글을 깨뜨리지 않도록 JSON은 Node에서 직접 읽습니다.

```powershell
$env:R56_ZIP = "$HOME/Downloads/HWT_FULL_v5_r56.zip"
$env:R56_PORT = '8057'
.\qa\run-r56-member.ps1 -Mode serve
```

화면은 http://127.0.0.1:8057/#editor 에서 확인합니다. 포트가 사용 중이면 R56_PORT를 바꾸고 터미널에 표시된 주소를 사용합니다. 운영 계정 대신 example.test 도메인의 테스트 이메일을 사용합니다. 종료는 Ctrl+C입니다. PowerShell에서 회귀 검사는 아래 명령을 사용합니다.

```powershell
.\qa\run-r56-member.ps1 -Mode engine
.\qa\run-r56-member.ps1 -Mode modules
.\qa\run-r56-member.ps1 -Mode selection
```

macOS는 [macOS 준비와 실행](MAC.md)을 참고합니다. 두 운영체제 모두 회원 화면을 검증할 때는 회원 게이트웨이를 실행해야 합니다.

## 4. 9차 표본 재실행

Windows에서는 README의 환경 준비를 마친 PowerShell에서 아래 변수를 설정합니다. 새 창에서는 JAVA, R56_FIRESTORE_JAR, PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH도 README에 맞춰 다시 지정합니다.

```powershell
$env:R56_CASES = (Resolve-Path -LiteralPath "./docs/r56-phase10").Path
$env:R56_ZIP = "$HOME/Downloads/HWT_FULL_v5_r56.zip"
$env:R56_PYTHON = "$HOME/.local/share/FactAIWrite/r56-venv/Scripts/python.exe"
$env:NODE_PATH = "$HOME/.local/share/FactAIWrite/r56-member-admin/node_modules;$HOME/.local/share/FactAIWrite/r56-member-qa/node_modules"
```

macOS와 PowerShell 공통으로 아래 명령을 하나씩 실행합니다. 입력을 받는 회원 시험은 각각 자체 로컬 서버를 띄우고 종료합니다.

```sh
node -e "const fs=require('node:fs'); require('node:child_process').execFileSync(process.execPath,['qa/r56-member-smoke.mjs','--compare'],{input:fs.readFileSync(process.env.R56_CASES+'/original.json'),stdio:['pipe','inherit','inherit']})"
node -e "const fs=require('node:fs'); require('node:child_process').execFileSync(process.execPath,['qa/r56-member-smoke.mjs','--texts'],{input:fs.readFileSync(process.env.R56_CASES+'/all.json'),stdio:['pipe','inherit','inherit']})"
```

`--compare`는 각 문서에 문단안이 있고 기준 표현을 모두 재현해야 통과합니다. `--texts`는 요청과 편집기 동작을 검증합니다. 신규 표본의 교정 적중률은 fresh.json의 edits와 실제 미리보기를 별도로 대조하세요. 9차 결과 HTML과 baseline.json은 이 명령으로 자동 생성되지 않습니다. 신규 4종을 그대로 --compare에 넣으면 9차에서는 미반영 표현으로 실패할 수 있습니다.
