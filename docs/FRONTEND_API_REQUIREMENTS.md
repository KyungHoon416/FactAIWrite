# 사용자 프론트 API 계약 및 백엔드 요청

실제 서버 계약은 contracts/service.openapi.json, web_starter/app.py 및 선택적으로 탑재되는 accounts.py·members.py에 있다. contracts/engine.openapi.json은 연구 경로를 포함하므로 사용자 웹에서 직접 호출하지 않는다. 마스터 프롬프트에서 예시로 지정한 contracts/openapi.json, docs/API_SPECIFICATION.md, docs/NEURAL_NETWORK_INVENTORY.md는 작업 기준 커밋에 없었다.

| 용도 | 구현 계약 | 화면 처리 |
|---|---|---|
| 상태 | GET /api/health | 프로세스·서비스/엔진 버전·회원 모드 확인. 모델 준비 완료를 의미하지 않는다. |
| 분석 | POST /api/review | text, genre, allow_structure, required, generation_mode. offset_unit은 unicode_codepoint. 원문을 유지하고 규칙 제안 기본 선택, 생성 후보는 개별 선택한다. |
| 적용 | POST /api/accept | 같은 원문·옵션, source_sha256, selected_ids. 서버 결과와 제한 검사를 확인한 후에만 복사·보관할 수 있다. |
| 계정 및 회원 | /api/session, /api/account/*, /api/documents, /api/usage, /api/plans, /api/support/tickets | 기존 Firebase ID 토큰과 서버 소유권 확인 흐름 유지. 과금 권한과 사용량을 클라이언트가 부여하지 않는다. |
| 동의 기반 통계 | POST /api/feedback | 회원이 통계 제공에 동의하고 버튼을 눌렀을 때만 선택 통계 전송. 문서나 비밀번호를 넣지 않는다. |
| 파일 입력 | 브라우저에서 TXT/DOCX/PDF 텍스트 추출 | 원본 파일 업로드 API 없음. 분석 시 추출 텍스트만 review로 전송한다. |
| 유형 | general, resume, business, academic | 경력기술서 전용 enum은 미지원. 유형 추가 시 보호·분할·순위 정책 및 OpenAPI 변경 필요. |

## 편집 요청과 응답 타입

[브라우저 연동용 타입](../contracts/editor-api.d.ts)은 서비스 OpenAPI의 전송 형식을 따른다. `python3 scripts/generate_editor_contract.py --check`로 동기화를 검사하고, 계약 변경 시 같은 명령에서 `--check`를 빼고 다시 생성한다. 브라우저에서는 editor-api.js가 좌표·선택·검증 결과의 일관성까지 검사한다. 규칙 전용 accept의 선택 필드는 생략될 수 있다.

## 아직 제공되지 않는 모델 정보

GET /api/models 및 GET /api/models/status는 사용자 서비스 계약에 없다. 따라서 화면은 이를 주기적으로 호출하지 않는다. 생성 요약의 attempted는 시도 수다. 모델 가중치 로드, 추론 성공, 결과 채택은 서로 다른 사건이다. 프론트는 브라우저에서 측정한 왕복 시간을 모델 계산 시간으로 표시하지 않는다.

백엔드 협업 요청 사항은 다음과 같다. 아래 경로와 필드는 제안 단계다.

- GET /api/models에서 기준 시각·엔진 버전, 모델 식별자·역할·버전·파라미터 수·활성 여부 및 중복 가중치 계산 기준을 제공해 주세요.
- GET /api/models/status는 런타임 인스턴스 기준 로드 상태 및 시각을 반환해야 한다. 요청별 실제 참여는 review/accept 응답에 함께 넣거나 불투명한 요청 ID로 조회할 수 있어야 한다.
- 요청별로 모델 시도 수·실제 추론 완료 수·실패 사유·결과 반영 여부·서버 계산 시간을 구별해 주세요. 0과 null(알 수 없음)을 구별하고 전문 모델도 동일한 구조로 제공해야 한다.
- 전체/활성/로드/실제 추론의 개수 및 파라미터 합계는 같은 시점과 집계 단위를 명시해야 한다. 현재는 전체를 뜻하는 고정 상수를 사용하지 않는다.
- 모델 정보 응답에는 원문·계정 ID·비밀키·내부 파일 경로가 필요하지 않다. 계약 확정 후 사용자 조회용 필드만 연결한다. 관리자 훈련·배포 API는 별도 단계다.
