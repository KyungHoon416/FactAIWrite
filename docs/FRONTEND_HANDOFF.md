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
