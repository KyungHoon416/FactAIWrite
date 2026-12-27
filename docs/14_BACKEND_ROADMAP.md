# 백엔드 작업 로드맵 (45개)

작성일: 2026-12-07 (Asia/Seoul). 사용자 지시: `(추후)` 항목(20~27)은 보류, 결제·수익화는 DB 구조까지만. 상태 표기는 **완료**(배포·검증됨) / **부분**(구현했으나 남은 일 있음) / **대기**(미착수) / **결정 필요**(사용자 결정 없이는 진행 불가) / **보류**(추후).

## 2-1. HWT AI 엔진 정리 및 품질 개선

| # | 작업 | 상태 | 현재 결과와 다음 단계 |
|---|---|---|---|
| 1 | 원본 인수인계 ZIP 전수 검증 | 부분 | ZIP 파일 자체는 로컬에 없음. 압축 해제본을 `MANIFEST.sha256`(376개)으로 검증: 368개 일치, 누락 0, 불일치 8개는 모두 서비스 레이어 수정 파일(`web_starter/`, `qa/`, `WORK_START_PROMPT.md`). 엔진 파일 변경 없음. ZIP 원본을 받으면 ZIP 내부 해시와도 대조 |
| 2 | 기존 36개 모델 체크포인트 확인 | 부분 | `hwt_engine_v50/models`: 가중치 `.pt` 35개(합계 9.2MB) + `editorial_ranker.json` = 36개. 로드 가능 여부·메타데이터·대응 학습 결과 파일 대조는 다음 단계 |
| 3 | 신경망별 성능 비교 | 대기 | 기존 `QUALITY_RESULTS_V*`, `REGRESSION_RESULTS_V*`를 같은 기준(개발 기준문·자기소개서 세트)으로 재실행해 표로 정리 |
| 4 | 서비스 적용 가능 여부 판단 | 대기 | 3의 결과 + 지연시간·메모리(Cloud Run 2Gi) 기준으로 채택/보류 판정 |
| 5 | 의미 보존 검증 강화 | 대기 | 현재 수치·보호 표현·패치 검사. 부정어·주어·조건절 변화 검사 추가 후보 |
| 6 | 문맥 및 반복 표현 분석 개선 | 대기 | 문단 단위 반복 탐지, 동일 어미 연속 등 |
| 7 | 실제 문서 기반 품질 평가 | 결정 필요 | 평가용 문서 출처·권리 확보 필요. 개인 자기소개서(`private_reference`)는 사용 금지 |
| 8 | 독립적인 사람 평가 기준 | 결정 필요 | 평가자·루브릭·표본 수 결정 필요 |

## 2-2. 회원 및 데이터베이스

모두 `HWT_ACCOUNTS=firebase`일 때만 마운트된다. 호출자 본인의 데이터는 항상 검증된 ID 토큰의 uid로만 찾는다.

