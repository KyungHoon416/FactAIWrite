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
- **수집 범위:** 공급자의 회원번호만 쓴다. 이름·이메일·생년월일·전화번호는 요청하지 않는다(처리방침 제3조의 필수 항목에 해당).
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

## 14. 웰컴페이먼츠 1회 결제 (2026-12-11, 테스트 MID)

`web_starter/payments.py`는 웰컴페이먼츠 웹 표준 결제창(PC Web 매뉴얼 v1.10.16과 Python 샘플)으로 **이용권(1회 결제)**을 처리한다. 정기결제는 빌링 전용 MID와 별도 계약이 필요해서 아직 구현하지 않았다(`mode: recurring` → 501).

**흐름**
1. `POST /api/payments/orders`
   - 서버가 `plans/{code}.prices[cycle]`로 금액을 정한다. 브라우저가 보낸 금액은 받지 않는다(422).
   - `paymentOrders/{oid}`(status `created`)를 만든다.
   - 결제창 폼 값을 돌려준다. `signature`는 `sha256(mKey&oid&price&timestamp)`, `mKey`는 `sha256(signKey)`다. signKey 자체는 서버 밖으로 나가지 않는다.
2. 프론트가 `pg.script_url`(INIStdPay.js)을 불러와 `form` 값으로 숨은 폼을 만들고 `INIStdPay.pay(formId)`를 호출한다. 카드 정보는 PG 결제창에서만 입력한다.
3. PG가 `returnUrl`(`/api/payments/welcome/return`)로 인증 결과를 form POST한다. 서버는 다음 순서로 처리한다.
   - `resultCode=0000`, `mid`가 일치하는지, `authUrl`·`netCancelUrl`이 `https://*.paywelcome.co.kr`인지 확인한다(SSRF 차단).
   - 주문이 30분 이내이고 `created` 상태인지 확인한 뒤, 트랜잭션으로 1회만 선점한다(`approving`).
   - 승인 API에 `mid, authToken, price, timestamp, signature(authToken&timestamp), charset, format=JSON`을 보낸다.
   - 결과의 `resultCode=0000`, `MOID=oid`, `TotPrice=주문 금액`, `authSignature`(샘플의 tstamp 끝자리 규칙)를 모두 확인한다.
   - 한 트랜잭션으로 `payments/{tid}`(status `paid`)를 만들고, `subscriptions/{uid}`(status `active`, `autoRenew:false`, `currentPeriodEnd`)를 기록하고, 주문을 `paid`로 바꾼다. 그다음 권한(entitlement)을 갱신한다.
     - 같은 플랜의 이용 기간이 남아 있으면 그 끝에서 연장하고, 아니면 지금부터 계산한다.
   - 승인 이후 검증·기록 중 하나라도 실패하거나 승인 결과를 알 수 없으면 `netCancelUrl`로 **망취소**한다. 그래서 돈만 빠지고 이용권이 없는 상태는 생기지 않는다.
   - 결과에 따라 `/pages/billing/#billing?payment=<oid>&result=paid|failed`로 303 응답을 보낸다.
4. 결과 화면은 `GET /api/payments/orders/{oid}`의 `status`(`paid`)로만 완료를 표시한다.

**게이트웨이 예외:** PG가 보내는 교차 출처 form POST를 받으려고, `POST /api/payments/welcome/return` **한 경로만** 같은 출처 확인을 건너뛰고 `application/x-www-form-urlencoded`를 받는다. Host·크기·시간·요청 수 제한은 그대로이고, 다른 경로는 기존과 같다(테스트로 확인).

**기록**
- 저장하는 것: 금액, 플랜, 주기, `tid`, 결제수단 구분. 카드번호(마스킹된 값 포함), authToken, signKey는 저장하지도 로그에 남기지도 않는다.
- 실패할 때는 stderr에 `payment_failed stage=… reason=<코드>` 한 줄만 남긴다.

**설정**

| 값 | 위치 |
|---|---|
| `HWT_PAYMENTS` | `off`(기본) · `test`(테스트 서버, 기본 테스트 MID `welcometst`) · `live`. `deploy.sh`는 운영 값을 유지한다 |
| `WELCOME_MID` | 운영 MID(예: `wphaeda200`). `test`에서 비우면 매뉴얼의 공개 테스트 MID를 쓴다 |
| `WELCOME_SIGN_KEY` | Secret Manager `welcome-sign-key`. `live`인데 MID나 키가 없으면 결제는 꺼진다(테스트 키로 대체하지 않음) |
| `HWT_PUBLIC_ORIGIN` | returnUrl·closeUrl의 출처(기본 `https://factaiwrite.web.app`) |

**프론트엔드(Codex)가 할 일**
- Hosting CSP에 다음 주소를 추가한다.
  - `script-src`, `frame-src`: `https://tstdpay.paywelcome.co.kr https://stdpay.paywelcome.co.kr`
- `web_starter/static/payments/close.html`을 만든다. 내용은 `pg.close_script_url` 스크립트만 불러오는 페이지다(샘플 close.html과 같음). 결제창에서 취소했을 때 오버레이를 닫는다.
- `launchPayment`
  - `pg.script_url`을 불러온다.
  - `form`의 모든 키를 hidden input으로 만들어 `<form id>`에 넣는다. action과 submit은 붙이지 않는다.
  - `INIStdPay.pay(id)`를 호출한다.
- 결과 화면은 `#billing?payment=<oid>&result=…`를 읽고 `GET /api/payments/orders/{oid}`로 최종 상태를 확인한다.

**운영 전환 전 확인**
- 테스트 결제 1건을 끝까지 진행한다(결제 → 기록 → 권한 → 망취소 경로).
- 웰컴페이먼츠에 해외 IP 차단 여부를 확인한다.
- 상품 구분(goodsType)을 확인한다.
- `buyertel`은 PG 필수값이다. 지금은 회원 전화번호를 수집하지 않아서 `010-0000-0000`을 보낸다. PG가 이 값을 허용하는지 테스트에서 확인한다.
- 환불은 아직 관리자 기능이 없다. PAYAPI의 취소·환불로 별도 구현한다.

