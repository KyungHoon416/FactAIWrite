# HWT 전체 아키텍처 (Backend & Full Neural Integration)

- 작성일: 2026-12-08
- 기준 문서: 마스터 프롬프트, `docs/NEURAL_NETWORK_INVENTORY.md`

## 0. 원칙

1. `hwt_engine_v50/`는 읽기만 한다. 작업 전후에 SHA-256을 비교한다 (`MANIFEST.sha256`의 엔진 항목 349개).
2. 새 코드는 `hwt_orchestrator/`에 두고, 재학습 가중치는 `model_store/`에 둔다. 엔진 클래스를 import해서 재사용한다.
3. 수정 후보는 HWT 엔진 규칙과 HWT 신경망만 만든다. 외부 LLM 문장은 쓰지 않는다.
4. 모든 후보는 검증을 통과해야 미리보기에 들어간다. 적용(accept)할 때 서버에서 다시 검증한다.
5. "로드됨"과 "추론 참여"를 따로 기록한다. 실행하지 않은 모델은 실행하지 않았다고 반환한다.

## 1. 전체 시스템 구성도

```mermaid
flowchart LR
  subgraph Client["프론트엔드 (ChatGPT 담당)"]
    UI[web_starter/static]
  end
  subgraph Hosting["Firebase Hosting"]
    H[/api/** rewrite/]
  end
  subgraph CloudRun["Cloud Run · hwt-api (추론 전용)"]
    API[FastAPI web_starter/app.py]
    ACC[accounts / members]
    ORC[hwt_orchestrator.Orchestrator]
    ENG[(hwt_engine_v50 읽기 전용)]
    REG[(model_store + registry.json)]
  end
  subgraph Data["Firestore"]
    FS[(users · docs · quota · feedback · model_releases)]
  end
  subgraph Train["학습 환경 (분리)"]
    TJ[로컬 CPU 또는 Cloud Run Jobs]
  end
  UI --> H --> API
  API --> ACC --> FS
  API --> ORC --> ENG
  ORC --> REG
  TJ -->|후보 가중치 + 평가 보고서| REG
```

## 2. 신경망 연결 구조도 (문서 분석 1회)

```mermaid
flowchart TD
  IN[문장 unit] --> R0{보호·위험·범위 표현}
  R0 -->|해당| SKIP[분석만 하고 편집 안 함]
  R0 -->|아님| ENGRULE[엔진 propose · lattice<br/>규칙 후보 + editorial_rank_v50]
  R0 -->|아님| RT[edit_router_v32<br/>편집 유형 확률]
  RT --> SP{문장 유형}
  SP -->|띄어쓰기·철자 신호| GAP[gap_42_v29]
  SP -->|철자 신호| EXT[extended_42_v28]
  SP -->|조사 경로 2개 이상| ATT[attention_editor_v23]
  SP -->|생성 허용 · 180자 이하| GEN[style_generator_v50 / coverage_42_v31]
  GAP & EXT & ATT & GEN --> AGG[후보 통합 · 중복 제거]
  ENGRULE --> AGG
  AGG --> VAL[검증 계층<br/>엔진 invariants · pair_evidence · context_audit<br/>+ semantic_pair_v24 교차 검증]
  VAL --> RANK[editorial_rank_v50 점수 + 규칙 우선순위]
  RANK --> SEL[겹치지 않는 조합 선택]
  SEL --> PREV[미리보기 생성 · 서명된 후보 ID]
```

- 라우터는 모든 편집 가능 문장에서 실행한다 (1회, 약 0.1ms).
- 전문 편집기는 실행할 이유가 있을 때만 호출한다. 이유는 라우터 확률이나 엔진 규칙 신호(`legal_paths`, `orthographic_paths`)다. 이유 없이 돌리는 더미 호출은 하지 않는다.
- semantic_pair_v24는 신경망 후보에만 쓴다. 엔진 규칙 후보는 엔진 자체 검증을 따른다.

## 3. 문서 분석 시퀀스

