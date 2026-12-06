# 기술 설계 및 API 계약

## 아키텍처
```text
Browser (responsive editor)
  → same-origin HTTPS service gateway [production target]
  → Python FastAPI HWT service adapter
  → frozen HWT Engine 5.0.0 (rules + learned candidate ranker)
  → verified review / accept response
Optional after consent: separate feedback queue / offline evaluation / model registry
```
로컬 스타터는 브라우저 정적 파일과 3개 제한 API를 단일 프로세스로 제공. Work에서 필요시 frontend 프레임워크 선정 가능(현재 결정은 vanilla JS로 설치 부담 최소화). 엔진을 외부 LLM API 호출로 대체하지 않는다. PyTorch CPU 기반, Python 3.13.5에서 개발. requirements 파일 기준. 원본 엔진 전체 API는 연구용이므로 공개하지 않는다.

## 계약
정확한 엔진 OpenAPI: `contracts/engine.openapi.json` (28 operations). 실제 요청/응답: `contracts/*request.json`, `*response.json`.
| 엔진 경로 | 서비스에서 쓰는 기능 |
|---|---|
| GET /api/v1/health | 상태 |
| POST /api/v1/editorial/review | 검토용 편집 제안 |
| POST /api/v1/editorial/accept | 선택 제안 적용 |
| POST /api/v1/editorial/relations | 내부 제한적 의미 분석, 공개 MVP 비활성 |

Review body: text, genre, allow_structure, required, use_router, use_generator. 마지막 두 옵션 기본 false 고정 권장. text ≤20,000 code points; required ≤100개, 원문에 존재. 긴 unit >600자는 건너뜀; 신경망 보조 입력 ≤180자. Review response: original/output는 원문, preview는 미확정, edits(id/start/end/original/replacement/reason/preview_start/end), source_sha256, checks, units, status, applied=false. accept는 동일 옵션 및 text, source_sha256, selected_ids를 보내 재계산/검증. `status=user_selected` & `applied=true`일 때 편집 확정. 빈 선택은 변경 없음. `rolled_back` 또는 오류 시 원문 유지. 422/503 메시지는 서비스 계층에서 안전한 문구로 치환. 입력이 바뀌면 이전 ID 폐기. 엔진 raw context·점수는 UI에서 불필요하면 전달하지 않는 방향으로 추후 adapter 정리.

## 운영 보안 (구현 전 요건)
인증 없는 로컬 서버는 127.0.0.1에만 bind. 공개 서비스는 TLS, 인증/세션, 권한 체크, CSRF 방어, origin/host 제한, 요청 크기/동시성/timeout/rate limit, 에러 본문과 로그 민감정보 마스킹, 비밀 관리, 모델 파일 해시, 배포 파일 allowlist, dependency audit, XSS/SSRF 검증, 리소스 제한을 적용. 원문 body를 로그/APM/analytics로 전송하지 않음. 별도 승인을 거쳐 실제 외부 서버를 구축. 엔진 내부 feedback endpoint는 원문 저장 가능하므로 공개 금지. 초기 회원·결제·학습 기능은 별도 모듈과 권한 모델 설계 후 활성화.

## 데이터 모델 (후속, 미구현)
accounts(id, auth_subject, created_at, deleted_at), usage_events(id, account_id, request_id, length_bucket, status, duration_ms, created_at), subscriptions(account_id, provider_ref, status, period_end), consent_events(account_id, purpose, policy_version, decision, timestamp), feedback_events(id, consent_id, rule_id, decision, model_version, optional_deidentified_pair, retention_until). 문서 원문은 기본 무저장, 필요시 동의·삭제·보존 정책 별도. 사용량 정산은 서버에서 idempotency key 기반. 결제 카드정보 직접 저장 금지. 실제 데이터베이스/PG는 선정 및 승인 후 개발.
