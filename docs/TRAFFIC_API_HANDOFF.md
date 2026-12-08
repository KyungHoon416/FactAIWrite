# 사용자 행동 통계 v1 · Claude 백엔드 인계

이번 프론트엔드는 회원·비회원별 유입 경로, 페이지 조회수, 버튼·링크 클릭 수를 다룬다. 관리자 화면은 서버에서 받은 기간 합계만 표시한다. 운영 DB나 통계 엔드포인트는 이 변경에 포함되지 않는다. 아래 세 가지를 구현하면 두 Hosting 사이트에서 별도 화면 수정 없이 연결된다.

## 1. 기능 활성화

기존 `GET /api/health` 응답에 `traffic_collection: true`, `traffic_version: 1`을 함께 추가한다. 저장, 집계, 동의 정책이 준비된 환경에서만 켠다. 수집 중단 시 `traffic_collection: false`를 반환한다. 사용자가 체크한 경우에만 브라우저가 통계를 전송한다. DNT 또는 Global Privacy Control을 켠 브라우저, 관리자 계정, 인증 상태를 확인할 수 없는 환경에서는 수집하지 않는다.

## 2. 사용자 사이트에서 이벤트 받기

`POST /api/traffic/events`는 JSON 한 건을 받는다. 아래는 클릭 예시다.

```json
{"version":1,"consent_version":1,"event_id":"0aa1f668-6835-4763-9ae0-5af955127e69","session_id":"65c58d01-0b2d-4250-9011-721b94b1af24","kind":"click","page":"editor","source":"naver","action":"review"}
```

| kind | 발생 시점 | action |
|---|---|---|
| session_start | 동의 후 최초 활동 또는 이전 집계 활동 후 30분 이상 지난 첫 활동 | 없음 |
| page_view | 동의 시 현재 화면, 새로고침, 이전 페이지 복원, SPA에서 다른 화면으로 이동 | 없음 |
| click | 버튼, 제출 버튼, 링크를 사용자가 활성화 | 아래 고정 식별자 |
| milestone | 현재 탭에서 편집 검토 또는 선택 적용 상태로 전환 | reviewed 또는 confirmed |

- 클라이언트는 회원 ID와 회원 여부를 보내지 않는다. 비회원은 Authorization 헤더가 없다. 회원은 같은 출처의 API에 Firebase ID 토큰을 Bearer로 보낸다. 서버가 검증한 시점의 계정 상태로 집계한다. 잘못된 토큰은 비회원으로 처리하지 않는다. 관리자·내부 테스트 계정 제외도 서버에서 처리한다. 본문, 토큰, 원문 URL은 로그에 남기지 않는다.
- 기존 사용자 사이트 Origin 및 크기 제한을 적용하고 UUID와 열거값을 검증한다. 알 수 없는 필드, 형태에 맞지 않는 action, 임의 문자열은 거부한다. 비인증 이벤트에 요청 제한을 둔다. 검증 실패와 거부 건은 정상 집계에서 제외한다.
- 이벤트 ID는 UUID v4다. 중복 요청은 카운터를 올리지 않고 성공 처리한다. 세션 시작은 같은 session_id에 한 번만 기록한다. 토큰 취득 및 네트워크 때문에 page_view가 session_start보다 먼저 도착할 수 있다. 수신 순서를 전제로 집계하지 않는다. 성공 또는 중복 승인 시 204를 권장한다.
- 유입 경로는 방문 세션의 시작 이벤트를 한 번 센다. 페이지 조회와 클릭은 각 이벤트 당시 로그인 상태로 센다. 비회원이 로그인해도 기존 방문을 회원 방문으로 바꾸지 않는다. 클릭 및 검토 단계는 분석 성공 횟수에 포함하지 않는다.
- 동의 버전 1 상태와 무작위 세션 UUID는 탭의 sessionStorage에만 유지한다. 철회하면 즉시 지우고 이후 요청을 중단한다. 브라우저가 저장을 차단하면 현재 문서 내에서만 유지된다. 이 범위에서는 영구 방문자 ID, 기기 간 순방문자, 회원가입 전환율을 만들지 않는다. 네트워크 실패 시 편집을 방해하지 않으며, 누락된 활동을 추정하지 않는다.
- 서버 수신 시각으로 KST 집계일을 정한다. 백엔드에서 중복 제거용 식별자의 보관 기간과 파기 작업, 익명 집계의 보관 기간을 정하고 정책에 게시한 뒤 수집을 켠다. 이용 화면에는 식별자를 반환하지 않는다.

### 허용값