```mermaid
sequenceDiagram
  participant FE as Frontend
  participant API as FastAPI /api/review
  participant Q as Quota/Auth
  participant O as Orchestrator
  participant E as HWT Engine (read-only)
  participant M as Model cache
  FE->>API: text, genre, options
  API->>Q: 인증 · 쿼터 예약
  API->>O: analyze(text, options)
  O->>E: review(text, genre, ...) 규칙 경로
  O->>M: router / editors / semantic (필요한 것만)
  O->>O: 통합 · 검증 · 순위 · 미리보기
  O-->>API: report + neural_execution 기록
  API->>Q: 쿼터 확정
  API-->>FE: edits, preview, diagnostics, release_id
```

## 4. 편집 적용 시퀀스

```mermaid
sequenceDiagram
  participant FE as Frontend
  participant API as /api/accept
  participant O as Orchestrator
  FE->>API: text, source_sha256, release_id, selected_ids
  API->>O: accept(...)
  O->>O: 원문 해시 검증
  O->>O: release_id로 같은 모델 세트 재현 (없으면 409)
  O->>O: 같은 입력으로 review 재실행 → 후보 ID 재계산
  O->>O: 선택 ID 존재·중복·충돌 검사
  O->>O: 문서·문장 단위 재검증 (엔진 pair_evidence · context_audit)
  O-->>API: output 또는 rolled_back
  API-->>FE: 결과
```

- 후보 ID는 다음 값의 해시다: 엔진 버전, release_id, 원문 해시, 옵션, 위치, 원문 조각, 치환 문장, 생성 모델. 클라이언트가 후보 내용을 바꿔 보내도 ID가 맞지 않아 거부된다.
- 좌표는 원문 기준 유니코드 코드포인트 오프셋이다. `start`는 포함, `end`는 미포함이다.
- 미리보기 좌표(`preview_start`, `preview_end`)는 따로 준다. 엔진 규칙과 같은 방식이다.

## 5. 모델 레지스트리 · 배포 · 롤백

```mermaid
flowchart LR
  T[학습 작업] --> C[후보 가중치<br/>model_store/<id>/<version>/]
  C --> EV[평가: 기준 모델 대비<br/>fix · keep · harm · 종료율 · 속도]
  EV -->|개선 없음| REJ[candidate_rejected]
  EV -->|개선| CAND[candidate_passed]
  CAND -->|관리자 승인| REL[release 생성<br/>release_id = 모델 버전 집합 해시]
  REL --> ACT[active_release 전환]
  ACT -->|문제| RB[직전 release로 롤백]
```

- 레지스트리 파일: `model_store/registry.json`. 모델 ID, 버전, 구조, 파라미터 수, 가중치 SHA-256, 데이터셋 버전, 학습 설정, 평가 결과, 상태, 이전 버전을 기록한다.
- 기존 엔진 가중치는 `origin: engine`, 상태 `baseline`으로 등록만 한다. 파일은 엔진 폴더에 그대로 둔다.
- 운영 배포(활성 release 변경)는 관리자 API와 사용자 승인이 모두 있어야 한다.

## 6. 학습 아키텍처

- 학습은 추론 서버에서 하지 않는다. 대상 모델이 모두 15만 파라미터 이하라서 로컬 CPU로 수 분 안에 학습할 수 있다. GPU가 필요하지 않다.
- 학습 코드는 엔진의 `train_*.py` 함수와 데이터셋 클래스를 import해서 재사용한다. 출력 경로만 `model_store/`로 바꾼다.
- 데이터는 train / validation / test로 나누고 원문 기준으로 중복을 제거한다. 가장 큰 병목은 데이터 출처다 (`docs/NEURAL_NETWORK_INVENTORY.md` 4절).

## 7. 보안 · 운영

- 기존 장치를 유지한다:
  - Gateway: Origin, Content-Type, 크기, 요청 빈도 검사
  - Firebase Auth, 관리자 custom claim
  - 쿼터
- 관리자 API (`/api/admin/*`)는 `role=admin`일 때만 호출할 수 있다.
- 학습 시작은 Cloud Run 인스턴스에서 직접 실행하지 않는다. 작업 요청만 기록한다.
- 모니터링: 모델별 호출 수, 시간, 실패를 응답과 구조화 로그에 남긴다. 원문 텍스트는 로그에 남기지 않는다.
- 동시성: 기존 `EngineRunner`(작업자 수와 큐 상한)를 그대로 쓴다. 신경망 호출은 같은 작업 안에서 순차 실행한다. 모델이 매우 작아서 스레드를 나누는 이득보다 비용이 크다.
