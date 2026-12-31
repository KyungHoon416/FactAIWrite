# 백엔드 → 프론트엔드 인계 (신경망 교정 단계 v0.3)

- 작성일: 2026-12-08
- 대상: 프론트엔드 담당 (ChatGPT)
- 백엔드는 프론트엔드 파일(`web_starter/static/*`)을 수정하지 않았다.
- `contracts/service.openapi.json`과 `contracts/editor-api.d.ts`는 생성 스크립트로 다시 만들었다. 바뀐 것은 필드 추가뿐이다.

## 1. 현재 상태

| 항목 | 값 |
|---|---|
| 신경망 교정 단계 | 구현 완료. **서버 기본값 `off`** (`HWT_NEURAL_MODE` 미설정) |
| 운영 영향 | 없음. off이면 응답의 기존 필드와 값이 v0.2와 같다. 새 필드 `neural_mode="off"`, `neural_execution`, `release_id=null`, `analysis_id`가 추가될 뿐이다 |
| 켜는 방법 (로컬) | `HWT_NEURAL_MODE=standard HWT_GAP_VERSION=gap_editor:r3`로 서버를 실행한다. 요청에 `"neural_mode": "standard"`를 넣어도 된다 |

## 2. 프론트엔드에서 바꿔야 할 부분 (켜기 전에 필수)

standard 모드로 실제 UI에서 분석하면 `editor-api.js`의 응답 검증에서 **"서버 응답의 형식이나 위치가 일치하지 않습니다"** 오류가 난다. 2026-12-08에 로컬에서 확인했다. 원인은 세 가지다.

1. `validateEdit`: `['rule', 'generator'].includes(edit.source)`가 `"neural"`을 거부한다.
   → `"neural"`도 허용해야 한다. neural 편집은 `default_selected`가 true이고 `preview_start`/`preview_end`가 숫자다.
2. 미리보기 재계산: `data.edits.filter(edit => edit.source === 'rule' && edit.default_selected)`
   → **`source !== 'generator' && default_selected`**로 바꿔야 한다. rule과 neural 기본 선택 편집을 모두 적용한 결과가 `data.preview`와 같다.
3. 요청 페이로드 검증(`validateRequest`)이 알 수 없는 키를 막는다면 `neural_mode`도 허용해야 한다. 서버 기본값만 쓸 거라면 보내지 않아도 된다.

선택 UI에서 권장하는 표시:

- `edit.source === "neural"`이면 "신경망 교정" 배지를 붙인다.
- 이유는 `edit.reason`을 쓴다 (예: "신경망 교정 제안: 조사").
- 유형은 `edit.edit_type`을 쓴다 (`spacing` / `spelling` / `particle`).
- `edit.rank_score`는 0~1 순위 점수일 뿐, 정확도나 확률이 아니다. 숫자로 노출하지 않는 것을 권장한다.

## 3. 새 응답 필드

| 필드 | 설명 |
|---|---|
| `neural_mode` | `"off"` / `"standard"` |
| `release_id` | 모델 세트 ID (off이면 null). 같은 세트로 accept해야 같은 편집 ID가 다시 나온다 |
| `analysis_id` | 요청별 무작위 ID. 원문은 저장하지 않는다 |
| `neural_execution.models_invoked[]` | `model_id`, `parameters`, `calls`, `ms`, `candidates`(문장 후보 수), `candidates_accepted`(채택된 구간 편집 수), `role` |
| `neural_execution.models_not_invoked[]` | 실행하지 않은 모델과 사유 |
| `neural_execution.parameters_invoked` | 실제로 호출된 모델의 파라미터 합계. 모델당 한 번만 센다 |
| `neural_execution.rejection_counts` | 검증에서 떨어진 후보의 사유별 수 |
| `edits[].edit_type`, `rank_score`, `models`, `router`, `semantic`, `checks` | neural 편집에만 붙는다 |

"신경망 정보" 화면에 실제 호출 기록을 보여 주려면 `neural_execution`을 그대로 쓰면 된다. **`models_invoked`에 없는 모델을 "사용됨"으로 표시하면 안 된다.**

## 4. 실제 응답 샘플

로컬 standard 모드에서 실제로 실행한 결과이고, 문장은 합성이다.

- `contracts/samples/review.neural.request.json`
- `contracts/samples/review.neural.response.json`
- `contracts/samples/accept.neural.request.json`
- `contracts/samples/accept.neural.response.json`

## 5. accept 규칙 (변경 없음 + 추가)

- 기존과 같이 `text`, `source_sha256`, `selected_ids`와 review 때와 같은 옵션을 보낸다.
- 서버는 같은 입력으로 review를 다시 실행해 편집 ID를 다시 계산한다. 이어서 엔진 검증(문서와 문장 단위)을 하고, neural 편집은 규칙 검증기로 한 번 더 확인한다.
- review와 accept 사이에 모델 세트가 바뀌면 ID가 맞지 않아 `422`가 된다. 이때는 "다시 분석해 주세요"로 안내하면 된다.

## 6. 좌표

변경 없음. 원문 기준 유니코드 코드포인트를 쓰고, `end`는 포함하지 않는다. JS에서는 `Array.from(text)` 기준으로 다룬다. 이미 `chars()`를 쓰고 있다.

## 7. 추가된 경로 (2026-12-08)

- `GET /api/models`, `GET /api/models/status`: 공개, 읽기 전용이다.
  - "신경망 정보" 화면의 보유 목록과 현재 활성 버전에 쓸 수 있다.
  - `inventory`는 **보유량**이다. "이번 분석에서 사용한 모델"은 반드시 분석 응답의 `neural_execution.models_invoked`로 표시한다.
- 관리자 (`role=admin` 토큰 필요):
  - `GET /api/admin/models/versions`
  - `POST /api/admin/models/deploy`
  - `POST /api/admin/models/rollback`
  - 관리자 화면에 붙인다면 배포와 롤백 모두 `confirm: true`와 사유 입력이 필요하다.
- 계약 파일 `contracts/service.openapi.json`과 `editor-api.d.ts`는 다시 생성했다. 공개 경로 2개와 `ModelsResponse`, `ModelStatusResponse`가 추가됐다.


## 8. 실행 기록에 생성 모델 포함 (2026-12-08)

