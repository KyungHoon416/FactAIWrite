# HWT 로컬 서비스 API 계약

기준: 2026-12-06 (Asia/Seoul), 서비스 0.2.0, 고정 엔진 5.0.0. 서비스 계약은 `contracts/service.openapi.json`이며 실제 `web_starter.app.app.openapi()`에서 생성한다. 기존 `contracts/engine.openapi.json`은 연구용 엔진 전체 계약으로, 서비스에서 노출하는 경로가 아니다. `/docs`, `/redoc`, `/openapi.json`은 제공하지 않는다. 0.2.0은 기존 로컬 생성 모델의 실험 제안을 연결한 버전이며, 변경 범위와 패키징은 `docs/11_GENERATION_INTEGRATION.md`를 따른다.

## 실행 경계

기본 주소는 `http://127.0.0.1:8000`이다. `127.0.0.1`로만 실행하고 같은 출처의 화면에서 호출한다. 로컬 명령행 클라이언트는 Origin 없이 JSON POST를 보낼 수 있다. Origin을 보내는 경우 요청의 scheme과 Host에 정확히 일치해야 한다. `localhost`, `127.0.0.1`, IPv6 `[::1]` Host 및 유효한 포트만 허용하고 실제 연결 상대도 loopback이어야 한다. 운영 프록시·다중 서버용 설정은 없다.

온라인 체험판(`https://factaiwrite.web.app/api/...`)은 `HWT_DEPLOYMENT=hosted`로 실행된다. 연결 상대가 loopback일 필요는 없지만 Host는 `HWT_ALLOWED_HOSTS`, POST의 Origin은 **필수**이며 `HWT_ALLOWED_ORIGINS`(https만)에 정확히 일치해야 한다. 허용 목록이 비어 있으면 프로세스가 시작되지 않는다. `/api/health`의 `mode`는 `hosted_demo`다. 그 밖의 요청·응답 계약은 같다.

| 메서드·경로 | 입력 | 성공 응답 |
|---|---|---|
| `GET /api/health` | 없음 | 프로세스 생존, 엔진·서비스 버전, 비활성 수집 상태 |
| `POST /api/review` | 원문·문서 유형·구조 옵션·보호 용어·생성 모드 | 원문과 미확정 편집 제안, 원문 해시, Unicode offset, 제한 검증 |
| `POST /api/accept` | review와 동일한 입력·옵션, 원문 해시, 선택 ID | 서버가 재계산·재검증한 결과와 반영된 제안 |

인증, 계정, 결제, 분석·학습 피드백 API는 없다. `clre.api`를 마운트하지 않고 정적 파일은 `web_starter/static`만 제공한다. 클라이언트 상태와 API 응답에는 원문이 필요하지만 서버 파일·DB·로그·분석 도구에 저장하지 않는다. 처리 중 메모리와 사용자가 선택한 클립보드는 별도 경계이며 메모리의 물리적 즉시 삭제를 보장하지 않는다.

## 요청 스키마

`Content-Type: application/json`이 필수다. 알려지지 않은 필드는 422로 거부한다. `use_router`와 `use_generator`는 요청에 넣을 수 없으며 기존 엔진을 호출할 때 false로 고정한다. 서비스가 추가한 `generation_mode`를 통해 로컬 생성 모델의 실험 제안만 요청할 수 있다.

| 필드 | 형식·기본값 | 제약 |
|---|---|---|
| `text` | 필수 문자열 | Unicode code point 1~20,000자, 공백만 있는 입력 불가, 정상 UTF-8 인코딩 가능 |
| `genre` | 문자열, `general` | `resume`, `business`, `academic`, `general` |
| `allow_structure` | boolean, `false` | 문자열 `"false"`나 숫자로 대체 불가. false이면 모든 구조 제안을 제외 |
| `generation_mode` | 문자열, `off` | `off`, `suggest`. suggest는 기존 로컬 모델이 만든 후보를 실험 제안으로 검토. 자동 적용 없음 |
| `required` | 문자열 배열, `[]` | 최대 100개, 각 항목 1~20,000자이고 원문에 그대로 존재해야 함 |
| `source_sha256` | accept 필수 문자열 | 원문 해시 64자리 소문자 16진수, 현재 원문과 일치 |
| `selected_ids` | accept 필수 문자열 배열 | 최대 2,000개, 각 ID 24자리 소문자 16진수, 중복·미등록·이전 옵션 ID 불가 |

