# macOS에서 회원 편집기 실행하기

저장소 루트에서 실행합니다. Python 3.12, Node.js와 npm, Java 25, Chrome이 필요합니다. 아래는 저장소의 Windows용 의존성 버전을 macOS용으로 옮긴 예시입니다. 새 컴퓨터의 CPU와 운영체제에서 설치 가능 여부는 확인해야 합니다. 각 단계에서 오류가 나면 다음 단계로 넘어가기 전에 원인을 확인하세요.

## 1. 경로 설정

새 터미널을 열 때마다 실행합니다.

```sh
base="$HOME/.local/share/FactAIWrite"
qa="$base/r56-member-qa"
admin="$base/r56-member-admin"
export R56_ZIP="$HOME/Downloads/HWT_FULL_v5_r56.zip"
export R56_CASES="$PWD/docs/r56-phase10"
export R56_PYTHON="$base/r56-venv/bin/python"
export NODE_PATH="$admin/node_modules:$qa/node_modules"
export JAVA="$(command -v java)"
export PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
export PYTHONDONTWRITEBYTECODE=1
export R56_FIRESTORE_JAR="$qa/firestore-emulator.jar"
node -v
python3.12 --version
"$JAVA" -version
ls "$R56_ZIP" "$R56_CASES/original.json" "$PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH"
```

## 2. 처음 설정할 때만

기존 전용 환경이 있으면 그대로 사용하세요. 외부 의존성은 저장소 밖에 설치합니다.

```sh
mkdir -p "$qa" "$admin"
python3.12 -m venv "$base/r56-venv"
"$R56_PYTHON" -m pip install --only-binary=:all: torch==2.15.0 numpy==2.5.5 fastapi==0.128.2 uvicorn==0.48.0 httpx==0.28.1 firebase-admin==7.8.0 google-cloud-firestore==2.34.3 pydantic==2.14.4
"$R56_PYTHON" -m pip check
npm install --prefix "$qa" --ignore-scripts --omit=optional --no-audit --no-fund --save-exact firebase-tools@16.0.1 firebase@12.6.0 playwright@1.62.1
npm install --prefix "$admin" --ignore-scripts --omit=optional --no-audit --no-fund --save-exact firebase-admin@13.6.0 @google-cloud/firestore@7.11.6
info="$qa/node_modules/firebase-tools/lib/emulator/downloadableEmulatorInfo.json"
url="$(node -p 'require(process.argv[1]).firestore.remoteUrl' "$info")"
digest="$(node -p 'require(process.argv[1]).firestore.expectedChecksumSHA256' "$info")"
curl -fL "$url" -o "$R56_FIRESTORE_JAR" && printf '%s  %s\n' "$digest" "$R56_FIRESTORE_JAR" | shasum -a 256 -c -
```

마지막 줄에서 OK를 확인한 후 진행합니다.

## 3. 편집기 및 자동 검사

```sh
R56_PORT=8057 node qa/r56-member-smoke.mjs --serve
```

http://127.0.0.1:8057/#editor 에서 임시 계정으로 가입합니다. 서버를 Ctrl+C로 종료한 뒤 아래 명령을 차례로 실행합니다. 자동 검사는 임시 서버를 별도로 띄웁니다.

```sh
R56_PLATFORM_QA=1 NODE_OPTIONS=--import=./scripts/r56-platform.mjs node --test --test-concurrency=1 qa/r56-parallel.test.mjs qa/r56-proofreading.test.mjs
node --test --test-concurrency=1 qa/r56-member.test.mjs qa/r56-usage.test.mjs qa/r56-service.test.mjs qa/r56-pool.test.mjs
node qa/r56-member-smoke.mjs --selection
node qa/r56-member-smoke.mjs --compare < "$R56_CASES/original.json"
node qa/r56-member-smoke.mjs --texts < "$R56_CASES/all.json"
```
