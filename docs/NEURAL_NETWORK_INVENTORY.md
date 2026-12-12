# HWT 신경망 전체 목록 (실측)

- 측정일: 2026-12-08
- 측정 스크립트: `hwt_orchestrator/inventory.py`, `hwt_orchestrator/model_benchmark.py`
- 원자료: `qa/NEURAL_INVENTORY_20261208.json`, `qa/MODEL_BASELINE_20261208.json`
- 엔진 파일은 읽기만 했다. `MANIFEST.sha256`의 엔진 항목 349/349가 일치한다.

## 2026-12-12 기본 교정 실행 방식

아래 1~5절은 12월 8일 측정 기록이다. 현재 기본 교정은 원본 엔진의 규칙 제안을 유지하고, 별도 검증 단계에서 다음 다섯 모델을 사용한다. 보유한 모든 가중치를 동시에 적용하거나 호출 비율을 설정하지 않는다.

| 모델 | 기본 교정에서 실행하는 조건 | 파라미터 |
|---|---|---:|
| edit_router_v32 | 검사 구간마다 편집 유형 확률을 계산한다. 이 확률로 전문 모델을 생략하지 않는다. | 98,548 |
| gap_editor:r5 | 검사 구간마다 띄어쓰기·맞춤법 후보를 만든다. | 53,125 |
| attention_editor_v23 | 같은 구간에서 병렬로 실행한다. 허용 경로가 원문뿐이면 원시 예측에서 조사 수정만 검증한다. | 76,321 |
| semantic_pair_v24 | 규칙 검증을 통과한 개별 수정의 의미 변경 위험을 검사한다. 0.5 이상은 제외한다. | 53,547 |
| editorial_rank_v50 | 원본 엔진의 규칙 후보 및 추가 검증을 통과한 후보에 점수를 매긴다. | 74,313 |

다섯 모델이 모두 참여하면 중복 없는 구성 파라미터 합계는 355,854개다. 비교할 후보가 없는 문서에서는 실제 호출한 모델만 집계한다. 기본 교정에서는 문장 생성기를 사용하지 않는다.

- 인용문, 괄호 안의 글, 주소, 사용자 보호 표현 등을 제외한 구간을 원문 인덱스 기준으로 검사한다. 한 구간의 원문을 최대 176자로 제한해 교정 중 삽입할 여유를 둔다. 짝이 맞지 않는 구분 기호는 기존 엔진의 전체 보호 정책을 따른다.
- 같은 수정은 합치고 위치가 겹치지 않는 제안은 함께 남긴다. 기존 엔진의 제안을 우선한다. 추가 검사의 문맥 규칙 단독 제안은 출처를 규칙으로 표시한다. 기본 설정에서 추가 제안은 직접 선택해야 적용된다.
- 응답의 `neural_execution.coverage`는 추가 검사만 집계한다. `candidates = duplicates + rejected + accepted`이며 `rejection_counts`에서 제외 사유를 확인한다. 집계에는 문서 내용이 없다.

### 합성 문서 회귀 점검

운영 가중치가 있는 별도 환경에서 `HWT_GAP_VERSION=gap_editor:r5`로 설정한 후 `python -m qa.review_coverage_benchmark`를 실행한다. 공개 저장소에는 운영 가중치 전체가 없으므로 일반 검증에는 `python -m unittest qa.test_review_coverage`를 사용한다.

| 모든 제안을 반영한 결과 | 변경 전 5899559 | 변경 후 |
|---|---:|---:|
| 오류 문서에서 기대 문장과 완전 일치 | 3/16 | 14/16 |
| 정상 문장 유지 | 60/60 | 60/60 |

개발용 합성 예시로 측정한 회귀 결과다. 실제 이용자 문서의 정확도를 추정하지 않는다. ‘몇일 동안 준비했습니다.’와 ‘회사은 성장했습니다.’는 의미 변경 위험 판정으로 수정 후보가 제외됐다.

## 1. 요약

| 항목 | 실측값 |
|---|---|
| 체크포인트 파일 (`weights.pt`) | 35개 |
| 로드 성공 / 추론 성공 | 35 / 35 |
| 가중치가 완전히 같은 중복 쌍 | 2쌍 (`baseline_42_v26 = jamo_aug_42_v23`, `baseline_73_v26 = jamo_aug_73_v23`) |
| 고유 가중치 세트 | 33개 |
| 고유 세트 파라미터 합계 | **2,178,004** |
| 35개 파일 단순 합계 (중복 포함) | 2,255,502 |
| 레거시 JSON 랭커 (`editorial_ranker.json`) | 72 |
| 12월 8일 측정 당시 서비스에서 추론에 참여한 모델 | editorial_rank_v50 (74,313), style_generator_v50 (143,083, 체크박스를 켰을 때) |