`text`와 `required` 문자열을 서비스가 임의로 trim하거나 정규화하지 않는다. 프런트엔드 입력/옵션 변경 시 이전 결과와 ID를 폐기해야 한다. required 항목과 순서, generation_mode도 review와 accept에서 동일하게 보낸다. 20,000자 한도와 별도로 JSON 전체 본문 크기 제한이 적용된다.

review 예시:

```json
{
  "text": "실무 경험을 축적했습니다. 자료를 검토하여 전달했습니다.",
  "genre": "resume",
  "allow_structure": false,
  "generation_mode": "off",
  "required": []
}
```

해당 합성 예문은 생성 모드를 끈 실제 엔진에서 2개 제안을 반환한다. accept에는 응답의 `source_sha256`와 사용자가 선택한 `edits[].id`를 사용한다. ID나 해시를 클라이언트에 고정하지 않는다. 생성 제안은 사용자 검토를 위한 별도 유형이며 처음부터 체크하지 않는다.

## 응답 및 상태 전이

### review

- `original`과 `output`은 항상 원문이며 `applied=false`다. `preview`는 기본 선택된 규칙 제안만 반영한 미확정 결과다. 미선택 생성 제안은 포함하지 않는다.
- `status=review_required`: 검토할 제안이 있다. 자동 적용을 뜻하지 않는다.
- `status=unchanged`: 제안이 없거나 현재 옵션에서 허용되는 제안이 없다. 정상 원문 유지다.
- `status=rolled_back`: 제한 검증 실패로 원문을 유지하고 제안을 비운다.
- `edits`: `id`, `start/end`, `original/replacement`, `reason/rule`, `structure`, `unit/paragraph`, `preview_start/preview_end`, `source`, `default_selected`를 포함한다. `source=rule`은 기본 선택, `source=generator`는 기본 미선택이다. 생성 제안은 `rule=neural_generation`, `requires_human_review=true`로 식별한다.
- 미선택 생성 제안의 `preview_start/preview_end`는 `null`이다. 실제 생성 결과는 해당 제안의 `replacement`에서 읽고, 선택 시 원문 `start/end`로 미확정 미리보기를 계산한다.
- `units`, `context`, `checks`, `changed_units` 등의 기존 진단 정보는 기본 규칙 미리보기를 기준으로 한다. 생성 제안 수는 `generation.suggested`에서 읽는다. `checks`는 일부 수치·표현·변경 조합에 대한 제한적 검사다.

### accept

서버는 동일 원문과 옵션으로 제안을 다시 계산하고 ID·원문 해시·선택 조합을 검증한다. `status=user_selected`이며 `checks`가 모두 true인 응답을 확인한 뒤 결과를 확정한다. 실제 변경이 있으면 `applied=true`다. 빈 선택은 `status=user_selected`, `applied=false`, 원문 `output`으로 성공할 수 있으며 원문 유지 확인으로 취급한다. `status=rolled_back`이면 원문을 유지하고 복사할 편집 결과를 확정하지 않는다.

`generation_mode=suggest`에서는 모델을 다시 실행해 제안 목록을 재구성하고, 선택한 생성 후보를 다시 검사한다. 같은 원문 구간의 규칙 제안과 생성 제안은 대안일 수 있으므로 동시에 선택할 수 없다. 중첩 선택은 422다. 생성 실행의 장애로 선택 ID를 재검증할 수 없으면 503이며 임의의 대체 문장을 적용하지 않는다. 성공한 accept의 `preview_start/preview_end`는 실제 출력의 정수 위치로 채워진다.

출력은 `output`, 실제 반영된 `edits`, `checks`, `applied`, `semantic_equivalence_verified`다. 성공 여부를 HTTP 200 하나로 판정하지 않는다. 오류·시간 초과·오래된 응답으로 기존 확정 결과를 덮어쓰지 않는다.

### offset과 안전한 표시