page는 home, editor, result, about, help, models, error, login, signup, account, history, usage, pricing, billing, settings, privacy, support 중 하나다. source, analysis, guide 해시는 편집실 내부 위치로 처리한다. 동의한 후 실제 새로고침은 1조회다. 같은 화면의 단순 재렌더링은 조회가 아니다.

source는 google, naver, daum, instagram, facebook, kakao, youtube, bing, newsletter, paid_campaign, email, other_campaign, other_referral, direct_or_unknown 중 하나다. 유료·이메일 UTM 매체, 알려진 UTM 출처, 외부 리퍼러 도메인 순으로 분류한다. 출처를 확인할 수 없으면 직접 방문과 합쳐 표시한다. URL·검색어·캠페인 원문은 전송하지 않는다.

클릭 action은 다음 고정 그룹에서만 받는다. DOM 순서, 사용자 문서 제목, 요소 ID 원문을 자유 입력으로 받지 않는다.

- 편집·양식 컨트롤: review, accept, clear, example, generation-example, pick, copy, save-history, share-stats, all, none, restore-original, jump-suggestions, auth-submit, change-password-submit, confirm-save, confirm-rename, confirm-delete, confirm-real-logout, confirm-real-logout-all, rename-document, reopen-document, download-document.
- 명명된 동작: open_document, locate_edit, locate_term, sign_out, sign_out_all, rename_document, rename_account, delete, view, close_account, download_text, reopen_editor, clear_search, cancel, refresh, reconnect, retry, more_documents, save_settings, submit_ticket, submit_deletion, close_dialog, save_name, confirm_close_account, send_feedback, revoke_consent, give_consent, manage_consent.
- 이동 링크: `open_` 뒤에 허용된 page 또는 source, analysis, guide가 붙는다. 이외에는 other_link, other_submit, other_button으로 묶는다.

## 3. 관리자에게 기간 합계 제공

`GET /api/admin/traffic?days=7` 또는 `days=30`. 기존 관리자 Bearer 인증과 서버 권한 검사를 사용하고 비로그인은 401, 비관리자는 403으로 거부한다. 관리자 Hosting의 기존 동일 출처 API 경로를 사용한다. 응답은 `Cache-Control: no-store`로 제공한다.

```json
{"version":1,
 "sources":[{"source":"naver","guest":3,"member":1}],
 "pages":[{"page":"editor","guest":6,"member":4}],
 "clicks":[{"page":"editor","action":"review","guest":3,"member":2}]}
```

오늘을 포함한 KST 달력일 기준으로 최근 N일을 집계한다. sources는 session_start, pages는 page_view, clicks는 click을 센다. 각 키 조합은 한 줄이어야 하며 수치는 음수가 아닌 정수다. 세 배열에는 기간 전체를 반환한다. 상위 N개로 자르면 대시보드 합계도 작아진다. 정상적으로 조회했지만 해당 기간에 데이터가 없으면 빈 배열 세 개를 반환한다. 장애·미연결을 빈 배열로 응답하지 않는다. 세션 수와 클릭 수는 고유 사용자 수가 아니다.

## 인수 확인

1. 토큰 없이 동의하고 한 화면을 열어 1세션·1조회를 확인한다. 새로고침하면 같은 세션에서 조회만 증가한다.
2. 같은 탭에서 로그인한 뒤 버튼을 눌러 비회원 세션과 회원 클릭이 각각 유지되는지 확인한다. 만료 토큰·관리자 토큰을 비회원 건수로 더하지 않는다.
3. 같은 event_id 재전송, 잘못된 action, 허용하지 않은 필드를 점검한다. 세션 이벤트의 순서를 바꿔도 집계가 같아야 한다.
4. 동의 철회·추적 거부·관리자 접근 제어·KST 자정 경계와 7일/30일 합계를 확인한다.
5. 두 Hosting 사이트에서 실 API를 연결한 뒤 실제 테스트 계정으로 요청과 관리자 합계를 대조한다. 프론트 모의 테스트만으로 이 단계를 대체할 수 없다.

## 프론트 검증 범위

`node --test qa/admin_traffic.test.cjs qa/editor-api.test.cjs`의 37개 테스트와 회원 화면, SEO 회귀 검사를 통과했다. `qa/traffic_browser_smoke.py`는 Chromium에서 동의, 비회원 페이지 이동, 회원 버튼 클릭, 새로고침, 철회까지 실제 DOM으로 확인한다. 먼저 `node scripts/build_user_seo.cjs`로 페이지를 생성한다. `qa/admin_operations_smoke.py`는 회원·비회원 열, 상세 표, 집계 0건, 잘못된 응답, 연결 대기를 확인한다. 두 브라우저 검사는 로컬 모의 API로 수행했으며 운영 DB에 이벤트를 기록하지 않았다.