`style_generator_v50`(143,083)은 `generation_mode="suggest"`일 때 오케스트레이터 밖(`web_starter/generation.py`)에서 실행된다. 지금까지는 `generation` 요약에만 기록되고 `neural_execution`에서는 빠져 있었다. 이제 실행 기록에 함께 들어간다.

- 생성을 1회 이상 시도한 경우: `models_invoked`에 다음 항목이 추가되고, `parameters_invoked`와 `models_loaded`에도 반영된다.

  ```json
  {"model_id": "style_generator_v50", "parameters": 143083, "calls": <generation.attempted>, "ms": null,
   "candidates": <attempted>, "candidates_accepted": <generation.suggested>, "role": "sentence_generation_suggestions"}
  ```

  - `ms`는 null이다. 시간은 `generation` 요약의 예산 기준으로 관리하고, 모델별로 측정하지 않는다.
- 생성을 시도하지 않은 경우: `models_not_invoked`에 사유와 함께 들어간다.
- 화면에 한국어로 표시하려면 아래 사유를 추가로 매핑하면 된다. 매핑하지 않아도 원문 사유 문자열이 그대로 표시된다.

  | reason | 의미 |
  |---|---|
  | `generation_mode_off` | 신경망 문장 제안 꺼짐 |
  | `generation_timeout` / `generation_busy` / `generation_model_unavailable` | 생성 모델 시간 초과, 사용 중, 사용 불가 |
  | `neural_stage_unavailable` | 신경망 교정 단계 오류. 규칙 결과는 정상이다 |

- `contracts/samples/review.neural.response.json`을 갱신했다. 생성 모델이 꺼진 사유가 추가됐다.

## 9. 신경망 교정은 기본 미선택으로 변경 (2026-12-08)

실제 문서 2편으로 점검하는 동안 잘못된 신경망 교정 2건이 미리보기에 그대로 들어갔다 ("더 나은 → 더 나는", "결과물을 → 결과 물을"). 검증기는 보완했지만, 품질이 충분히 확인될 때까지 **사람이 하나씩 골라야 적용되도록** 바꿨다.

- `source: "neural"` 편집의 `default_selected`가 **false**, `preview_start`/`preview_end`가 **null**이 되었다. 생성 제안(generator)과 같은 형태다.
- `preview`, `checks`, 규칙 편집의 미리보기 좌표는 엔진 결과를 그대로 쓴다. 즉 기본 미리보기는 규칙 편집만 반영한다.
- 미선택 neural 편집도 서버에서 규칙 기본 편집과 함께 적용해 검증을 통과한 것만 내려준다. 사용자가 고르면 accept할 때 다시 검증한다.
- 서버 설정 `HWT_NEURAL_DEFAULT_SELECTED=1`이면 예전처럼 기본 선택 + 미리보기 반영으로 돌아간다. 기본값은 `0`이다.
- 2절의 "neural은 default_selected true" 설명은 이 절로 대체한다. 미리보기 계산 규칙 `source !== 'generator' && default_selected`은 그대로 맞다.
- 샘플 `contracts/samples/review.neural.response.json`과 `accept.neural.response.json`을 갱신했다.

프론트엔드에서 맞춰야 할 부분:

1. `qa/editor-api.test.cjs`의 테스트 2개가 예전 가정(neural 기본 선택)에 묶여 있어 실패한다.
   - 22번 "checked-in neural review validates when the client leaves neural_mode unspecified": `edit.source === 'neural' && edit.default_selected`를 단정한다.
   - 24번 "neural review rejects replacement and preview corruption from the real sample": neural 치환 위조를 미리보기 불일치로 잡을 것으로 기대한다.
     - neural 편집이 미리보기에 들어가지 않으므로 이 방법으로는 잡을 수 없다.
     - 위조는 accept 단계에서 막힌다: 서버가 ID를 다시 계산해 재검증하고, `validateAccept`가 결과를 비교한다.
2. `app.js` 문구
   - 미선택 neural 항목이 지금은 "제외됨"으로 보인다. 생성 제안처럼 "개별 선택 필요"로 보이게 하면 자연스럽다.
   - "기본 제안 선택" 버튼을 누르면 나오는 문구 "기본 선택된 교정·규칙 제안을 선택했습니다"를 "규칙 제안을 선택했습니다. 신경망 교정은 내용을 확인한 뒤 개별 선택해 주세요."로 바꾼다.

## 10. 관리자 운영 API (2026-12-08)

관리자 화면(`admin_starter/static/`)이 호출하던 API 중 백엔드에 없던 것을 구현했다. 모두 `role=admin` 토큰이 필요하다.

| 경로 | 응답 | 비고 |
|---|---|---|
| `GET /api/admin/accounts?q=` | 기존 필드 + `payment_status`, `total_review_count` | 집계할 수 없으면 두 필드를 **보내지 않는다**(화면에 "미확인/미집계") |
| `GET /api/admin/revenue?days=1~90` | `{currency:"KRW", approved, refunded, net, days, since, paid_count, refund_count, skipped_records}` | `payments` 컬렉션 기준. PG 연동 전이라 지금은 0 |
| `GET /api/admin/policies` | `{policies:[{id, kind, title, body, version, updated_at, updated_by}]}` | 최근 수정순, 최대 200개 |
| `POST /api/admin/policies` | 201 + 문서 | 본문 `{kind, title, body}` |
| `PUT /api/admin/policies/{id}` | 문서 (`version` +1) | 없는 id는 404 |
| `DELETE /api/admin/policies/{id}` | `{deleted:true, id}` | |

필드와 값 규칙:

- `payment_status`: `paid` / `unpaid` / `refunded` / `partial_refund`
  - 회원의 가장 최근 `payments` 문서로 정한다. 결제 기록이 없으면 `unpaid`.
- `total_review_count`: `users/{uid}/usage/*`의 `reviewCount` 합계. 성공한 분석만 센다.
- 정책 `kind`: `개인정보방침` / `이용약관` / `기타 설정`
  - `title`은 1~120자, `body`는 1~60,000자이고 앞뒤 공백은 잘라낸다.
- 정책 문서를 바꿀 때마다 `adminAuditLogs`에 기록한다. 기록 항목은 actorUid, action, policyId, kind, title, at이고, **본문은 기록하지 않는다**.
- 정책 문서는 관리자 전용 저장소다. 사용자 사이트에 자동으로 게시되지 않는다.

