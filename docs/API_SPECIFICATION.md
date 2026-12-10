# API 명세 v0.3

- 상태 (2026-12-08):
  - **3절(review 확장)과 4절(accept)은 구현을 마쳤다.** `contracts/service.openapi.json`은 실제 앱에서 생성한 파일이다.
  - 실제 응답 샘플: `contracts/samples/*.neural.*.json`
  - 프론트엔드에서 바꿔야 할 부분: `docs/BACKEND_HANDOFF.md`
  - 5절(새 경로)의 구현 상태:
    - **구현 완료**: 모델 목록, 모델 상태, 관리자 모델 버전·배포·롤백
    - **미구현**: 피드백, 관리자 학습 작업
- 대상: 프론트엔드 담당 (ChatGPT)
- 기존 v0.2.0 계약은 `contracts/service.openapi.json`, `contracts/editor-api.d.ts`에 있다.

## 1. 호환성 원칙

- 기존 경로 `/api/health`, `/api/review`, `/api/accept`와 기존 필드는 그대로 유지한다. v0.3은 필드와 경로를 **추가만** 한다.
- 새 필드는 모두 선택 필드다. 지금 프론트엔드는 아무것도 바꾸지 않아도 동작한다.
- `EditResponse.source`에 새 값 `"neural"`이 추가된다. 기존 값은 `"rule"`, `"generator"`다. 알 수 없는 값이 오면 `"generator"`처럼 개별 선택 후보로 다루면 된다.

## 2. 좌표 규격

- `start`와 `end`는 **원문 기준 유니코드 코드포인트** 오프셋이다. `start`는 포함, `end`는 미포함이다. 응답의 `offset_unit`은 `"unicode_codepoint"`다.
- JavaScript 문자열 인덱스는 UTF-16 단위라서 이모지 같은 서로게이트 문자가 있으면 값이 어긋난다. `Array.from(text)` 기준으로 변환해서 써야 한다.
- `preview_start`와 `preview_end`는 기본 선택 후보를 모두 적용한 미리보기 문자열 기준 좌표다.

## 3. POST /api/review (확장)

요청에 추가되는 선택 필드:

| 필드 | 타입 | 기본값 | 설명 |
|---|---|---|---|
| `neural_mode` | `"off" \| "standard" \| null` | `null` = 서버 기본값 (`HWT_NEURAL_MODE`, 기본 `off`) | 신경망 교정 단계 사용 여부. off이면 기존 편집 결과가 v0.2와 같다 |

`generation_mode`는 기존 의미를 유지한다. `"suggest"`이면 자유 생성 모델 후보를 수집한다.

응답에 추가되는 필드:

| 필드 | 설명 |
|---|---|
| `analysis_id` | 요청마다 새로 만드는 ID. 로그 추적에만 쓰고 원문을 저장하지 않는다 |
| `release_id` | 이번 분석에 쓴 모델 세트 ID. accept할 때 그대로 보낸다 |
| `edits[].model_id` | 후보를 만든 모델. 엔진 규칙이면 `null` |
| `edits[].model_version` | 모델 버전 |
| `edits[].edit_type` | `spacing` / `spelling` / `particle` / `style` / `structure` / 엔진 규칙 이름 |
| `edits[].rank_score` | editorial_rank_v50 점수 (0~1). 확률이나 정확도가 아니다 |
| `edits[].checks` | 검증 항목별 통과 여부 |
| `edits[].applicable` | 기본 미리보기에 들어갔는지 여부 |
| (neural 편집) | `default_selected: false`, `preview_start/end: null`. 사용자가 개별 선택해야 적용된다. 서버 설정 `HWT_NEURAL_DEFAULT_SELECTED=1`이면 기본 선택되고 미리보기에도 반영된다 |
| `neural_execution` | 아래 표 |
| `rejected_candidates` | 검증에서 떨어진 후보 수를 사유별로 집계한 값. 후보 문장 자체는 반환하지 않는다 |
| `timing_ms` | 전체와 단계별 처리 시간 |
| `warnings` | 경고 문자열 배열 |

`neural_execution` 구조:

```json
{
  "models_available": 33,
  "parameters_available": 2178004,
  "models_loaded": ["edit_router_v32", "..."],
  "parameters_loaded": 0,
  "models_invoked": [
    {"model_id": "edit_router_v32", "parameters": 98548, "calls": 11, "ms": 1.2,
     "candidates": 0, "candidates_accepted": 0, "role": "routing"}
  ],
  "parameters_invoked": 0,
  "models_not_invoked": [{"model_id": "style_generator_v50", "reason": "generation_mode_off"}],
  "note": "parameters_invoked는 추론에 참여한 모델의 구성 파라미터 합계다. 개별 파라미터의 연산 기여도를 뜻하지 않는다."
}
```

- 같은 모델을 여러 번 호출해도 파라미터는 한 번만 센다.
- 호출하지 않은 모델은 `models_not_invoked`에 사유와 함께 들어간다.

## 4. POST /api/accept (확장)

| 추가 필드 | 설명 |
|---|---|
| `release_id` (선택) | review 응답의 값. 보내지 않으면 현재 활성 release로 검증한다 |

추가되는 오류:

- `409 release_changed`: review 이후 활성 모델 세트가 바뀌었고 이전 세트로 재현할 수 없다. 프론트엔드는 다시 분석하라고 안내하면 된다.

## 5. 새 경로