`start/end`와 정수값인 `preview_start/preview_end`는 Python Unicode code point 기준의 반열린 구간이다. 미선택 생성 제안의 null 미리보기 위치를 숫자로 취급하지 않는다. 브라우저에서는 `Array.from(text)`로 처리해 이모지 앞뒤 위치를 맞춘다. 원문과 replacement는 HTML이 아닌 텍스트 노드로 표시한다. 검토 미리보기에는 선택된 제안을 반영하고, 최종 출력은 accept 응답을 사용한다.

`semantic_equivalence_verified=false`는 전 단계에서 유지한다. `rank_score`, 제안 수, checks 통과를 정확도·신뢰도·작성자 판정·완전한 의미 동등성으로 해석하지 않는다. 긴 문장 단위 600자 초과 등 엔진에서 건너뛴 내용은 `units[].status`로 구별하며 서비스는 이를 성공적인 교정으로 주장하지 않는다.

## 생성 모드의 상태·제한

review에는 `generation_mode`, `service_version`, `generation`이 추가된다. `generation`에는 다음 실행 정보가 포함된다.

| 필드 | 의미 |
|---|---|
| `status` | `disabled`, `complete`, `partial`, `budget_exceeded`, `unavailable` |
| `mode` | 요청의 `off` 또는 `suggest` |
| `attempted`, `suggested`, `rejected`, `skipped` | 해당 요청의 생성 시도·노출 제안·거부·건너뜀 집계. 품질 정확도 아님 |
| `model_version` | `style_generator_v50` |
| `model_sha256` | weights 파일과 metadata 파일의 이름·내용을 함께 해시한 식별자. 로드 불가 시 null일 수 있음 |
| `limit`, `max_unit_chars` | 최대 12개 생성 시도, 문장당 최대 180자 |
| `budget_seconds`, `call_timeout_seconds` | 요청의 생성 단계 예산 6초, 한 번의 생성 응답 대기 최대 2초 |
| `failure` | 장애가 없으면 null, 그 외 `timeout`, `busy`, `model_unavailable` |
| `rejection_counts`, `skip_counts` | 사유별 개수. 원문·생성 문자열 대신 집계만 포함 |
| `semantic_equivalence_verified`, `human_review_required` | 항상 false, true |

생성기는 worker 1개·대기열 0개로 실행한다. 생성 timeout 이후에도 실제 작업이 끝날 때까지 슬롯을 점유한다. 이 제한은 기존 서비스 전체 worker 2개·응답 대기 30초 제한 안에서 동작한다.

보호 구간·위험 표현·보호 용어가 포함된 문장, 180자 초과 문장 등은 생성에서 제외한다. 후보의 종료 여부, UTF-8 표현 가능 여부, 길이 비율(0.65~1.35), 반복, 내용 어간의 개수, 단독 기능 표현·조사·연결어미 특징, 시간·관계 표지, 제한적 시제/극성 특징, 구조 옵션, 문자 유사도(공백 제거 기준 0.72 이상), 기존 표면·문맥 검사를 확인한다. 어간과 문법 특징 비교는 제한된 표면 휴리스틱이며 완전한 형태소·의미 분석이 아니다. 기존 규칙의 결과와 같은 후보는 중복으로 노출하지 않는다. 후보의 단어를 서비스가 다른 문장으로 고쳐 끼워 넣지 않는다.

생성 장애나 예산 초과로 일부 후보를 얻지 못해도 review는 기존 규칙 제안과 상태 정보를 HTTP 200으로 반환할 수 있다. HTTP 200만으로 생성 성공을 판단하지 않는다. 기본 규칙 엔진 자체의 장애는 기존과 같이 503이다. suggest 모드의 ID는 서비스/엔진 버전, 원문 해시, 문서 유형, 구조 옵션, 보호 용어, 생성 모드, 모델 식별자, 편집 내용·출처에 묶인다. 원문·옵션·모델이 바뀌면 재분석한다.

실제 로컬 모델의 연결을 확인한 합성 예시는 `자료를 검토해서 전달했습니다.` → `자료를 검토해 전달했습니다.`이다. off에서는 규칙 제안이 없고, suggest에서는 기본 미선택 생성 제안이 노출된다. 검토 응답의 `preview`는 원문이며, 해당 ID를 선택해 accept가 성공해야 편집문을 확정한다. 한 예시의 동작 확인은 일반 품질 개선의 증거가 아니다.

## 구조 변경 옵션의 서비스 보강

