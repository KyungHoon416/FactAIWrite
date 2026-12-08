# Firebase 배포 형태와 데이터 모델 (초안)

작성일: 2026-12-06 (Asia/Seoul). 상태 (2026-12-06):
- **구현·배포:** 1절 배포 형태. Firebase Auth **아이디·비밀번호 로그인**(아이디는 내부적으로 `<아이디>@id.factaiwrite.web.app` 이메일로 저장, 메일 발송 없음. 아이디 규칙: 영문 소문자로 시작하는 4~20자 소문자·숫자·밑줄), `users/{uid}` 생성·로그인 기록, `plans` 카탈로그(예시 가격), Firestore 보안 규칙과 인덱스.
- **미구현:** 사용량 쿼터(`usage`, `usageReservations`, `entitlements`), 문서 서버 저장(`documents`), 구독·결제, 동의 기록, 관리자 API. 문서 이력·사용량·결제 화면은 아직 탭 메모리 체험이다.

### 구현된 계정 API (`HWT_ACCOUNTS=firebase`일 때만 마운트)

| 경로 | 인증 | 동작 |
|---|---|---|
| `POST /api/session` `{display_name?}` | Bearer ID 토큰 | 토큰 검증(폐기 여부 포함) → `users/{uid}` 없으면 생성, 있으면 `lastLoginAt` 갱신. 이름이 비어 있을 때만 `display_name`으로 채움. 역할은 custom claims(`member`/`admin` 외 값은 `member`). `status != active`면 403 |
| `POST /api/account/profile` `{display_name}` | Bearer | 1~40자 이름 변경 (Firestore + Auth 프로필) |
| `POST /api/auth/logout` `{}` | Bearer | refresh token 폐기 (모든 기기 로그아웃) |
| `GET /api/plans` | 없음 | `active` 플랜을 `sortOrder` 순으로. 60초 캐시 |
| `POST /api/account/password-changed` `{}` | Bearer | 회원이 비밀번호를 바꾼 뒤 `mustChangePassword` 해제 |
| `GET /api/admin/accounts?q=` | Bearer + `role=admin` claim | 아이디 접두어 검색(비우면 최근 가입 20명). 비밀번호·내부 이메일 미포함 |
| `POST /api/admin/accounts/{uid}/password-reset` `{reason}` | Bearer + `role=admin` claim | 12자 임시 비밀번호 생성·적용 → 대상의 refresh token 폐기 → `mustChangePassword=true` → `adminAuditLogs`에 `{actorUid, targetUid, action, reason, at}` 기록(비밀번호 제외). 임시 비밀번호는 응답으로 한 번만 반환. 본인 대상은 400 |

### 관리자 비밀번호 재설정

- 관리자 화면: **https://factaiwrite-admin.web.app** (`admin_starter/static`, `firebase.admin.json`). 같은 `hwt-api`를 `/api/**`로 연결한다. 관리자 로그인은 탭을 닫으면 끝난다(session persistence).
- 관리자 권한은 Auth custom claim `role=admin`으로만 부여한다: `CLOUDSDK_PYTHON=python3.11 .venv/bin/python scripts/set_role.py --project factaiwrite --id <아이디> --role admin`(해제는 `--role member`). 부여 후 다시 로그인해야 적용된다. 화면에서 권한을 숨기는 것은 편의일 뿐이고, 모든 관리자 API가 서버에서 claim을 확인한다.
- 회원은 임시 비밀번호로 로그인하면 내 계정 화면으로 이동해 변경 안내를 받는다. 비밀번호 변경은 현재(임시) 비밀번호로 재인증한 뒤 진행한다.