| # | 작업 | 상태 | 구현 (`web_starter/members.py`) |
|---|---|---|---|
| 9 | 회원별 문서 영구 저장 | 완료(API) | `users/{uid}/documents`. `document_storage` 동의 필수. 서버가 `/api/accept`를 다시 실행한 결과만 저장(변조된 선택은 422). 플랜별 개수 한도를 트랜잭션으로 확인 |
| 10 | 회원별 문서 CRUD API | 완료(API) | `POST/GET /api/documents`, `GET/PATCH/DELETE /api/documents/{id}`. PATCH는 `expected_version`으로 충돌(409) 감지. 화면 연결은 프론트 작업으로 남음 |
| 11 | 사용자별 분석 사용량 관리 | 완료 | 로그인 상태의 `/api/review`를 `usageReservations`(예약)→`users/{uid}/usage/{yyyy-mm}`(확정)로 집계. `Idempotency-Key`로 중복 집계 방지. 엔진 실패·`rolled_back`은 집계 안 함. `GET /api/usage` |
| 12 | 서버 측 무료 사용량 제한 | 완료(베타 중 해제) | 회원 플랜 한도(월 횟수·글자 수·1회 글자 수·신경망 제안) 적용 코드는 완료. **2026-12-07 결정: 베타 기간에는 비회원·회원 모두 무료·무제한**(`HWT_BETA_FREE=1`, 배포 기본값). 이때도 회원 사용량은 계속 집계되고 `/api/usage`가 `limits_enforced: false`를 알린다. 문서 저장 개수 한도는 베타 중에도 유지. 정식 전환 시 `HWT_BETA_FREE=0 ./deploy/cloudrun/deploy.sh`로 한도를 켜고, 비회원 한도 정책을 그때 정한다 |
| 13 | 요금제별 기능 권한 관리 | 완료 | `entitlements/{uid}`. 구독 > 관리자 지정 > free 순서로 서버가 계산. 신경망 제안(`generation`)·문서 개수·글자 수를 플랜으로 제한. 관리자 `POST /api/admin/accounts/{uid}/plan`(감사 기록) |
| 14 | 회원 탈퇴 및 개인정보 삭제 | 완료(API) | `DELETE /api/account` `{confirm:"회원 탈퇴"}` → 문서·사용량·예약·피드백·권한·구독 문서·회원 문서·Auth 계정 삭제. 자동 갱신 중인 구독이 있으면 409. 문의에서 회원번호와 아이디를 제거하고 `withdrawn`으로 표시. 미처리 문의의 제목·내용·회신 이메일은 처리 완료 시 삭제. 완료 문의는 접수 번호·유형·상태·일시만 유지. `consentEvents`와 `adminAuditLogs`는 기록으로 유지(본문 없음). 백업 만료 정책은 43에서 |
| 15 | 사용자 동의 이력 관리 | 완료(API) | `GET/POST /api/account/consents`. 목적: `document_storage`, `feedback_stats`. 정책 버전(`2026-12-07`)이 다르면 409. 철회하면 그 동의로 저장한 데이터 삭제. 모든 결정을 `consentEvents`에 추가만 |
| 16 | 사용자별 문체 설정 저장 | 완료(API) | `GET/PUT /api/account/preferences` (기본 문서 유형·구조 편집·신경망 제안·보호 표현 20개) |
| 17 | 사용자별 편집 피드백 관리 | 완료(API) | `POST /api/feedback`, `GET /api/feedback/summary`. `feedback_stats` 동의 필수. 규칙 id·출처·수락/거절·엔진 버전만 저장(문서 텍스트 없음, 규칙 id 형식 검증). 365일 TTL |
| 18 | 고객 문의 및 지원 API | 완료(API) | `POST/GET /api/support/tickets`(하루 5건), 관리자 `GET /api/admin/support/tickets`(회원·비회원·탈퇴 회원), `POST /api/admin/support/tickets/{id}`(상태 변경, 감사 기록). 회신은 이메일로 직접 진행. 비회원·탈퇴 회원 문의는 완료 후 다시 열 수 없음. |

## 2-3. 결제 및 수익화 — DB 구조까지만

| # | 작업 | 상태 | 내용 |
|---|---|---|---|
| 19 | 요금제 정책 확정 및 DB 반영 | 결정 필요 | `plans` 컬렉션과 서버 적용(13)은 완료. 가격·무료 한도는 아직 예시(`example: true`). 확정되면 `scripts/seed_plans.py`만 수정해 반영 |
| 20~27 | PG·결제·정기결제·구독 변경·해지·환불·내역·Webhook | 보류 | 아래 스키마만 준비. 서버 쓰기 API 없음 |

준비된 스키마 (클라이언트 쓰기 금지, 서버만 기록):

