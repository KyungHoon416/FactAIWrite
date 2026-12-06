# FactAIwrite 관리자 사이트

사용자 홈페이지와 분리된 관리자 화면이다. 현재 기능은 관리자 로그인(아이디·비밀번호)과 회원 비밀번호 재설정(임시 비밀번호 발급)이다. 별도 URL은 접근 권한 검사를 대체하지 않으며, 모든 관리자 API는 서버에서 `role=admin` custom claim을 확인한다. 자세한 내용은 `docs/13_FIREBASE_ARCHITECTURE.md`.

- 사용자: https://factaiwrite.web.app
- 관리자: https://factaiwrite-admin.web.app
- 배포 파일: `admin_starter/static/`만
- 전용 설정: `firebase.admin.json`

```sh
firebase deploy --only hosting --config firebase.admin.json --project factaiwrite
```

이 명령은 관리자 사이트만 배포한다. 사용자 사이트 설정은 기존 `firebase.json`에 유지한다. `/api/**`는 Cloud Run `hwt-api`로 연결된다. 관리자 권한 부여: `scripts/set_role.py --project factaiwrite --id <아이디> --role admin`.
