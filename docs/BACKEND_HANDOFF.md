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