| 컬렉션 | 필드 | 상태 |
|---|---|---|
| `plans/{code}` | name, description, currency, prices{monthly, yearly}, limits{monthlyReviews, monthlyChars, maxCharsPerReview, maxDocuments, generation}, active, example, sortOrder, version | 사용 중 |
| `subscriptions/{uid}` | provider, providerCustomerId, providerSubscriptionId, planCode, cycle, status(active/past_due/canceled/expired), currentPeriodEnd, cancelAtPeriodEnd, lastEventAt, updatedAt | **권한 계산이 이미 읽음**(active/past_due + 기간 내면 그 플랜 적용). 탈퇴 시 이용 중이면 차단 |
| `billingEvents/{provider}_{eventId}` | uid, type, eventCreatedAt, status(received/processed/ignored/failed), receivedAt, processedAt | 인덱스(uid, receivedAt) 준비. Webhook 구현 시 문서 ID로 중복 처리 |
| `payments/{paymentId}` | uid, provider, providerPaymentId, planCode, cycle, amount, currency, status(paid/failed/canceled/refunded/partially_refunded), paidAt, canceledAt, createdAt, refundedAmount(부분·전체 환불 금액), refundedAt. 카드번호·인증정보 저장 금지 | 본인 읽기 규칙·인덱스(uid, createdAt) 준비 |

## 2-4. AI 신경망 학습 및 고도화

| # | 작업 | 상태 | 비고 |
|---|---|---|---|
| 28 | 학습 데이터셋 관리 | 대기 | 데이터셋 버전·출처·권리 메타데이터 |
| 29 | 동의 기반 데이터 수집 | 부분 | 동의 기록(15)과 동의 기반 피드백(17)은 완료. 문서 쌍 수집은 별도 동의 목적·정책 문구가 필요(미구현) |
| 30 | 개인정보 비식별화 | 대기 | 29의 문서 쌍 수집 전 필수 |
| 31 | 학습 데이터 철회·삭제 반영 | 부분 | 동의 철회 시 저장 데이터 즉시 삭제는 완료. 데이터셋 스냅샷·학습된 모델 반영 정책은 미정 |
| 32~35 | 선호 기반 편집, 문체 인코더, 의미 추론, 문단 구조 학습 | 대기 | 2-1의 3·4 평가 결과 이후 |
| 36~38 | 재학습 파이프라인, 모델 Registry, 배포 승인 | 대기 | Registry는 현재 `RUNTIME_MANIFEST` 해시 고정 방식을 확장 |

## 2-5. 서버·보안·인프라

| # | 작업 | 상태 | 비고 |
|---|---|---|---|
| 39 | Cloud Monitoring 설정 확인 | 대기 | 요청 로그는 수집 중(Cloud Run). 알림 정책 없음 |
| 40 | 운영 환경 부하 테스트 | 대기 | 대상: `hwt-api` 최대 2인스턴스·동시 8 |
| 41 | 운영 보안 검증 | 부분 | PUT/PATCH/DELETE도 POST와 같은 출처·형식·크기·빈도 검사를 받도록 게이트웨이 보강(이번 작업). 외부 점검은 미실시 |
| 42 | 장애 대응 및 알림 | 대기 | |
| 43 | DB 백업 및 복구 검증 | 대기 | Firestore PITR/예약 백업 설정 필요(비용 발생) |
| 44 | 배포 롤백 검증 | 대기 | Cloud Run 이전 리비전으로 트래픽 전환 시험 |
| 45 | 결제·구독 통합 테스트 | 보류 | PG 연동 후 |

## 테스트

- `.venv/bin/python -m unittest discover -s qa`: 서비스·계정·게이트웨이 테스트(에뮬레이터 테스트는 건너뜀).
- `qa/run_emulator_tests.sh`: Firestore 에뮬레이터(Java 필요)로 `qa/test_members_emulator.py` 실행. 트랜잭션·한도·삭제·동의 철회를 실제 Firestore 동작으로 확인한다. 에뮬레이터는 복합 인덱스를 요구하지 않으므로 운영 인덱스는 `firestore.indexes.json`으로 따로 관리한다.

## 남은 결정

1. **정식 전환 시 비회원 사용 한도(12)**: 베타 동안은 무료·무제한으로 결정됨. 정식 전환 때 비회원 일일 한도 또는 로그인 필수 여부를 정한다.
2. **실제 가격·무료 한도(19)**.
3. **품질 평가용 문서와 사람 평가 기준(7, 8)**.
4. **백업 비용(43)**: Firestore 예약 백업/PITR 사용 여부.