**아직 없는 것:** `GET /api/admin/traffic`(유입·전환)과 `POST /api/traffic/events`(방문·클릭 수집)는 일부러 만들지 않았다.

- 수집 대상, 보관 기간, 개인정보 방침, 동의 버전을 먼저 정해야 한다.
- 그 전까지 관리자 화면은 "집계 API 연결 전"을 보여주고, `traffic.js`는 서버가 `traffic_collection`을 켜지 않아 아무것도 보내지 않는다.

`payments` 문서에 환불 필드 두 개를 추가했다 (스키마는 `docs/14_BACKEND_ROADMAP.md` 참조):

- `refundedAmount`: 정수, 원 단위. 부분 환불이면 환불된 금액
- `refundedAt`: timestamp

## 11. 이용 통계(방문·클릭) 백엔드 (2026-12-08)

`docs/TRAFFIC_API_HANDOFF.md`(프론트엔드 요청서) v1을 구현했다. **기본값은 꺼짐이다.** 개인정보 고지(`docs/TRAFFIC_PRIVACY_NOTICE.md` 초안)를 게시한 뒤에 `HWT_TRAFFIC=on`을 설정한다.

| 항목 | 내용 |
|---|---|
| 켜기 | `HWT_TRAFFIC=on` (회원 기능 `HWT_ACCOUNTS=firebase` 필요). `/api/health`가 `traffic_collection: true`, `traffic_version: 1`을 보낸다 |
| 수집 | `POST /api/traffic/events` → 204. 꺼져 있으면 404, 형식 오류 422, 잘못된 토큰 401(비회원으로 세지 않음), 관리자 토큰은 204만 돌려주고 집계하지 않음 |
| 검증 | 요청서의 허용값(page, source, action 그룹)만 받는다. UUID v4 형식을 검사하고 알 수 없는 필드는 거부한다. action은 click과 milestone에서만 허용한다 |
| 중복 | `trafficEvents/{event_id}`, `trafficSessions/{session_id}`를 만들기만 하는(create) 방식으로 기록해, 같은 이벤트·세션은 한 번만 센다. 도착 순서와 무관하다 |
| 집계 | `trafficDaily/{KST 날짜}`: sources(session_start), pages(page_view), clicks(page×action), milestones. 회원/비회원으로 나눠 센다 |
| 보관 | 이벤트·세션 ID 7일, 일별 합계 400일(13개월+). Firestore TTL 필드 `expireAt` (`firestore.indexes.json`) |
| 보고 | `GET /api/admin/traffic?days=1~90` → `{version:1, days, from, to, sources, pages, clicks}`, `Cache-Control: no-store`. 비로그인 401, 비관리자 403. 데이터가 없으면 빈 배열 |

- 저장하지 않는 것: 회원 아이디, IP, 원문 URL, 버튼 라벨, 문서 내용
- milestone(reviewed/confirmed)은 저장만 하고, 아직 보고 응답에는 넣지 않았다. 요청서의 응답 형식이 세 배열로 정해져 있기 때문이다.
- 내부 테스트 계정을 집계에서 빼는 기능은 없다. 관리자 계정만 뺀다.

### 11.1 운영 수집 켜기 절차 (예정일 2026-12-12)

`deploy/cloudrun/deploy.sh`는 운영 서비스에 지금 설정된 `HWT_TRAFFIC` 값을 읽어 그대로 유지한다. 그래서 재배포해도 수집이 켜지거나 꺼지지 않는다. 운영 값을 읽지 못하면 배포를 멈추고, 이때는 `HWT_TRAFFIC=on|off`로 직접 지정한다. 수집을 켜고 끄는 것은 아래 명령으로만 한다.

**켜기 전 확인.** 하나라도 맞지 않으면 켜지 않는다.
1. 한국 시간으로 2026-12-12 이후일 것. 이용 통계 고지와 개인정보 처리방침의 시행일이 이날이다.
2. 운영 `privacy-policy.html`에 자리표시자(`[보유기간 기재]`, `[담당 연락처 기재]`)가 없을 것.
   - 서비스 이용기록 보유기간은 실제 동작과 같아야 한다. 중복 방지용 이벤트·세션 번호는 7일 후, 일별 합계는 집계일 시작부터 400일 후 만료되어 자동 삭제 대상이 된다.
   - 접속기록 보유기간도 실제와 같아야 한다. Cloud Run 요청 로그는 30일 보관한다.
3. 로그아웃 상태에서 운영 `#privacy`를 열면 이용 통계 고지에 운영 주체·문의처·시행일이 보이고, "검토용 초안" 표시가 없을 것.
4. 운영 Firestore에서 `trafficEvents`, `trafficSessions`, `trafficDaily`의 `expireAt` TTL이 ACTIVE일 것: `gcloud firestore fields ttls list --collection-group=<이름>`

**켜기**

```bash
gcloud run services update hwt-api --region asia-northeast3 --project factaiwrite --update-env-vars HWT_TRAFFIC=on
```

- 다른 환경변수와 이미지는 그대로 두고 새 리비전을 만든다.
- 사용자 사이트 `/api/health`에서 `traffic_collection=true`, `traffic_version=1`을 확인한다.

**운영 대조**

계정 두 개를 따로 쓴다. 집계 대상인 일반 테스트 회원과, 별도의 관리자 계정이다. 관리자 계정으로 만든 클릭은 대조에 쓰지 않는다.

1. 관리자 API 권한을 확인한다. `GET /api/admin/traffic`은 로그인하지 않으면 401, 일반 회원이면 403이어야 한다.
2. 관리자 사이트에서 7일·30일 표의 기준값을 기록한다.
3. 새 탭에서 비회원으로 `https://factaiwrite.web.app/?utm_source=newsletter`에 들어간다. 다른 방문과 섞이지 않도록 드문 출처를 쓴다.
4. 이용 통계에 동의한다.
5. 페이지 조회와 버튼 클릭을 한다.
6. 같은 탭에서 일반 회원으로 로그인한다.
7. 회원 상태로 클릭한다.
8. 동의를 철회한다.
9. 관리자 표에서 `newsletter` 출처, 해당 페이지, 해당 버튼 행의 guest·member 증가분이 예상과 같은지 대조한다.
   - 요청 성공만으로 판단하지 않는다.
   - 동시간대 다른 방문이 있으면 전체 합계만으로 성공이라고 판단하지 않는다.
   - 철회 뒤에는 증가하지 않아야 한다.

