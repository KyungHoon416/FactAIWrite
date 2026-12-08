# FactAIwrite 관리자 사이트

사용자 홈페이지와 분리된 관리자 화면이다. 관리자 로그인 뒤 대시보드, 회원 검색·비밀번호 재설정, 정책·설정, 유입·전환, 매출 현황을 제공한다. 각 메뉴의 서버 연결 상태는 아래 표를 따른다. 별도 URL은 접근 권한 검사를 대체하지 않으며, 모든 관리자 API는 서버에서 `role=admin` custom claim을 확인한다. 자세한 내용은 `docs/13_FIREBASE_ARCHITECTURE.md`.

- 사용자: https://factaiwrite.web.app
- 관리자: https://factaiwrite-admin.web.app
- 배포 파일: `admin_starter/static/`만
- 전용 설정: `firebase.admin.json`

```sh
firebase deploy --only hosting --config firebase.admin.json --project factaiwrite
```

이 명령은 관리자 사이트만 배포한다. 사용자 사이트 설정은 기존 `firebase.json`에 유지한다. `/api/**`는 Cloud Run `hwt-api`로 연결된다. 관리자 권한 부여: `scripts/set_role.py --project factaiwrite --id <아이디> --role admin`.

## 운영 화면과 백엔드 연결 지점

회원 검색·재설정은 기존 관리자 API를 사용한다. 기존 비밀번호와 해시는 관리자에게 반환하지 않는다. 관리자 화면은 검색 제외 상태를 유지한다. 공유용 Open Graph 태그는 사용자 사이트에만 적용한다.

아래는 클로드 백엔드 작업에 전달할 **제안 계약**이다. 모든 관리자 경로에서 서버가 Firebase 관리자 토큰을 검증해야 한다.

| 경로 | 본문 또는 응답 |
|---|---|
| GET /api/admin/policies | policies 배열. 각 문서에 id, kind, title, body. kind는 개인정보방침, 이용약관, 기타 설정 중 하나 |
| POST /api/admin/policies, PUT 또는 DELETE /api/admin/policies/{id} | 생성·수정은 kind, title, body. 변경 사유 추적, 버전 관리, 사용자 사이트 게시 절차는 서버 연동 시 결정. 목록 API가 404/405이면 로그인한 탭에서만 초안 CRUD |
| GET /api/admin/traffic?days=7 또는 30 | sessions, guest_clicks, member_clicks, events 배열(action, guest, member), sources 배열(source, sessions). 세션은 순방문자 수와 다름. 단계별 클릭은 이벤트 횟수 |
| GET /api/admin/revenue?days=7 또는 30 | currency=KRW, approved, refunded, net. PG사 비밀키·웹훅 서명·중복 제거·환불 대사는 서버 책임 |
| POST /api/traffic/events | 익명 탭 세션 session, action, route, source, stage. 방문·화면 이동·버튼 클릭·분석 완료·수정 확정 이벤트. 개인 식별자와 문서 내용 없음. 집계 서버는 허용값, 요청 한도, 보관 기간을 적용해야 함 |

서버가 실제 수집을 지원할 때만 health 응답에 traffic_collection=true를 추가한다. 사용자 푸터에서 해당 탭에 대한 통계 제공을 선택하면 전송을 시작하고 해제하면 중단한다. 미동의 방문은 수치에 포함되지 않는다. 로그인 전후 구분은 클라이언트 지표이며 감사·인증·과금 근거로 쓰지 않는다. 주요 편집 버튼은 개별 구분하고 등록되지 않은 버튼은 해당 화면에 보이는 컨트롤의 순번으로 구분한다. 순번은 레이아웃과 목록 길이에 따라 바뀌므로 장기간 비교할 주요 버튼에는 고정 이벤트 이름을 등록한다.

### 회원 목록 필드

운영 테이블은 아이디, 이름, 상태, 결제 상태, 관리자 이용권, 누적 분석 횟수와 관리 동작을 제공한다. 현재 목록의 plan_code는 users 문서에 관리자가 지정한 기본 플랜이다. 구독이 있는 회원의 최종 적용 플랜은 이 값과 다를 수 있다. 이용권 변경은 기존 POST /api/admin/accounts/{uid}/plan에 plan_code와 reason을 보내고 목록을 다시 읽는다. PG 승인이나 환불을 생성하지 않는다.

백엔드 요청: 관리자 목록의 각 행에 payment_status(현재 유효 결제 기준 paid/unpaid/refunded/partial_refund)와 total_review_count(회원 생애 완료한 분석 수, 단순 적용·실패·중복 제외)를 추가한다. 결제·사용량 필드 미제공 시 각각 미확인·미집계로 표시한다. 무료 플랜이나 관리자 부여 이용권에서 결제 여부를 추론하지 않는다.