로컬 기본 실행(`HWT_ACCOUNTS` 미설정)에는 이 경로가 없고 `/api/health`의 `accounts`는 `off`다. 브라우저는 `/api/health`가 `accounts: "firebase"`일 때만 Hosting 예약 경로(`/__/firebase/12.6.0/`)에서 SDK를 불러온다. 로그인 상태는 Firebase 기본 설정대로 브라우저(IndexedDB)에 유지된다. 아이디 계정은 이메일이 없어 비밀번호 재설정 메일을 보낼 수 없다. 재설정은 관리자 기능(미구현)으로 처리한다. Google 로그인 코드는 `auth.js`에 남아 있지만 화면에서는 숨겼다. `/api/session` 응답의 `username`이 아이디이며, 내부 이메일은 응답에 포함하지 않는다. 요금제는 `scripts/seed_plans.py`로 넣으며 모두 `example: true`다. 결정 사항은 Firebase 사용이다. 이 문서는 [운영·회원·구독 설계](06_SERVICE_OPERATIONS.md)와 [프론트 확장의 후속 백엔드 계약](12_FRONTEND_EXPANSION.md#후속-백엔드-연동-계약--제안-이번-단계-미구현)을 Firebase 기준으로 구체화한다. 기존 `/api/health`, `/api/review`, `/api/accept` 계약과 동결 엔진 5.0.0은 바꾸지 않는다.

## 1. 배포 형태

```
브라우저 ──► Firebase Hosting (web_starter/static)
   │            └─ rewrite /api/** ──► Cloud Run: FastAPI + HWT 엔진 + 생성 모델
   │                                        ├─ Firebase Admin SDK (ID 토큰 검증, Firestore 쓰기)
   │                                        └─ /api/billing/webhook (PG → 서버)
   └─ Firebase Auth (로그인) ── ID 토큰 ──► Authorization: Bearer
                                   Firestore (asia-northeast3, 서울)
```

| 구성 요소 | 선택 | 이유 |
|---|---|---|
| 정적 화면 | Firebase Hosting | 빌드 체인 없는 현재 HTML/CSS/JS 그대로 배포 |
| API·엔진 | **Cloud Run** (컨테이너) | 엔진이 Python + torch(CPU). 모델 가중치는 0.3MB, 0.6MB로 작지만 torch 의존성이 커서 Cloud Functions보다 컨테이너가 맞음. 기존 FastAPI 코드 재사용 |
| 인증 | Firebase Auth | 이메일/비밀번호 + 구글 등 소셜. 비밀번호를 우리 서버가 다루지 않음 |
| DB | Cloud Firestore (Native, `asia-northeast3`) | Auth·Rules·Emulator와 통합 |
| 역할 | Auth **custom claims** (`role`) | 서버(Admin SDK)만 설정. Firestore 문서의 역할 값은 표시용 사본 |
| 결제 webhook | Cloud Run의 같은 서비스 내 경로 | 서명 검증·멱등 처리를 같은 코드베이스에서 테스트 |
| 로컬 개발 | Firebase Emulator Suite (Auth, Firestore, Hosting) | 실제 프로젝트를 건드리지 않고 QA 재현 |

배포 시 바꿔야 하는 기존 코드:

- `web_starter/security.py`의 localhost 전용 Host/Origin 검사를 허용 도메인 목록(Hosting 도메인)으로 확장한다.
- Hosting rewrite는 `__session` 외 쿠키를 전달하지 않으므로 **세션 쿠키 대신 `Authorization: Bearer <ID token>`** 을 쓴다. 쿠키를 쓰지 않으므로 CSRF 위험이 줄지만 Origin 검사는 유지한다.
- 메모리 기반 rate limit은 인스턴스마다 따로 동작한다. 사용자별 한도는 아래 Firestore 쿼터로 처리하고, IP 단위 남용 방어는 Cloud Armor 또는 인스턴스 수 상한(`max-instances`)으로 보완한다.
- Hosting rewrite의 요청 시간 제한은 60초다. 현재 엔진 응답 대기 30초 안에 들어간다.
- 비회원 체험을 유지한다면 `/api/review`는 토큰 없이도 동작하고, 토큰이 있으면 쿼터를 적용한다(아래 결정 D3).

## 2. 컬렉션 구조

```
plans/{planCode}                          공개 읽기, 서버만 쓰기
users/{uid}                               본인 읽기, 표시 이름만 본인 수정
users/{uid}/documents/{docId}             본인 읽기, 쓰기는 서버만
users/{uid}/usage/{yyyy-mm}               본인 읽기, 서버만 쓰기
entitlements/{uid}                        본인 읽기, 서버만 쓰기
subscriptions/{uid}                       본인 읽기, 서버만 쓰기
usageReservations/{uid}_{idempotencyKey}  서버 전용 (TTL)
billingEvents/{provider}_{eventId}        서버 전용
consentEvents/{autoId}                    서버 전용, 추가만
adminAuditLogs/{autoId}                   서버 전용, 추가만
policyDocuments/{autoId}                  서버 전용 (관리자 정책 문서)
serviceConfig/modelRelease                서버 전용 (활성 모델 버전·이력)
trafficEvents/{eventId}                   서버 전용, TTL 7일 (중복 방지)
trafficSessions/{sessionId}               서버 전용, TTL 7일 (세션 1회 집계)
trafficDaily/{yyyy-mm-dd KST}             서버 전용, TTL 400일 (익명 일별 합계)
```

원칙: **클라이언트 SDK는 읽기 위주, 쓰기는 Cloud Run(Admin SDK)을 거친다.** 개수 제한, 버전 충돌, 엔진 버전 기록, 쿼터 차감을 서버 한곳에서 검증하기 위해서다. 예외는 `users/{uid}.displayName` 하나다.

### plans/{planCode}

| 필드 | 타입 | 설명 |
|---|---|---|
| name, description | string | 화면 표시 |
| currency | string | `KRW` |
| prices | map | `{ monthly: number, yearly: number }`, 결제 금액의 기준 |
| limits | map | `{ monthlyReviews, monthlyChars, maxCharsPerReview, maxDocuments, generation: bool }` |
| active | bool | 판매 여부 |
| sortOrder | number | 표시 순서 |
| version | number | 가격·한도 변경 추적 |

`free` 플랜도 문서로 둔다. 가격과 한도는 아직 확정하지 않았다(결정 D1).

### users/{uid}

| 필드 | 타입 | 설명 |
|---|---|---|
| displayName | string | 본인 수정 가능, 최대 길이는 프론트 검증과 동일 |
| emailLower | string | 관리자 검색용 소문자 사본 (원본은 Auth) |
| status | string | `active` / `suspended` / `deleting` |
| roleMirror | string | 표시용. 권한 판단은 custom claims로만 |
| planCode | string | `entitlements`의 표시용 사본 |
| documentStorageConsent | map \| null | `{ policyVersion, agreedAt }`. 없으면 서버 문서 저장 거부 |
| createdAt, updatedAt, deletedAt | timestamp | |

생성은 Auth 가입 직후 서버의 `POST /api/account/bootstrap`(또는 Auth 트리거)에서 한다. 클라이언트가 직접 만들지 않는다.

### users/{uid}/documents/{docId}

| 필드 | 타입 | 설명 |
|---|---|---|
| title | string | |
| sourceText | string | 원문 |
| resultText | string | `/api/accept` 서버 재검증을 거친 확정 결과 |
| options | map | `{ genre, allowStructure, required: string[], generationMode }` |
| sourceSha256, resultSha256 | string | 서버가 계산 |
| acceptedEditIds | string[] | 적용한 제안 ID |
| engineVersion, modelVersion | string | `5.0.0`, `style_generator_v50` 등 |
| charCount | number | Unicode code point 수 |
| version | number | 수정할 때마다 +1, PATCH 요청의 `expectedVersion`과 비교해 충돌 감지 |
| createdAt, updatedAt | timestamp | |

- 요청 본문 한도가 256 KiB라서 Firestore 문서 한도 1 MiB 안에 들어간다.
- 사용자당 개수 제한(`limits.maxDocuments`)은 서버가 트랜잭션 안에서 `users/{uid}.documentCount`를 확인하고 증감한다.
- 결과 텍스트를 서버가 저장하므로 저장 요청은 원문과 선택한 edit ID를 받아 **서버가 accept를 다시 실행한 결과**를 저장하는 방식을 권장한다. 클라이언트가 보낸 resultText를 그대로 믿지 않는다.

### users/{uid}/usage/{yyyy-mm}

| 필드 | 타입 | 설명 |
|---|---|---|
| reviewCount | number | 성공 확정된 검토 수 |
| chars | number | 성공 확정된 code point 합 |
| reservedCount, reservedChars | number | 진행 중 예약 |
| periodStart, periodEnd | timestamp | 집계 구간 (KST 기준 월) |
| updatedAt | timestamp | 화면의 "집계 기준 시각" |

### usageReservations/{uid}_{idempotencyKey}

문서 ID가 곧 unique 제약이다. 같은 키로 다시 요청하면 기존 결과를 돌려주고 중복 차감하지 않는다.

| 필드 | 타입 | 설명 |
|---|---|---|
| uid, requestId | string | |
| status | string | `reserved` → `succeeded` / `released` |
| units, chars | number | |
| lengthBucket | string | `<1k`, `1k-5k` 등. 원문·원문 해시는 저장하지 않음 |
| durationMs | number | |
| errorCategory | string \| null | |
| createdAt, expireAt | timestamp | `expireAt`에 TTL 정책 (예: 35일) |

`reserved`인 채로 남은 예약(인스턴스 강제 종료 등)은 만료 시각이 지나면 정리 작업이 `released`로 바꾸고 usage에서 되돌린다.

### entitlements/{uid}

서버가 구독 상태에서 계산해 쓴다. `/api/review`는 이 문서만 보고 한도를 판단한다.

| 필드 | 타입 |
|---|---|
| planCode, planVersion | string, number |
| limits | map (plans의 사본, 변경 시점 고정) |
| validFrom, validUntil | timestamp |
| source | `free` / `subscription` / `admin_grant` |
| version, updatedAt | number, timestamp |

### subscriptions/{uid}

| 필드 | 타입 | 설명 |
|---|---|---|
| provider | string | PG 이름 (결정 D2) |
| providerCustomerId, providerSubscriptionId | string | 카드번호·인증정보는 저장하지 않음 |
| planCode, cycle | string | `monthly` / `yearly` |
| status | string | `active` / `past_due` / `canceled` / `expired` |
| currentPeriodEnd | timestamp | |
| cancelAtPeriodEnd | bool | |
| lastEventAt | timestamp | 순서가 뒤바뀐 webhook 무시용 |
| updatedAt | timestamp | |

### billingEvents/{provider}_{eventId}

| 필드 | 타입 | 설명 |
|---|---|---|
| uid, type | string | |
| eventCreatedAt | timestamp | PG 이벤트 발생 시각, `lastEventAt`과 비교 |
| status | string | `received` / `processed` / `ignored` / `failed` |
| receivedAt, processedAt | timestamp | |

서명 검증 → 문서 ID로 중복 확인 → 트랜잭션 안에서 subscriptions·entitlements 갱신 → `processed`. 클라이언트의 결제 성공 화면만으로 권한을 주지 않는다.

### consentEvents, adminAuditLogs (추가만)

- `consentEvents`: `uid, purpose(document_storage | feedback_stats | feedback_pairs), policyVersion, decision, recordedAt`
- `adminAuditLogs`: `actorUid, targetUid, action, before, after, reason, at`. 관리자 기능의 모든 변경 요청이 같은 트랜잭션에서 한 건씩 남긴다.

## 3. 요청 흐름

**검토 (`POST /api/review`, 로그인 사용자)**

1. ID 토큰 검증 → `uid`
2. 트랜잭션: `entitlements/{uid}` 읽기 → `usage/{월}` 한도 확인 → `usageReservations` 생성(이미 있으면 기존 상태 반환) → `reserved*` 증가
3. 엔진 실행 (트랜잭션 밖)
4. 성공: 예약 `succeeded`, `reviewCount`·`chars` 증가, `reserved*` 감소. 실패·rolled_back: 예약 `released`, `reserved*` 감소
5. 한도 초과는 429 + 오류 범주 `quota_exceeded`

`/api/accept`는 사용량을 늘리지 않는다 (12번 문서 정책과 동일).

**문서 저장 (`POST /api/documents`)**: 동의 확인 → 서버에서 accept 재실행 → 트랜잭션으로 개수 확인 + 생성 + `documentCount` 증가.

**관리자 변경**: custom claims `role == 'admin'` 확인 → 자기 자신 역할 변경 거부 → 트랜잭션으로 대상 변경 + 감사 로그 → 역할 변경이면 `setCustomUserClaims` 후 해당 사용자 토큰 무효화(`revokeRefreshTokens`).

## 4. Security Rules 초안

```
rules_version = '2';
service cloud.firestore {
  match /databases/{db}/documents {
    function signedIn() { return request.auth != null; }
    function isSelf(uid) { return signedIn() && request.auth.uid == uid; }

    match /plans/{planCode} {
      allow read: if true;
      allow write: if false;
    }
    match /users/{uid} {
      allow read: if isSelf(uid);
      allow update: if isSelf(uid)
        && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['displayName', 'updatedAt'])
        && request.resource.data.displayName is string
        && request.resource.data.displayName.size() <= 40;
      allow create, delete: if false;

      match /documents/{docId} { allow read: if isSelf(uid); allow write: if false; }
      match /usage/{period}    { allow read: if isSelf(uid); allow write: if false; }
    }
    match /entitlements/{uid}  { allow read: if isSelf(uid); allow write: if false; }
    match /subscriptions/{uid} { allow read: if isSelf(uid); allow write: if false; }
    match /{document=**}       { allow read, write: if false; }
  }
}
```

Admin SDK는 Rules를 우회하므로 서버 쪽 소유권·권한 검사를 반드시 코드와 테스트로 확인한다. Rules는 Emulator에서 `@firebase/rules-unit-testing`으로 검증한다.

## 5. 인덱스

| 컬렉션 | 필드 | 용도 |
|---|---|---|
| users/{uid}/documents | `updatedAt desc` | 목록 (단일 필드, 자동) |
| users | `status asc, createdAt desc` | 관리자 필터 |
| users | `emailLower asc` | 관리자 이메일 접두어 검색 (`>=`, `<`) |
| adminAuditLogs | `targetUid asc, at desc` | 대상별 감사 이력 |
| usageReservations | `status asc, expireAt asc` | 남은 예약 정리 |

Firestore는 전문 검색이 없다. 문서 제목 검색은 사용자당 최대 개수가 작으므로 목록을 받아 클라이언트에서 필터링한다.

## 6. 남은 결정

| ID | 결정 | 권장 |
|---|---|---|
| D1 | 플랜 가격·무료 한도 | 미정. `plans` 문서만 바꾸면 되도록 설계함 |
| D2 | PG | 국내 카드·간편결제 위주면 토스페이먼츠/포트원, 해외 결제면 Stripe (Firebase Stripe Extension 존재). 위 스키마는 PG에 독립적 |
| D3 | 비회원 검토 유지 여부 | 유지 권장. 비회원은 IP·인스턴스 단위 제한만, 로그인 시 쿼터 적용 |
| D4 | 로그인 수단 | 이메일/비밀번호 + 구글. 이메일 인증 완료 전에는 문서 저장 제한 |
| D5 | 원문 저장 암호화 | Firestore 기본 저장 암호화로 시작하고, 필요하면 Cloud KMS 앱 수준 암호화 추가 |
| D6 | 문서 보존 기간·탈퇴 시 삭제 | 탈퇴 즉시 `deleting` → 하위 컬렉션 삭제 작업. 백업 보존 기간은 법무 검토 후 |
| D7 | App Check | 공개 전 활성화 권장 (봇의 API 남용 방어) |
