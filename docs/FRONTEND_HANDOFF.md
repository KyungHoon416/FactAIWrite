# 사용자 프론트 개발·배포 인계

이 브랜치의 사용자 편집기는 파일 읽기, 기본 교정, 선택 적용 및 새 이력 보관을 현재 브라우저 탭 메모리에서 처리한다. 서버 AI를 호출하지 않으며 회원도 새 문서를 계정에 올릴 수 없다. 기존 계정 문서는 별도 보관함에서 조회·내려받기·삭제할 수 있다. 계정 인증과 선택적 방문 통계는 기존 API를 사용하며 편집기 본문·결과·파일·보호 표현을 보내지 않는다. 서버 API 자체나 이전 배포본은 이 프론트 변경으로 비활성화되지 않는다.

검토 전용 PR이다. 운영 정보와 정책 문서가 미확정인 동안 병합·배포·수집 활성화를 하지 않는다.

## 로컬 실행과 검사

저장소 루트에서 기존 가상환경을 사용한다. 새 환경은 Python 3.11 가상환경을 생성하고 web_starter/requirements-lock.txt를 설치한다. 프론트는 별도 번들 빌드 없이 정적 파일로 제공된다.

```sh
.venv/bin/python -m uvicorn web_starter.app:app --host 127.0.0.1 --port 8765 --no-access-log
node --test qa/editor-api.test.cjs
node qa/member_ui_smoke.cjs
.venv/bin/python qa/private_document_smoke.py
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
