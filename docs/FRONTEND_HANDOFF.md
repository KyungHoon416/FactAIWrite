# 사용자 프론트 개발·배포 인계

서비스 이름은 FactAIwrite이고 문장 분석은 서버의 HWT Engine이 담당한다. 이번 릴리스는 기존 회원 편집실과 동의 기반 보관 기능을 유지한다. 첫 진입 화면을 랜딩으로 바꾸고 편집실 안에서 변경 위치 탐색·확정 결과·복원·실행 정보를 연결한다. 모델별 호출 수와 파라미터가 필요하면 FRONTEND_API_REQUIREMENTS.md의 백엔드 요청부터 확정해야 한다.

## 로컬 실행과 검사

저장소 루트에서 기존 가상환경을 사용한다. 새 환경은 Python 3.11 가상환경을 생성하고 web_starter/requirements-lock.txt를 설치한다. 프론트는 별도 번들 빌드 없이 정적 파일로 제공된다.

```sh
.venv/bin/python -m uvicorn web_starter.app:app --host 127.0.0.1 --port 8765 --no-access-log
node --test qa/editor-api.test.cjs
node qa/member_ui_smoke.cjs
.venv/bin/python -m unittest discover -s qa
```

브라우저 및 회원 모의 검사의 실행 환경·옵션·결과는 FRONTEND_TEST_REPORT.md에 기록한다. 실 Firebase 계정에 대한 삭제·동의 철회·결제 검증에는 별도 테스트 계정이 필요하다.

## 게시

Firebase 프로젝트 factaiwrite의 기본 설정으로 사용자 Hosting만 배포한다. Cloud Run 재배포, Firestore 규칙 변경, 관리자 Hosting 배포는 이번 작업에 포함하지 않는다.

```sh
firebase deploy --only hosting --config firebase.json --project factaiwrite
```

배포 후 홈페이지 HTML, CSS/JS가 검증한 커밋과 일치하는지 확인하고, 공개 페이지 및 비회원 합성 예문의 분석·선택 적용을 확인한다. 롤백은 Firebase Hosting의 사용자 사이트 릴리스 기록을 사용한다. 관리자 운영 화면은 후속 개발이다.

```sh
HWT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" .venv/bin/python qa/user_hosting_smoke.py --revision HEAD
```

이 검사는 커밋에 포함된 사용자 정적 파일을 운영 응답과 대조하고, 실제 Firebase 로그인 폼을 열며, 계정에 로그인하지 않고 합성 예문 하나만 분석·적용한다.

## 문서

- FRONTEND_ARCHITECTURE.md — 시스템·페이지·컴포넌트·데이터·시퀀스·상태 도식
- UI_UX_SPECIFICATION.md, DESIGN_SYSTEM.md — 화면 상태, 상호작용, 반응형·접근성
- FRONTEND_COMPONENT_MAP.md, FRONTEND_API_REQUIREMENTS.md — 코드 책임과 서버 계약
- FRONTEND_TEST_REPORT.md — 실행 검증 및 한계

## 사용자 화면 메타태그

홈, 문서 편집실, 서비스 소개, 이용 안내는 색인 대상으로 사이트맵에 포함된다. 공개 주소는 각각 `/`, `/pages/editor/`, `/pages/about/`, `/pages/help/`다. 로그인, 회원가입, 계정, 문서 보관함, 편집 결과, 동의 관리 등 나머지 화면은 초기 HTML부터 `noindex,nofollow`를 선언한다. 메타태그에는 정해진 설명만 들어가며 회원 정보나 편집 중인 문장을 사용하지 않는다. 접근 권한은 기존 서버 인증이 담당한다.

자기소개서·업무·학술·일반 문서는 같은 편집실의 유형 선택 항목이다. 경력기술서, 지원동기, 입사 후 포부, 이용약관에는 독립 사용자 화면이 없어 별도 주소를 만들지 않았다. 기존 해시 링크는 계속 열 수 있다. 검색 및 공유에는 사이트맵의 공개 주소를 사용한다.

Hosting은 배포 전에 `node scripts/build_user_seo.cjs`를 실행한다. 이 명령은 공통 HTML과 페이지 정의로 각 화면의 초기 HTML, 사이트맵과 robots.txt를 생성한다. 로컬에서 직접 주소를 시험할 때도 먼저 같은 명령을 실행한다. 발급받은 검색엔진 소유 확인 값은 배포 환경의 `GOOGLE_SITE_VERIFICATION`, `NAVER_SITE_VERIFICATION`에 설정하면 홈에만 들어간다. 인증을 유지하려면 이후 배포에도 같은 값을 제공한다.

```sh
.venv/bin/python -m unittest qa.test_user_seo
```
