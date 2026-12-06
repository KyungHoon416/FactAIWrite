# FactAIwrite 로컬 서비스 0.2.0

엔진 HWT 5.0.0을 유지하며 실행하는 FastAPI 서비스와 반응형 HTML/CSS/JavaScript 편집 화면입니다. 프로젝트 루트의 [README](../README.md)에 실행 방법과 범위를 정리했습니다.

```sh
.venv/bin/python -m uvicorn web_starter.app:app --host 127.0.0.1 --port 8000 --no-access-log
```

`app.py`는 실제 엔진 호출·입력 검증·구조 변경 옵션·동시 실행 및 시간 제한을 담당합니다. `generation.py`는 기존 v5 생성 모델을 실행해 검사한 문장을 개별 선택 제안으로 연결합니다. `security.py`는 loopback/Host/Origin, JSON, 본문 수신 크기·시간 및 빈도 제한을 담당합니다. `static/`만 웹에 제공하며 연구용 엔진 API는 마운트하지 않습니다.

화면의 생성 옵션은 기본 ON이고 API `generation_mode`의 기본값은 호환성을 위해 `off`입니다. 생성 제안은 기본 선택하지 않으며 같은 구간의 다른 제안과 함께 적용할 수 없습니다. 실제 검증 결과와 한계는 [생성 모델 연결 문서](../docs/11_GENERATION_INTEGRATION.md)에 기록합니다.

서버 문서 저장·학습·실제 계정·결제·피드백 수집은 비활성입니다. 공개 서비스 운영에 필요한 인증·TLS·분산 쿼터·프로세스 격리·정책 및 독립 품질 검증은 별도 단계입니다. 세부 한계와 실측은 [구현 보고서](../docs/09_IMPLEMENTATION_REPORT.md)를 확인하세요.

`static/portal.js`와 `portal.css`는 계정·요금제·결제·사용량·문서 이력·관리자 프론트 화면을 제공합니다. 계정·결제·관리자는 명시된 체험 상태이며 서버 기능은 연결하지 않습니다. 실제 검토 사용량과 사용자가 보관한 확정 문서는 현재 탭의 메모리에만 유지합니다. 상세 동작은 [프론트 확장 명세](../docs/12_FRONTEND_EXPANSION.md)를 따릅니다.