동결 엔진 v5.0의 `review_frame`와 `nominal_frame` 규칙은 `allow_structure=false`에서도 `structure=true` 후보를 만든다. 합성 문장 `결제 내역 검토를 실시했습니다.` 및 `결제 내역에 대한 검토를 진행했습니다.`에서 확인했다. 엔진 원본은 수정하지 않았다.

서비스는 false일 때 구조 후보를 제외한 ID를 **기존 엔진 accept**에 다시 전달해 미리보기와 checks를 검증하고 `edits`, `preview`, `status`, `units`, `changed_units`를 일치시킨다. 원문/output과 applied=false는 유지한다. accept에서도 숨겨진 구조 후보 ID를 직접 전달하면 422로 거부한다. true일 때는 기존 엔진의 구조 제안과 적용을 허용한다. 이 정책은 구조 후보가 있는 review 및 false 옵션의 accept에 추가 엔진 계산 비용을 발생시킨다. 원래의 `candidate_count` 등 연구 진단 수치는 표시 가능한 제안 수와 같지 않을 수 있다.

## 제한과 오류

모든 응답에는 `Cache-Control: no-store`, CSP, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`와 장치 권한 제한을 붙인다. 오류는 `{"detail":"안전한 한국어 안내 문구"}` 형식이며 입력값·예외 원문·traceback을 포함하지 않는다.

| HTTP | 의미 | 클라이언트 동작 |
|---|---|---|
| 400 | 잘못되거나 모호한 Content-Length | 올바른 HTTP 클라이언트로 재요청 |
| 403 | 로컬 연결/Host/Origin 정책 위반 | 같은 로컬 출처에서 호출 |
| 408 | 전체 요청 본문 수신 10초 초과 | 입력을 보존하고 재시도 안내 |
| 413 | JSON 전체 본문 256 KiB 초과 | 본문과 보호 용어 크기 줄이기 |
| 415 | JSON 이외의 Content-Type | JSON으로 호출 |
| 422 | 입력, 해시, ID, 보호 용어, 구조 옵션 검증 실패 | 원문/옵션 확인 후 재분석 |
| 429 | 프로세스 전체 POST 60회/60초 초과 | `Retry-After: 60` 확인, 반복 제출 방지 |
| 500 | 예외적인 서비스 응답 처리 실패 | 원문을 유지하고 오류 안내 |
| 503 | 모델/엔진 장애, 수신·엔진 동시성 한도, 응답 시간 초과 | 원문을 유지하고 잠시 후 재시도 |

본문 수신은 동시에 4개, 엔진은 worker 2개·대기열 0개다. chunked 요청도 누적 바이트를 검사한다. 빈도 집계에는 시각만 보관하고 IP·본문·해시를 저장하지 않는다. `health`는 빈도 제한에 포함되지 않지만 모델 로드 성공을 증명하지 않으며 실제 review로 모델 가용성을 확인해야 한다.

엔진 응답 대기 한도는 30초다. Python worker는 HTTP timeout 또는 클라이언트 취소와 함께 강제 종료되지 않는다. 실제 작업 종료까지 슬롯을 유지하므로 계속 시간 초과한 요청이 무제한 쌓이지 않는다. 작업이 영구 정지하면 서버 재시작이 필요하다. 공개 운영용 분산 제한·프로세스 격리·인증·TLS를 구현했다는 의미가 아니다.

## 재생성·검증

저장소 루트에서 다음 명령으로 실제 앱 스키마를 다시 저장한다.

```sh
.venv/bin/python - <<'PY'
import json
from pathlib import Path
from web_starter.app import app
Path('contracts/service.openapi.json').write_text(
    json.dumps(app.openapi(), ensure_ascii=False, indent=2) + '\n'
)
PY
.venv/bin/python -m unittest qa.test_gateway_security -v
```

계약 검사는 저장한 스키마와 실행 코드의 일치, 정확히 3개 경로, 실제 health/review/accept/오류 응답의 모델 적합성을 확인한다. 보안 검사는 입력 정제, 수신 크기·시간, 빈도, timeout 이후 작업 슬롯, 비공개 경로와 구조 옵션 우회를 포함한다. 최종 전체 검사·성능 결과는 별도 QA 기록을 따른다.
