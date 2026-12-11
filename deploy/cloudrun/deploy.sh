#!/usr/bin/env bash
# Deploy the HWT API to Cloud Run from a freshly built, hash-verified bundle.
set -euo pipefail

# gcloud crashes on the macOS system Python 3.9; prefer a newer interpreter.
if [ -z "${CLOUDSDK_PYTHON:-}" ]; then
  for candidate in python3.13 python3.12 python3.11; do
    if command -v "$candidate" >/dev/null 2>&1; then
      export CLOUDSDK_PYTHON="$(command -v "$candidate")"
      break
    fi
  done
fi

PROJECT="${PROJECT:-factaiwrite}"
REGION="${REGION:-asia-northeast3}"
SERVICE="${SERVICE:-hwt-api}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PY="${PY:-$ROOT/.venv/bin/python}"

# Settings that live on the running service are read once and kept on redeploy.
LIVE_ENV="$(gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" \
  --format=json 2>/dev/null | "$PY" -c 'import json, sys
env = json.load(sys.stdin)["spec"]["template"]["spec"]["containers"][0].get("env", [])
print(json.dumps({e["name"]: e.get("value", "") for e in env if "value" in e}))' 2>/dev/null || true)"
live() { [ -n "$LIVE_ENV" ] && printf '%s' "$LIVE_ENV" | "$PY" -c 'import json, sys; print(json.load(sys.stdin).get(sys.argv[1], sys.argv[2]))' "$1" "$2"; }

# Opt-in usage statistics are switched on or off on the live service only, after
# the privacy notice checks (docs/BACKEND_HANDOFF.md section 11):
#   gcloud run services update hwt-api --update-env-vars HWT_TRAFFIC=on|off
# A redeploy keeps the live value, so it can neither start collection before the
# notice takes effect nor stop it afterwards. HWT_TRAFFIC=on|off ./deploy.sh
# overrides it; if the live value cannot be read, the deploy stops.
TRAFFIC="${HWT_TRAFFIC:-$(live HWT_TRAFFIC off || true)}"
case "$TRAFFIC" in
  on|off) echo "HWT_TRAFFIC after this deploy: $TRAFFIC" ;;
  *) echo "HWT_TRAFFIC must be on or off (got '$TRAFFIC'); if the live value could not be read, rerun with HWT_TRAFFIC=on or HWT_TRAFFIC=off." >&2
     exit 1 ;;
esac

# Plan payments (web_starter/payments.py): off|test|live, kept from the live service
# like the setting above. live also needs WELCOME_MID and the welcome-sign-key secret.
PAYMENTS="${HWT_PAYMENTS:-$(live HWT_PAYMENTS off || true)}"
case "$PAYMENTS" in
  off|test|live) echo "HWT_PAYMENTS after this deploy: $PAYMENTS" ;;
  *) echo "HWT_PAYMENTS must be off, test or live (got '$PAYMENTS')." >&2; exit 1 ;;
esac
WELCOME_ID="${WELCOME_MID:-$(live WELCOME_MID '' || true)}"
WELCOME_BILLING_ID="${WELCOME_BILLING_MID:-$(live WELCOME_BILLING_MID '' || true)}"
JOB_AUDIENCE="${PAYMENTS_JOB_AUDIENCE:-$(live PAYMENTS_JOB_AUDIENCE '' || true)}"
SCHEDULER_SA="${PAYMENTS_SCHEDULER_SA:-$(live PAYMENTS_SCHEDULER_SA '' || true)}"

# Kakao/Naver sign-in (web_starter/social.py). Client IDs are public and kept
# like the setting above (or given as KAKAO_CLIENT_ID=... ./deploy.sh). Client
# secrets come only from Secret Manager (kakao-client-secret, naver-client-secret);
# a provider is enabled when both its ID and its secret exist.
KAKAO_ID="${KAKAO_CLIENT_ID:-$(live KAKAO_CLIENT_ID '' || true)}"
NAVER_ID="${NAVER_CLIENT_ID:-$(live NAVER_CLIENT_ID '' || true)}"
SECRETS=""
PAIRS="KAKAO_CLIENT_SECRET=kakao-client-secret NAVER_CLIENT_SECRET=naver-client-secret"
# Payment secrets are attached only while payments are on (the service account
# needs secretAccessor on each one first, or the new revision cannot start).
if [ "$PAYMENTS" != off ]; then
  PAIRS="$PAIRS WELCOME_SIGN_KEY=welcome-sign-key WELCOME_BILLING_SIGN_KEY=welcome-billing-sign-key BILLKEY_ENCRYPTION_KEY=billkey-encryption-key"