- 파라미터 수는 엔진 클래스로 실제 인스턴스를 만든 뒤 `sum(p.numel())`로 셌다. 학습 가능 파라미터 수도 전체와 같다.
- 마스터 프롬프트의 "주요 3개 합계 315,944"는 실측과 일치한다. 내역은 74,313 + 143,083 + 98,548이다.

## 2. 계열별 목록

| 계열 | 체크포인트 (파라미터) | 클래스 · 구조 | 입력 → 출력 | 역할 |
|---|---|---|---|---|
| neural_editor v2.0 | neural_editor_v20 (31,269) | `NeuralEditor` · 문자 BiGRU 액션 태거 | 한 줄 1~180자 → 문자별 KEEP/DELETE/EMIT 액션 → 후보 문장 | 조사·철자 교정 |
| morph v2.2 | morph_editor_v22 (41,125), morph_ablation_jamo_v22 (38,749), morph_ablation_character_v22 (31,269) | `MorphEditor` · 형태 특징 BiGRU | 문장 → 허용 경로(`legal_paths`) 점수 | 조사 선택 (을/를 등) |
| attention v2.3 | attention_editor_v23 · attention_base_42 · attention_aug_73 (각 76,321), jamo_base_42 · jamo_aug_42 · jamo_aug_73 (각 38,749) | `AttentionEditor` · 상대 위치 어텐션 + BiGRU | 위와 같음 | 조사 선택 |
| semantic v2.4 | semantic_pair_v24 · semantic_pair_73 (각 53,547), semantic_features_42 (915) | `SemanticModel` · 쌍 분류기 | (원문, 후보) → equivalent / changed / insufficient 확률 | 의미 변경 검증 |
| constrained v2.6 | constrained_editor_v26, combined_73, baseline_42, baseline_73 (각 38,749) | `AttentionEditor` (어텐션 없음) | 경로 점수 | 보존 제약 학습 실험 |
| adaptive v2.7 | adaptive_42 · adaptive_73 · copy_42 · grammar_42 · structural_42 (각 38,749) | 같음 | 경로 점수 | 보조 손실 실험 |
| extended v2.8 | extended_42_v28 · extended_73 (각 41,012) | `ExtendedEditor` · 자모 BiGRU, 12개 액션 | 문장 → 액션 → 후보 | 철자 교정 (되/돼, 됬/됐 등) |
| gap v2.9 | gap_42_v29 · gap_73 (각 50,468) | `GapEditor` · 액션 + 공백 삽입 | 문장 → 후보 | 띄어쓰기와 철자 |
| pointer v3.0 | pointer_42_v30 · pointer_73 (각 135,371) | `PointerEditor` · seq2seq 포인터-생성기 | 문장 → 자유 생성 문장 | 문장 재작성 |
| coverage v3.1 | coverage_42 · coverage_73 · control_42 · control_73 (각 135,371) | `CoverageEditor` · 포인터 + 커버리지 | 위와 같음 | 반복 생성 억제 실험 |
| router v3.2 | edit_router_v32 (98,548) | `EditRouter` · n-gram 해시 MLP | 문장 → identity / gap / grammar / structure 확률 | 편집 유형 분류, 전문 모델 선택 |
| editorial_rank v5.0 | editorial_rank_v50 (74,313) | `EditorialRank` · 특징 MLP | (원문, 후보, 장르) → 0~1 점수 | 규칙 후보 순위 |
| style_generator v5.0 | style_generator_v50 (143,083) | `PointerEditor` | 문장 → 자유 생성 문장 | 문체 재작성 |

seed 42와 73 체크포인트는 같은 실험을 두 번 돌린 재현용 쌍이다. 서비스에서 두 개를 모두 돌려 파라미터 수를 부풀리지 않는다. 다만 앙상블 투표로 품질이 실제로 오르는 것이 측정되면 함께 쓸 수 있다.

## 3. 기준 성능 (엔진 자체 벤치마크)

- 대상: `neural_benchmark_v20~v32`와 `editorial_benchmark_v50`에서 원문이 겹치지 않는 350문장. 이 중 207문장이 수정이 필요한 문장이다.
- **주의:** 이 문장들은 개발자가 패턴에 맞춰 만든 합성 문장이고, 일부는 학습 데이터와 형태가 비슷하다. 실제 사용자 글에서는 이보다 낮게 나온다고 봐야 한다.
- 열 정의
  - fix: 수정이 필요한 문장을 정답대로 고친 비율
  - keep: 고칠 필요가 없는 문장을 그대로 둔 비율
  - harm: 원문도 정답도 아닌 문장으로 바꾼 비율