| 경로 | 권한 | 상태 | 설명 |
|---|---|---|---|
| `GET /api/models` | 공개 | 구현 | 보유 모델 목록(레지스트리), `in_service`(요청 처리에 쓰는 모델과 실행 조건), `inventory`(중복 제외 가중치 세트 수와 파라미터 합계). **보유 ≠ 사용**: 실제 사용 여부는 분석 응답의 `neural_execution`으로 확인한다 |
| `GET /api/models/status` | 공개 | 구현 | `neural_mode_default`, `active_version`, `release_id`, `release_store`, `models_loaded`, 프로세스 시작 이후 누적 호출 수. 원문은 포함하지 않는다 |
| `GET /api/admin/models/versions` | 관리자 | 구현 | 배포 가능 버전 목록(`deployable`과 불가 사유), 평가 결과, 배포 이력 |
| `POST /api/admin/models/deploy` | 관리자 | 구현 | 본문 `{"version", "reason", "confirm": true}`. 다음 조건을 만족하는 버전만 가능하다: 평가 게이트 통과(`candidate_passed`) 또는 기준 모델, 서버 이미지에 포함됨, 레지스트리 SHA-256 일치. 조건을 어기면 `409`와 함께 사유를 반환한다 |
| `POST /api/admin/models/rollback` | 관리자 | 구현 | 본문 `{"reason", "confirm": true}`. 마지막 변경 직전 버전으로 되돌린다. 이력이 없으면 `409` |
| `POST /api/feedback` | 로그인 | 미구현 | 후보별 좋아요/싫어요 |
| `POST /api/admin/training/*` | 관리자 | 미구현 | 학습은 추론 서버 밖에서 실행한다 (`hwt_orchestrator/training/`) |
| `GET /api/admin/revenue?days=` | 관리자 | 구현 | KRW 승인·환불·순매출 집계 (`docs/BACKEND_HANDOFF.md` 10절) |
| `GET/POST /api/admin/policies`, `PUT/DELETE /api/admin/policies/{id}` | 관리자 | 구현 | 정책 문서 관리, 변경마다 감사 기록 (본문 제외) |
| `GET /api/admin/accounts` (확장) | 관리자 | 구현 | `payment_status`, `total_review_count` 추가 |
| `POST /api/traffic/events` | 공개 (선택 동의) | 구현, 기본 꺼짐 | `HWT_TRAFFIC=on`일 때만 수집 (`docs/BACKEND_HANDOFF.md` 11절) |
| `GET /api/auth/{kakao\|naver}/start` | 공개 | 구현, 키 설정 시 사용 | 공급자 로그인 화면으로 302. state를 `__session` 쿠키(HttpOnly, `/api/auth`, 10분)에 둠 (`docs/BACKEND_HANDOFF.md` 13절) |
| `GET /api/auth/{kakao\|naver}/callback` | 공개 | 구현, 키 설정 시 사용 | state 확인 → 서버에서 코드 교환 → Firebase 커스텀 토큰을 쿠키(2분)에 두고 `/pages/login/#login?social=<공급자>` 또는 `?social_error=cancelled\|failed`로 302 |
| `POST /api/auth/social/exchange` | 같은 출처 JSON | 구현, 키 설정 시 사용 | 본문 `{}`. 커스텀 토큰을 1회만 반환 `{provider, custom_token}`하고 쿠키 삭제. 없으면 401 |
| `POST /api/payments/orders` | 회원, 같은 출처 JSON | 구현, `HWT_PAYMENTS` 기본 off | `{plan_code: plus\|team, cycle: monthly\|yearly, mode: one_time\|recurring}`. 금액은 서버가 `plans`에서 결정. 응답 `{order_id, amount, currency, mode, pg: {provider, env, script_url, close_script_url, form}}`. `recurring`은 501 (`docs/BACKEND_HANDOFF.md` 14절) |
| `POST /api/payments/welcome/return` | PG 전용 (form-urlencoded, 교차 출처 허용) | 구현 | 웰컴페이먼츠 인증 결과 수신 → 승인 API → 검증 → 기록 → `/pages/billing/#billing?payment=<oid>&result=paid\|failed`로 303 |
| `GET /api/payments/orders/{order_id}` | 회원 (본인 주문만) | 구현 | `{order_id, status: created\|approving\|paid\|failed\|cancelled\|expired\|error, amount, plan_code, cycle, mode, paid_at, period_end}` |
| `GET /api/payments/history` | 회원 | 구현 | `{payments: [{payment_id, amount, status, plan_code, cycle, mode, paid_at, refunded_amount}]}` |
| `GET /api/admin/traffic?days=` | 관리자 | 구현 | 회원·비회원별 유입, 조회, 클릭 기간 합계 |

배포 상태 저장소:

- 로컬은 `model_store/active_release.json`(git 제외)에 저장한다.
- Cloud Run은 파일시스템이 읽기 전용이라 Firestore `serviceConfig/modelRelease` 문서에 저장한다. Admin SDK만 쓰고, 클라이언트 규칙은 모두 거부다.
- 각 인스턴스는 30초 캐시로 활성 버전을 읽는다. 배포 직후 30초 이내에는 인스턴스마다 버전이 다를 수 있다. review와 accept의 release가 다르면 편집 ID가 맞지 않아 `422`가 나므로, 다시 분석하라고 안내하면 된다.

## 6. 오류 형식

기존과 같다: `{"detail": "..."}`. 상태 코드는 기존 `ERROR_DESCRIPTIONS`에 아래 두 가지를 추가한다.

- `409`: release 변경
- `403`: 관리자 권한 없음