**되돌리기.** 고지, TTL, 집계 중 어느 하나라도 문제가 있으면 바로 끈다. 그다음 `/api/health`에서 `traffic_collection=false`를 확인한다.

```bash
gcloud run services update hwt-api --region asia-northeast3 --project factaiwrite --update-env-vars HWT_TRAFFIC=off
```

## 12. 서버 문서 수신 종료 (2026-12-10)

브라우저 전용 편집기(PR #11)로 전환하면서, 서버가 문서 원문·파일명·제목·교정 결과를 받던 경로를 닫았다.

- **고정 410 경로:** `POST /api/review`, `POST /api/accept`(모든 메서드), `POST /api/documents`, `PATCH|PUT|POST /api/documents/{id}`
  - 끝 슬래시, 중복 슬래시, 대소문자, `;` 파라미터, 하위 경로도 같은 응답이다.
  - 게이트웨이(`web_starter/security.py`)가 메서드와 경로만 보고 `receive()` 전에 응답한다.
  - 본문 `{"detail": "이 기능은 종료되었습니다. …"}`, 헤더 `Cache-Control: no-store`, `Connection: close`.
  - 이 경로를 다시 여는 설정은 없다.
- **유지:** `GET /api/documents`, `GET /api/documents/{id}`, `DELETE /api/documents/{id}`(기존 회원 문서 조회·삭제), 계정·동의·문의·피드백(열거값만)·통계(열거값만)·관리자 API.
- **보호 표현:** `PUT /api/account/preferences`는 `protected_terms`가 비어 있을 때만 받는다(아니면 422). 이미 저장된 값은 지우지 않고 조회 응답에 그대로 보여 준다.
- **프론트엔드 영향:** 위 410 경로를 부르는 편집기 코드는 PR #11 이전 버전뿐이다. **이 백엔드를 PR #11보다 먼저 운영에 배포하면 현재 편집기가 동작하지 않는다.**

## 13. 카카오·네이버 로그인 (2026-12-10, 키 대기)

Firebase 인증에는 카카오·네이버 제공자가 없다. 그래서 서버(`web_starter/social.py`)가 OAuth 인가 코드 흐름을 처리하고, Firebase 커스텀 토큰을 발급한다. 브라우저는 이 토큰으로 `signInWithCustomToken`을 한 뒤, 다른 회원과 똑같이 `POST /api/session`을 호출한다. Google·Apple은 브라우저에서 Firebase 기본 제공자를 쓰며 이 경로를 지나지 않는다.

**흐름**
1. 로그인 버튼이 `/api/auth/{kakao|naver}/start`로 이동한다.
2. 서버가 공급자 로그인 화면으로 302 응답을 보낸다.
3. 공급자가 `/api/auth/{공급자}/callback`으로 되돌려 보낸다.
4. 서버가 state를 확인한 뒤 코드를 1회 교환한다. 회원번호를 읽고 커스텀 토큰을 쿠키에 담아, `/pages/login/#login?social=<공급자>`로 302 응답을 보낸다.
5. 프론트가 `POST /api/auth/social/exchange`(본문 `{}`)로 토큰을 받는다.
6. 프론트가 `signInWithCustomToken` → `POST /api/session` 순서로 로그인을 마친다.

- **실패할 때:** `#login?social_error=cancelled`(사용자가 취소) 또는 `#login?social_error=failed`로 돌아온다. 공급자가 보낸 오류 내용은 전달하지 않는다.

**보안·개인정보**
- **쿠키:** Firebase Hosting은 `__session` 쿠키만 Cloud Run에 넘긴다. 그래서 state(10분)와 토큰(2분) 모두 이 이름 하나를 쓴다. 쿠키는 HttpOnly, Secure, SameSite=Lax, `Path=/api/auth`이다.
- **토큰 수령:** 토큰은 URL에 싣지 않는다. 같은 출처의 JSON 요청으로 1회만 받는다.
- 카카오와 네이버는 제공받은 이메일을 서명된 커스텀 토큰의 `kakao_email`, `naver_email`로 각각 전달한다. 카카오의 `account_email`은 선택 동의로 두며 추가 동의가 필요하거나 유효하지 않은 주소는 제외한다. Google·Apple은 Firebase ID 토큰의 이메일을 사용한다. 가입 시 `privacy_agreed`에 동의한 회원만 해당 주소를 저장하며 관리자 회원 목록에 `email`로 제공한다. 복구 이메일과 별개이며 이메일로 계정을 연결하지 않는다.
- **uid:** `kakao`나 `naver` 뒤에 sha256(공급자:회원번호)의 앞 32자리를 붙인다. 회원번호 원값은 저장하지 않는다.
- **로그인 방식 표시:** 커스텀 토큰에 `provider` 클레임을 넣는다. 세션 응답의 `sign_in_provider`는 `kakao` 또는 `naver`가 된다.
- **기록하지 않는 것:** 코드, 액세스 토큰, 커스텀 토큰, 회원번호는 로그나 URL에 남기지 않는다.
- **사용 여부 표시:** `/api/health`의 `social_login`이 설정된 공급자 목록(`["kakao","naver"]`)을 알려 준다. 프론트는 이 값으로 버튼을 보인다. `document_storage`는 이제 항상 false다(서버 문서 수신 종료).

**설정 위치**

| 값 | 넣는 곳 |
|---|---|
| `KAKAO_CLIENT_ID`(REST API 키), `NAVER_CLIENT_ID` | 공개 값이다. `KAKAO_CLIENT_ID=... NAVER_CLIENT_ID=... ./deploy.sh`로 한 번 넣으면, 다음 배포부터는 운영 값이 유지된다 |
| 카카오·네이버 Client Secret | Secret Manager의 `kakao-client-secret`, `naver-client-secret`. `deploy.sh`가 비밀값이 있으면 `--set-secrets`로 연결한다 |
| 공급자 콘솔 Redirect URI | `https://factaiwrite.web.app/api/auth/kakao/callback`, `https://factaiwrite.web.app/api/auth/naver/callback` (네이버 서비스 URL은 `https://factaiwrite.web.app`) |
| `HWT_PUBLIC_ORIGIN` | 기본값 `https://factaiwrite.web.app`. 로컬에서 시험할 때만 바꾼다 |

ID와 Secret이 둘 다 있어야 그 공급자가 켜진다. 하나라도 없으면 해당 경로는 404를 돌려준다.

**운영 준비 (권한 변경이므로 승인 후 진행)**
1. Cloud Run 서비스 계정(`674881704290-compute@developer.gserviceaccount.com`)에 비밀값 두 개의 `roles/secretmanager.secretAccessor`를 준다.
2. 같은 서비스 계정에 자기 자신에 대한 `roles/iam.serviceAccountTokenCreator`를 준다. 커스텀 토큰 서명에 필요하다.
3. IAM Credentials API가 켜져 있는지 확인한다.
4. 키를 넣고 배포한 뒤 `/api/health`의 `social_login`을 확인한다.
5. 실제 카카오·네이버 테스트 계정으로 로그인해서, 내 계정에 로그인 방식이 표시되는지와 로그아웃·재로그인 시 같은 계정이 되는지 확인한다.

## 14. 웰컴페이먼츠 결제 (1회 이용권·정기결제) — 2026-12-11

`web_starter/payment/worker.php`가 결제 요청을 처리한다. 기본값은 `HWT_PAYMENTS=off`다. 연동 기준 문서는 PC Web 매뉴얼 v1.10.16, Mobile Web 매뉴얼 v1.10.8, PAYAPI 매뉴얼 v5.1.8이다.

#### PHP 결제 백엔드 실행 구조

- 기존 사이트의 `web_starter/payments.py`가 FastAPI 경로, 공통 회원 인증, 스케줄러 OIDC 검증, 허용된 사이트 주소 선택과 HTTP 응답 전달을 맡는다. 웹 요청 본문은 인증 정보와 분리해 전달한다. PHP 실행 파일을 웹에 공개하지 않는다.
- PHP가 가격·동의·요청 키 검사, 주문 생성, 승인 서명과 검증, 망취소, 이용 기간·권한 기록, 빌링키 처리, 첫 과금·갱신·해지, 내역 조회를 처리한다. PHP 호출이 시간 초과되면 재전송하지 않는다.
- `firestore.php`는 Cloud Run 서비스 계정으로 Firestore REST API를 호출한다. 트랜잭션 안의 조회는 [batchGet](https://docs.cloud.google.com/firestore/docs/reference/rest/v1/projects.databases.documents/batchGet)을 사용한다. 결제와 구독, 이용권, 주문 상태는 한 번의 [commit](https://docs.cloud.google.com/firestore/docs/reference/rest/v1/projects.databases.documents/commit)으로 기록한다. PG 호출은 트랜잭션 밖에서만 실행한다. 승인 후 저장 결과가 불명확하면 주문을 다시 조회해 대조한다.
- PHP 8.2 이상 CLI와 cURL, OpenSSL, iconv, CA 인증서가 필요하다. `HWT_PHP_BIN`으로 실행 파일 경로를 지정할 수 있다. 운영 컨테이너에서는 `deploy/cloudrun/Dockerfile`이 설치와 구문 검사를 수행한다.
- 로컬 통합 시험에서는 loopback의 Firestore 에뮬레이터와 `demo-`로 시작하는 프로젝트만 허용한다. 결제사 요청은 QA에서 생성한 임시 인증서를 쓰는 로컬 HTTPS 서버로 연결한다.

```sh
export HWT_PHP_BIN="$(command -v php)"
.venv/bin/python -m unittest qa.test_payments qa.test_php_payments qa.test_release_package
firebase emulators:exec --only firestore --project demo-hwt ".venv/bin/python -m unittest qa.test_payments_emulator"
.venv/bin/python -m qa.welcome_live_window
```

별도의 `"$HWT_PHP_BIN" qa/welcome_php_probe.php`는 실행한 환경에서 공개 PC SDK와 모바일·PAYAPI TLS 연결을 확인한다. 거래 요청은 전송하지 않는다.

### 14.1 기능과 PG 근거

| 기능 | 경로 | PG 규격 |
|---|---|---|
| 1회 이용권 (PC) | `INIStdPay` 결제창 → `POST /api/payments/welcome/return` → 승인 API(`authUrl`) | PC 3.1~3.3. 서명은 `mKey·oid·price·timestamp`를 정렬해 만든다. 결과는 `authSignature`로 검증한다 |
| 1회 이용권 (모바일) | `/smart/wcard/` → `GET·POST /api/payments/welcome/mobile-return` → 승인(`P_REQ_URL`) | Mobile 1.x. 서명은 `mkey, P_AMT, P_OID, P_TIMESTAMP` 순서. 주문번호는 `P_NOTI`로 돌려받는다 |
| 빌키 발급 | 빌링 MID, 모바일 창 `P_RESERVED=card_bill=Y` → mobile-return → `P_TYPE=BILL`, `P_CARD_BILLKEY` | Mobile 1.3·1.8. **PC 매뉴얼에는 카드 빌키 발급 옵션이 없다** |
| 첫 청구·갱신 청구 | `POST {payapi}/billing/billpay` | PAYAPI 3.3.3. 서명은 `mid, mkey, oid, price, timestamp(14자리)` 순서 |
| 빌키 삭제 | `POST {payapi}/billing/billkey/delete` | PAYAPI 3.3.4 |
| 취소 | PC는 `netCancelUrl`(망취소), 모바일·빌링은 `POST {payapi}/cancel/cancel`(모바일 인증 단계 취소는 `cancelType=C`) | PC 3.3.1, PAYAPI 3.2.1 |
| 승인 조회 | **PAYAPI에 없음** | 결과를 모르면 문서의 취소를 시도한다. 취소도 확인되지 않으면 `confirming`(수동 대사 필요)으로 두고 자동으로 다시 청구하지 않는다 |

갱신은 PG가 아니라 **우리 서버**가 일정을 정해 청구한다(Cloud Scheduler → `POST /api/payments/jobs/renew`). PG에는 청구만 요청한다.

### 14.2 회원 API (Firebase ID 토큰, 본인 것만)

**AI 교정 횟수권**

- `GET /api/plans`의 `code: "review20"` 상품은 `kind: "review_pack"`, `units: 20`, `prices.once: 5000`으로 제공한다. 금액은 부가세 포함 원화다.
- 주문은 `plan_code: "review20"`, `cycle: "once"`, `mode: "one_time"`과 화면에 표시한 `expected_amount`, `idempotency_key`를 보낸다. 수량은 서버에서 결정한다. 주문과 내역의 `start`, `end`, `next`는 모두 `null`이다.
- 표준결제 승인 검증을 통과한 주문만 결제 기록과 함께 회원 잔액에 한 번 적립한다. 구독과 플랜은 유지한다. 회원 탈퇴 전까지 잔액은 월을 넘겨 이월한다.
- 월 횟수 또는 글자 한도를 초과한 AI 교정만 1회씩 예약한다. 성공 시 차감하며, 무료 베타·실패·롤백·신경망 실행 불가 시에는 차감하지 않는다. 한 번에 분석할 수 있는 최대 글자 수는 기존 플랜을 따른다.
- `GET /api/usage`의 `review_credits`는 사용 가능한 잔액, `reserved_credits`는 처리 중인 횟수다. `credit_reviews`와 `credit_chars`는 이달의 횟수권 사용량이며 전체 분석 집계에도 포함된다.
- 출시 순서는 PHP 표준결제 콜백, API, 사용자 화면, 상품 등록 순이다. 기존 가격을 유지하려면 `python scripts/seed_plans.py --project <project> --review-pack-only`로 `plans/review20`만 새로 만든다. 이 옵션은 이미 등록된 상품을 덮어쓰지 않는다.

**`POST /api/payments/orders`**

```json
{"plan_code": "plus", "cycle": "monthly", "mode": "one_time",
 "expected_amount": 9900, "idempotency_key": "b6c0d3a1-attempt-1",
 "auto_renew_consent": {"agreed": true, "amount": 9900, "cycle": "monthly", "notice_version": "2026-12-11"}}
```

- 필드
  - `auto_renew_consent`: `mode: "recurring"`일 때만 필수
  - `expected_amount`: 사용자가 마지막으로 확인한 금액
  - `idempotency_key`: 결제 시도마다 새 값으로 만든다. 더블클릭이나 재시도에는 같은 값을 보낸다
- 응답 200
  - 공통: `{order_id, status:"pending", amount, currency:"KRW", mode, plan_code, name, cycle, start, end, next, notice_version, test, pg}`
  - `pg`
    - `{provider, env, pc:{script_url, close_script_url, form}|null, mobile:{action, accept_charset:"EUC-KR", form}}`
    - 정기결제는 `pc: null`이다(빌키는 모바일 창에서만 발급).
- 같은 키로 다시 요청하면 같은 `order_id`가 온다. 이미 진행된 주문이면 `pg: null`이다.
- 오류

| 상태 | 응답 | 경우 |
|---|---|---|
| 401 | — | 로그인하지 않음 |
| 422 | — | 허용되지 않은 값, 금액 필드를 직접 보냄, 정기결제 동의 누락 |
| 409 | `{code, detail, ...}` | 아래 code 표 참고 |
| 501 | — | 정기결제 설정 없음 |
| 404 | — | 결제 꺼짐 |

| 409 `code` | 뜻 |
|---|---|
| `price_changed` | 가격이 바뀜. 응답에 새 `amount` 포함 |
| `price_not_final` | 운영 모드에서 `example:true`이거나 `taxType`이 없는 요금제 |
| `consent_mismatch` | 동의한 금액·주기·고지 버전이 현재와 다름 |
| `already_subscribed` | 이미 자동 갱신 구독 중 |
| `plan_active` | 이용 중인 다른 플랜이 있음. 응답에 `end` 포함 |
| `idempotency_conflict` | 같은 키로 다른 조건의 주문이 이미 있음 |

**`GET /api/payments/orders/{order_id}`**

- 서버는 `{order_id, status, reason, plan_code, name, cycle, mode, kind:"pass|review_pack|billing_setup|renewal", amount, currency, paid_at, start, end, next}`를 반환하고 횟수권에는 `units`를 포함한다.
- `status`는 `pending | confirming | paid | failed | cancelled | refunded`이다.
- `reason`은 `failed`, `cancelled`, `confirming`일 때 사용자에게 보여 줄 문구다.

**`GET /api/payments/subscription`**: 결과는 `null`(Free) 또는 아래 형태다.

```json
{"plan_code":"plus","name":"Plus","mode":"one_time","cycle":"monthly","status":"active",
 "start":"2026-12-11","end":"2027-01-10","next":null,"amount":9900,"currency":"KRW",
 "cancelled":false,"renewal_failed":false,"test":true}
```

- 자동 갱신: `mode:"recurring"`, `next:"2027-01-11"`
- 해지 예약: `status:"cancel_scheduled"`, `cancelled:true`, `next:null`
- 갱신 실패: `renewal_failed:true`, `next:null`. 이미 결제한 `end`까지는 계속 이용한다.

**`POST /api/payments/subscription/cancel`** `{}`
- 응답: `{cancelled:true, end, next:null, next_amount:null, renewal_in_progress}`
- 여러 번 호출해도 같은 결과다. 자동 갱신 구독이 없으면 409를 돌려준다.

**`GET /api/payments/history?limit=20&cursor=<order_id>`**
- 응답은 배열이다(최신순). 빈 목록은 `[]`이다.
- 다음 페이지가 있으면 `X-Next-Cursor` 헤더로 알린다.
- 각 항목은 `{order_id, date, start, end, name, plan_code, cycle, mode, kind:"pass|review_pack|first|renewal", amount, currency, status, reason}`이며 횟수권에는 `units`가 포함된다.
- 승인 실패도 목록에 포함한다. 환불은 `status:"refunded"`로 표시한다(관리자 환불 기능은 아직 없음).

### 14.3 상태 전이

| 주문 | 다음 상태 |
|---|---|
| `pending` | 결과 수신 → `confirming` (트랜잭션으로 1회만 선점) · PG 실패 코드 → `failed` · 30분 경과 → `failed`(expired) |
| `confirming` | 승인과 검증, 기록 성공 → `paid` · 거절 → `failed` · 승인 후 불일치나 기록 실패 → 취소 성공 시 `cancelled`, 취소 미확인 시 `confirming` 유지(`needsReconciliation`) |
| `paid` | 같은 결과가 다시 와도 `paid`를 유지하고 승인 API를 다시 부르지 않는다 |

| 구독 | 다음 상태 |
|---|---|
| 없음 | 이용권 결제 → `active`(mode `one_time`) · 빌키 발급과 첫 청구 성공 → `active`(mode `recurring`, `autoRenew`) |
| `active` (recurring) | 해지 → `autoRenew:false`(`cancel_scheduled`) · 갱신 성공 → 기간 연장 · 갱신 거절 → `autoRenew:false`, `renewalFailed`(연장 없음) |
| `active` | `currentPeriodEnd`(서울 기준 다음 날 00시)가 지나면 권한이 Free(또는 관리자가 부여한 플랜)로 돌아간다 |

### 14.4 정책

- **기간:** 서울 날짜 기준이다. 시작일부터 `end = 다음 결제일 - 1일`까지 이용한다.
  - 월말: 1/31에 시작하면 2/27까지 이용하고 2/28에 갱신한다. 시작한 날짜(31일)를 기억하므로 그다음 갱신은 3/31이다.
  - 윤년: 2028-02-29에 연간으로 시작하면 다음 결제일은 2029-02-28이다.
- **중복 구매:** 같은 플랜의 이용권은 기존 이용 기간 끝에 이어 붙인다.
  - 다른 플랜이나 자동 갱신 구독 중의 구매는 409로 거부한다.
  - 일할 정산이나 업·다운그레이드는 정책이 확정되지 않아 구현하지 않았다.
- **갱신 실패:** 재시도하지 않는다(미납 재시도 정책이 미확정). 연장하지 않고 자동 갱신을 멈춘다.
- **해지와 갱신이 겹칠 때**
  - 갱신 청구가 시작되기 전에 해지되면: 청구하지 않는다.
  - 청구가 진행 중일 때 해지되면: 그 회차는 완료되고 이후 청구는 없다. 회차가 끝난 뒤 빌키를 삭제한다.
- **탈퇴**
  - 자동 갱신 중이면 409로 막는다(먼저 해지해야 함).
  - 이용권이나 해지된 구독은 탈퇴와 함께 남은 기간이 끝난다.
  - 탈퇴하면 빌키를 PG와 DB에서 모두 삭제한다. 갱신 작업은 사용자가 없으면 청구하지 않고 구독을 닫는다.
- **기존 권한:** 구매 기간이 끝나면 `users.planCode`(관리자가 부여한 플랜)로 돌아간다. 관리자 부여 플랜은 지우지 않는다.
  - `/api/session`의 `plan_code`는 실제 권한(entitlement)을 따른다.
- **테스트와 운영 분리**
  - 테스트 거래는 `pgMode:"test"`로 기록한다.
  - 운영 매출(`revenue.test_records`로 따로 셈)과, 운영 모드에서의 권한에는 넣지 않는다.
  - 운영 모드에서 키가 없으면 결제는 꺼진다(테스트 키로 대체하지 않는다).
- **보호**
  - 빌키는 `billingKeys/{uid}`에 AES-GCM으로 암호화해 둔다. 클라이언트 규칙상 접근할 수 없다.
  - 카드번호·빌키·authToken·signKey는 응답, 로그, 관리자 통계에 나오지 않는다.
  - 로그는 `payment_failed stage=…` 또는 `payment_failed gateway=…` 형태의 고정 코드만 남긴다.

### 14.5 설정

| 이름 | 용도 |
|---|---|
| `HWT_PAYMENTS` | `off`, `test`, `live` |
| `WELCOME_MID` / Secret `welcome-sign-key` | 1회 결제 MID와 사인키(test 모드 기본값은 매뉴얼의 `welcometst`) |
| `WELCOME_BILLING_MID` / Secret `welcome-billing-sign-key` | 빌링 MID와 사인키(test 모드 기본값은 `wpaybill01`) |
| Secret `billkey-encryption-key` | 빌키 암호화 키. base64로 인코딩한 32바이트. 운영에서는 필수 |
| `PAYMENTS_JOB_AUDIENCE`, `PAYMENTS_SCHEDULER_SA` | 갱신 작업 OIDC 토큰의 audience와 서비스 계정 이메일 |
| `PAYMENT_NOTICE_VERSION` | 결제 고지 버전(동의 대조용) |
| `HWT_PUBLIC_ORIGIN` | returnUrl과 P_NEXT_URL의 출처 |

- `deploy.sh`는 결제가 켜져 있을 때만 결제용 비밀값을 연결한다.
- Firestore 색인 2개가 추가됐다: `paymentOrders`(uid, createdAt↓), `subscriptions`(autoRenew, nextChargeAt). 운영에 아직 배포하지 않았다.

### 14.6 프론트(Codex) 인계

1. **`payment-preview.js` 교체:** 실제 `HWTAuth.api`로 `/api/payments/orders | orders/{id} | subscription | subscription/cancel | history`를 호출한다.
   - 기존 필드명(`order_id, status, amount, name, currency, start, end, next, cancelled`)은 유지했다.
   - `history`는 배열 그대로다.
2. **주문 요청**
   - `expected_amount`: 화면에 보인 금액
   - `idempotency_key`: 결제 버튼을 누를 때마다 `crypto.randomUUID()`로 새로 만든다. 재시도에는 같은 값을 보낸다.
   - 정기결제: `auto_renew_consent`에 체크한 금액, 주기, `notice_version`을 담는다. `notice_version`은 주문 응답이나 고지에 표시된 버전을 쓴다.
   - 409 `price_changed`가 오면 새 `amount`를 보여 주고 다시 동의를 받는다.
3. **`launchPayment(order)`**
   - **PC이고 `pg.pc`가 있을 때:** `pg.pc.script_url`을 불러온다. `pg.pc.form`의 모든 키를 hidden input으로 넣은 form(id 지정, action·submit 없음)을 만들고 `INIStdPay.pay(id)`를 호출한다. `/payments/close.html`에서 `pg.pc.close_script_url`을 불러와야 한다.
   - **모바일 또는 정기결제일 때:** `<form method="POST" action="{pg.mobile.action}" accept-charset="EUC-KR">`에 `pg.mobile.form`을 hidden으로 넣고 submit한다(페이지 이동).
     - 정기결제는 PC에서도 이 모바일 창을 쓴다. PC 브라우저에서 이 창이 정상적으로 열리는지는 웰컴페이먼츠 확인이 필요하다.
4. **복귀**
   - 서버가 `/pages/billing/#billing?payment=<oid>&result=paid|failed|confirming`으로 돌려보낸다.
   - 화면은 반드시 `GET /api/payments/orders/{oid}`의 `status`로 판단한다.
   - `confirming`이면 "확인 중"을 표시하고 재조회 버튼을 둔다.
5. **CSP:** `script-src`·`frame-src`에 `https://tstdpay.paywelcome.co.kr https://stdpay.paywelcome.co.kr`을 추가한다.
   - 모바일 창은 페이지 이동이라 `form-action`을 쓴다면 `https://tmobile.paywelcome.co.kr https://mobile.paywelcome.co.kr`도 허용한다.
6. **`/api/health`의 `payments`:** `off`이면 결제 버튼을 막고, `test`이면 "테스트 결제" 배지를 보인다.

### 14.7 운영자 준비

- **계약 확인:** 일반결제 MID(`wphaeda200`, 인증)와 **빌링 전용 MID**(별도 계약). 신용카드 빌링 사용 설정과 PAYAPI 빌링·취소 사용 요청도 필요하다.
- **웰컴페이먼츠에 물어볼 것**
  - PC 결제창에서 카드 빌키를 발급할 수 있는지(모바일 창을 PC에서 써도 되는지)
  - `card_bill=Y` 발급 단계에서 `P_AMT`가 실제로 청구되는지(우리는 발급만 하고 첫 청구는 billpay로 따로 한다고 가정했고, 테스트에서 확인해야 함)
  - 해외 IP 차단 여부, `buyertel` 자리값 허용 여부, 상품 구분(goodsType)
- **등록할 URL**
  - returnUrl: `https://factaiwrite.web.app/api/payments/welcome/return`
  - P_NEXT_URL: `https://factaiwrite.web.app/api/payments/welcome/mobile-return`
  - closeUrl: `https://factaiwrite.web.app/payments/close.html`
  - 노티 URL은 카드 결제에 쓰지 않는다(가상계좌 미사용).
- **요금제:** 확정 가격, `taxType`(예: 부가세 포함), `example:false`로 바꾼 버전, 환불 기준과 고지 버전
- **Secret Manager:** `welcome-sign-key`(입력됨), `welcome-billing-sign-key`, `billkey-encryption-key`를 넣고, Cloud Run 서비스 계정에 secretAccessor 권한을 준다.
- **Cloud Scheduler:** `POST https://<run.app>/api/payments/jobs/renew` 하루 1회, OIDC(서비스 계정 = `PAYMENTS_SCHEDULER_SA`, audience = `PAYMENTS_JOB_AUDIENCE`). **운영 활성화는 별도 승인 후 진행한다.**

### 아이디 회원의 Firebase 비밀번호 재설정

- 신규 아이디 가입은 실제 이메일로 Firebase Auth 계정을 생성한다. /api/session은 토큰의 이메일과 가입 이메일이 일치하는지 확인하고 UID에 아이디를 연결한다. 중복 아이디와 이메일은 Firestore 트랜잭션에서 재확인한다.
- 기존 아이디 로그인은 종전 가상 주소를 먼저 시도한다. 연결된 계정은 /api/auth/id-login이 Firebase에서 비밀번호와 UID를 확인한 뒤에만 실제 로그인 주소를 반환한다. 웹 SDK가 로그인 세션을 만든다. 요청 본문과 토큰을 로깅하지 않는다.
- 가상 주소로 가입한 기존 회원은 마이페이지에서 현재 비밀번호로 재인증하고 이메일 연결을 요청한다. Firebase 확인 링크를 사용한 뒤 같은 아이디로 다시 로그인해야 변경이 반영된다. 로그인할 수 없고 주소를 연결하지 않은 경우 1:1 문의로 안내한다. 비로그인 요청으로 인증 주소를 변경하지 않는다.
- /api/auth/recovery/email-link는 활성 아이디 회원의 등록 주소와 Firebase Auth 주소, UID를 대조한 뒤 Firebase 기본 PASSWORD_RESET 메일을 요청한다. 임시 비밀번호와 브라우저 등록 경로는 제거했다. 관리자 전용 초기화 기능은 별개다.
- resetMailLocks/{uid}에 발송 대기 시각을 보관한다. 성공 후 180초가 지나면 재전송할 수 있고 링크 유효기간은 Firebase가 관리한다. 메일 발송 실패 시 해당 요청의 잠금만 해제한다.
- 서버에서 Identity Toolkit 호출이 허용되는 같은 프로젝트의 HWT_FIREBASE_WEB_API_KEY를 사용한다. factaiwrite에 한해 미설정 시 Hosting 공개 초기화 구성을 사용한다. Firebase Authentication 이메일 템플릿에서 발신 도메인을 DNS 인증하고 적용해야 맞춤 발신 주소를 사용할 수 있다.
- 로컬 검증은 Firestore 에뮬레이터에서 qa.test_email_reset을 실행하고 브라우저에서 node --test qa/account_preview.test.mjs로 확인한다.

### 자진 탈퇴 후 재가입 제한

- 회원 탈퇴 시 프로필 삭제와 같은 트랜잭션에서 아이디, 현재 등록된 이메일, SNS 계정별 HMAC 대조값을 `rejoinBlocks` 문서 ID로 기록한다. 본문은 만료 시각만 담는다. 서버 전용 `serverKeys/rejoin` 키는 최초 탈퇴 시 생성하며 활성 제한이 있는 동안에는 삭제하거나 교체하지 않는다.
- 카카오·네이버는 제공사 식별자 기반 UID, Google·Apple은 제공사 고유 식별자를 대조한다. 이메일을 저장하지 않은 SNS 회원은 SNS 계정 기준으로 제한한다. 과거 탈퇴자는 소급하지 않는다.
- 가입 전 중복 확인과 최종 회원 생성 시 검사한다. 탈퇴 시각부터 168시간이 지나면 TTL 삭제 대기 중에도 가입할 수 있다. 운영 반영 시 `firestore.indexes.json`의 `rejoinBlocks.expireAt` TTL 설정을 적용하고 활성 상태를 확인한다. 처리방침과 가입 안내 변경도 함께 검토한다.