| 모델 | fix | keep | harm | 종료율 | p50 |
|---|---|---|---|---|---|
| gap_42_v29 | **0.639** | 0.846 | 0.101 | 1.000 | 0.4ms |
| gap_73_v29 | 0.600 | 0.874 | 0.112 | 1.000 | 0.4ms |
| extended_42_v28 | 0.517 | 0.916 | 0.075 | 1.000 | 0.4ms |
| v22~v27 경로형 19개 | 0.429 (모두 같음) | 1.000 | 0.000 | 1.000 | 0.01ms |
| neural_editor_v20 | 0.371 | 0.643 | 0.247 | 1.000 | 0.4ms |
| coverage_42_v31 | 0.600 | 0.301 | 0.480 | 0.997 | 1.5ms |
| pointer_42_v30 | 0.585 | 0.266 | 0.509 | 0.997 | 1.3ms |
| style_generator_v50 | 0.561 | 0.231 | 0.532 | 0.977 | 1.4ms |
| pointer_73_v30 | 0.273 | 0.182 | 0.761 | 1.000 | 1.3ms |

해석:

1. **v22~v27 경로형 19개는 결과가 모두 같다.**
   - 이 모델들은 엔진 규칙 `legal_paths`가 후보 경로를 두 개 이상 만들 때만 그중 하나를 고른다.
   - 경로가 하나뿐이면 신경망을 호출하지 않고 원문을 그대로 돌려준다(p50 0.01ms).
   - 그래서 고치는 범위를 정하는 것은 규칙이고, 신경망은 그 안에서 고르기만 한다. 파라미터가 달라도 결과가 같은 이유다.
2. **gap과 extended는 띄어쓰기·철자 교정에서 가장 쓸 만하다.** 다만 고칠 필요가 없는 문장도 10% 안팎은 잘못 바꾼다. 서비스에 넣으려면 검증 계층이 반드시 필요하다.
3. **자유 생성형 (pointer, coverage, style_generator)은 절반 넘게 문장을 훼손한다.** 같은 단어를 반복하거나 문장을 생략한다. 후보를 모으는 용도로만 쓰고, 검증을 통과한 것만 제안해야 한다.
4. **라우터 (edit_router_v32)는 거의 항상 identity를 고른다.**
   - 프로브 3문장에서 identity 확률이 0.94~1.00이었다.
   - 라우터는 threshold 0.9 이상일 때만 경로를 정한다. 이 때문에 전문 모델로 넘기는 경우는 대부분 엔진 규칙 힌트에서 나온다.

## 4. 학습 데이터 현황

| 파일 | 행 수 | 출처 |
|---|---|---|
| editorial_corpus_v50.jsonl | 1,152 | `synthetic_developer`, 사람 검수 없음 |
| semantic_train/validation/test_v24 | 816 / 204 / 272 | 합성 |
| neural_train_v20.jsonl | 540 | 합성 |
| extended_train_v28.jsonl | 300 | 합성 |
| pointer_train_v30.jsonl | 100 | 합성 |
| neural_protection_train_v23.jsonl | 96 | 합성 |

편집 학습 데이터는 전부 합쳐 약 2천 행이고 모두 개발자가 만든 합성 문장이다. 재학습으로 품질을 올리려면 이 데이터 부족이 가장 큰 병목이다. 자세한 내용은 TRAINING_SPECIFICATION 문서에서 다룬다.

## 5. 서비스 활용 판정

| 모델 | 판정 | 근거 |
|---|---|---|
| editorial_rank_v50 | 사용 (현행) | 규칙 후보와 신경망 후보 모두에 점수를 매긴다 |
| edit_router_v32 | 사용 (신규) | 문장별 편집 유형 판단. 실행 여부와 확률을 응답에 기록한다 |
| gap_42_v29 | 사용 (신규) | 띄어쓰기·철자 후보 생성 |
| extended_42_v28 | 사용 (신규) | 철자 후보 생성. keep 0.916으로 가장 보수적이다 |
| attention_editor_v23 | 사용 (신규, 대표 1개) | 조사 경로 선택. 경로형 19개는 결과가 같아서 대표 하나만 실행한다 |
| semantic_pair_v24 | 사용 (신규) | 모든 신경망 후보의 의미 변경 교차 검증 |
| style_generator_v50 / coverage_42_v31 | 조건부 | 후보 수집만 하고 엄격하게 검증한다. 재학습 대상 |
| seed 73 쌍, 실험 변형 (copy, structural, control 등) | 미사용 (보관) | 재현용 또는 실험용. 앙상블 효과가 측정되기 전에는 실행하지 않는다 |
| pointer_73_v30 | 미사용 | harm 0.761 |
