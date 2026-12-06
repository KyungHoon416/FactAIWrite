# 기준 재현 결과 — 2026-12-06

- 수정 전 인수인계 파일 무결성: MANIFEST 376/376 일치, 엔진 349/349 일치.
- 기존 웹 스타터 통합 테스트: 11/11 통과. 개발 전 `/private/tmp/hwt-baseline-20261206`에 보존한 소스로 검사했다.
- 동결 엔진 단위/API 테스트: 569/569 통과. 테스트 종료 후에도 엔진 349개 파일 해시가 모두 일치했다.
- 환경: macOS ARM64, Python 3.11.14, PyTorch 2.10.0 CPU, FastAPI 0.128.2, Uvicorn 0.48.0, HTTPX 0.28.1, Pydantic 2.14.4, Starlette 0.50.0.
- 프로세스 경과 시간: 웹 4.028초, 엔진 3.020초. unittest 내부 보고 시간은 각각 0.081초, 1.805초다. 이는 API 응답 성능/부하 수치가 아니다.
- 경고: NumPy 미설치에 따른 PyTorch 초기화 경고, 기존 테스트의 `requires_grad` 텐서 스칼라 변환 경고, 기존 HTTPX raw-body 작성법의 사용 중단 예고. 모두 테스트 실패로 이어지지 않았다.

검증 중 병렬 개발로 `web_starter/app.py`가 변경되어 사후 전체 MANIFEST 비교에서는 이 파일만 차이가 났다. 이는 엔진 변경이 아니며, 최종 서비스 테스트 결과와 별도로 취급한다.

원문 로그는 `BASELINE_RESULTS_20261206.txt`, 기계 판독 결과는 `BASELINE_RESULTS_20261206.json`이다. 기존 연구 테스트 통과는 독립적인 사용자 평가, 범용 편집 정확도, 공개 운영 준비 완료를 의미하지 않는다.

재현 명령:

```sh
.venv/bin/python qa/baseline_check.py --snapshot /private/tmp/hwt-baseline-20261206
```

스냅샷은 이 실행 환경의 임시 파일이므로 다른 환경에서는 옵션을 생략하여 현재 서비스 소스를 검사한다. 원본 동결 엔진과 기존 테스트는 수정하지 않았다.