fi
for pair in $PAIRS; do
  if gcloud secrets describe "${pair#*=}" --project "$PROJECT" >/dev/null 2>&1; then
    SECRETS="${SECRETS:+$SECRETS,}$pair:latest"
  fi
done
echo "Social sign-in: kakao id=${KAKAO_ID:+set} naver id=${NAVER_ID:+set} secrets=${SECRETS:-none}"

BUILD_DIR="$(mktemp -d)/bundle"
"$PY" "$ROOT/scripts/package_local_release.py" --output "$BUILD_DIR" >/dev/null
cp "$ROOT/deploy/cloudrun/Dockerfile" "$BUILD_DIR/Dockerfile"

NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
# Firebase Hosting forwards with the service's primary (hash) run.app host;
# keep the deterministic host too. Empty on the very first deploy: redeploy once.
LEGACY_HOST="$(gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" \
  --format='value(status.url)' 2>/dev/null | sed 's#^https://##' || true)"
HOSTS="$SERVICE-$NUMBER.$REGION.run.app,${LEGACY_HOST:+$LEGACY_HOST,}factaiwrite.web.app,factaiwrite.firebaseapp.com,factaiwrite-admin.web.app,factaiwrite-admin.firebaseapp.com,factai.co.kr,www.factai.co.kr${EXTRA_HOSTS:+,$EXTRA_HOSTS}"
# The user site is also served on its own domain (Firebase Hosting custom domain).
ORIGINS="https://factaiwrite.web.app,https://factaiwrite.firebaseapp.com,https://factaiwrite-admin.web.app,https://factaiwrite-admin.firebaseapp.com,https://factai.co.kr,https://www.factai.co.kr"
# Main user-site domain and every domain the user site is served on. Sign-in and
# payment return URLs follow the domain the member is using (all must be
# registered at Kakao, Naver and the PG); the main one is the fallback.
PUBLIC_ORIGIN="${HWT_PUBLIC_ORIGIN:-https://factai.co.kr}"
SITE_ORIGINS="https://factai.co.kr,https://www.factai.co.kr,https://factaiwrite.web.app,https://factaiwrite.firebaseapp.com"

# --set-env-vars replaces every variable, so the neural stage setting lives here.
# Production turned it on 2026-12-08 (active gap_editor version: Firestore
# serviceConfig/modelRelease). HWT_NEURAL_MODE=off ./deploy.sh turns it off.
gcloud run deploy "$SERVICE" \
  --project "$PROJECT" --region "$REGION" --source "$BUILD_DIR" \
  --allow-unauthenticated \
  --memory 2Gi --cpu 1 --concurrency 8 --timeout 60 \
  --min-instances 0 --max-instances 2 \
  ${SECRETS:+--set-secrets "$SECRETS"} \
  --set-env-vars "^@^HWT_DEPLOYMENT=hosted@HWT_ACCOUNTS=firebase@HWT_BETA_FREE=${HWT_BETA_FREE:-1}@HWT_NEURAL_MODE=${HWT_NEURAL_MODE:-standard}@HWT_TRAFFIC=$TRAFFIC@KAKAO_CLIENT_ID=$KAKAO_ID@NAVER_CLIENT_ID=$NAVER_ID@HWT_PAYMENTS=$PAYMENTS@WELCOME_MID=$WELCOME_ID@WELCOME_BILLING_MID=$WELCOME_BILLING_ID@PAYMENTS_JOB_AUDIENCE=$JOB_AUDIENCE@PAYMENTS_SCHEDULER_SA=$SCHEDULER_SA@HWT_ALLOWED_HOSTS=$HOSTS@HWT_ALLOWED_ORIGINS=$ORIGINS@HWT_PUBLIC_ORIGIN=$PUBLIC_ORIGIN@HWT_SITE_ORIGINS=$SITE_ORIGINS"

echo "Bundle: $BUILD_DIR"
