# FactAIwrite 사용자 프론트엔드 설계

2026-12-07. 이번 릴리스는 사용자 Hosting 사이트만 대상으로 한다. 기존 FastAPI 계약, 동결 엔진, 별도 관리자 사이트는 그대로 사용한다.

## 현재 구성과 기술 선택

기존 HTML 편집기와 해시 라우터는 빌드 없이 Firebase에서 제공된다. 회원 인증, Firestore 문서 작업, 동의·문의, 파일에서 텍스트 추출 및 실제 분석 흐름이 이미 연결돼 있다. React/TypeScript/Vite, TanStack Query, Zustand로 전환하면 이 동작을 동시에 이식해야 한다. 이번에는 DOM 컴포넌트, 모듈 단위 JavaScript, 별도 API 클라이언트, 기존 CSS 토큰을 유지한다. 브라우저 기본 취소 신호와 요청 세대 번호를 조합하고 Node 단위 검사 및 Playwright로 계약 경계를 검증한다.

## 시스템

```mermaid
flowchart LR
 Browser[사용자 브라우저] --> Hosting[Firebase 정적 파일]
 Browser -->|같은 출처 API| Gateway[Hosting rewrite → Cloud Run]
 Gateway --> Engine[HWT Engine 5.0]
 Gateway --> Member[기존 회원 서비스]
```

## 페이지

```mermaid
flowchart LR
 Home[랜딩] --> Editor[분석·편집]
 Home --> About[소개]
 Home --> Guide[이용 안내]
 Editor --> Result[확정 결과]
 Editor --> Models[신경망 정보]
 Home --> Account[계정·이력·사용량·설정]
 Unknown[알 수 없는 주소] --> Error[복구 안내]
```

## 컴포넌트

```mermaid
flowchart TD
 Router[portal.js] --> Views[랜딩·소개·안내·모델·회원 화면]
 Router --> Editor[편집기 DOM]
 Editor --> App[app.js 상태와 이벤트]
 App --> Client[편집 API 클라이언트]
 App --> Preview[선택 미리보기·결과·위치 이동]
 App --> Diagnostics[문서 진단 및 실행 정보]
 Diagnostics --> Views
```

## API 데이터 흐름

```mermaid
flowchart LR
 Input[원문·설정] --> Validation[길이·문서 유형·보호 표현 확인]
 Validation --> Review[review]
 Review --> Check[스키마·원문·좌표 확인]
 Check --> Choices[원문 기준 선택 ID]
 Choices --> Accept[accept 재검증]
 Accept --> Output[서버 확정 결과]
```

## 분석 시퀀스

```mermaid
sequenceDiagram
 actor U as 사용자
 participant E as 편집기
 participant A as API
 U->>E: 분석
 E->>A: 원문·옵션과 review 요청
 A-->>E: 원문·제안·진단·생성 요약
 E->>E: 현재 요청 및 좌표 확인 후 렌더링
```

## 선택 적용 시퀀스

```mermaid
sequenceDiagram
 actor U as 사용자
 participant E as 편집기
 participant A as API
 U->>E: 제안 위치 확인 및 선택
 E->>E: 겹치는 선택 해제 및 미리보기
 U->>E: 선택 적용
 E->>A: 원문 해시 및 선택 ID
 A-->>E: 검증 결과와 편집문
 E-->>U: 확정 결과 또는 원문 유지 안내
```

## 상태와 예외

```mermaid
stateDiagram-v2
 [*] --> Input
 Input --> Reviewing
 Reviewing --> Review: 유효한 최신 응답
 Reviewing --> Input: 실패·취소·입력 변경
 Review --> Applying
 Applying --> Confirmed: 검증 통과
 Applying --> Review: 재시도 가능 오류
 Confirmed --> Review: 원문 복원·선택 해제
 Confirmed --> Reviewing: 다시 분석
 Review --> Input: 원문 또는 옵션 변경
```

원문과 선택 상태는 편집기에서만 소유한다. 타임아웃·취소·이전 요청의 응답은 새 편집 상태에 반영하지 않는다. 원문에 있는 비밀 표현이나 편집문을 모델 정보 화면에 복사하지 않는다. API가 제공하지 않는 모델 파라미터, 개별 추론 수, 진행률은 표시값을 추측하지 않는다.

데스크톱에서 원문과 결과를 두 열로 놓고 모바일에서 한 열로 정렬한다. 필드 레이블, 스킵 링크, 포커스 이동, 실제 오류 메시지와 live region을 유지한다. 자동화 범위와 한계는 FRONTEND_TEST_REPORT.md에 기록한다.
