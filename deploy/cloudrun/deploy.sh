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

# Opt-in usage statistics are switched on or off on the live service only, after
# the privacy notice checks (docs/BACKEND_HANDOFF.md section 11):
#   gcloud run services update hwt-api --update-env-vars HWT_TRAFFIC=on|off
# A redeploy keeps the live value, so it can neither start collection before the
# notice takes effect nor stop it afterwards. HWT_TRAFFIC=on|off ./deploy.sh
# overrides it; if the live value cannot be read, the deploy stops.
if [ -n "${HWT_TRAFFIC:-}" ]; then
  TRAFFIC="$HWT_TRAFFIC"
else
  TRAFFIC="$(gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" \
    --format=json 2>/dev/null | "$PY" -c 'import json, sys
env = json.load(sys.stdin)["spec"]["template"]["spec"]["containers"][0].get("env", [])
print(next((e.get("value", "") for e in env if e["name"] == "HWT_TRAFFIC"), "off"))' 2>/dev/null || true)"
fi
case "$TRAFFIC" in
  on|off) echo "HWT_TRAFFIC after this deploy: $TRAFFIC" ;;
  *) echo "HWT_TRAFFIC must be on or off (got '$TRAFFIC'); if the live value could not be read, rerun with HWT_TRAFFIC=on or HWT_TRAFFIC=off." >&2
     exit 1 ;;
esac

BUILD_DIR="$(mktemp -d)/bundle"
"$PY" "$ROOT/scripts/package_local_release.py" --output "$BUILD_DIR" >/dev/null
cp "$ROOT/deploy/cloudrun/Dockerfile" "$BUILD_DIR/Dockerfile"

NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
# Firebase Hosting forwards with the service's primary (hash) run.app host;
# keep the deterministic host too. Empty on the very first deploy: redeploy once.
LEGACY_HOST="$(gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" \
  --format='value(status.url)' 2>/dev/null | sed 's#^https://##' || true)"
HOSTS="$SERVICE-$NUMBER.$REGION.run.app,${LEGACY_HOST:+$LEGACY_HOST,}factaiwrite.web.app,factaiwrite.firebaseapp.com,factaiwrite-admin.web.app,factaiwrite-admin.firebaseapp.com${EXTRA_HOSTS:+,$EXTRA_HOSTS}"
ORIGINS="https://factaiwrite.web.app,https://factaiwrite.firebaseapp.com,https://factaiwrite-admin.web.app,https://factaiwrite-admin.firebaseapp.com"

# --set-env-vars replaces every variable, so the neural stage setting lives here.
# Production turned it on 2026-12-08 (active gap_editor version: Firestore
# serviceConfig/modelRelease). HWT_NEURAL_MODE=off ./deploy.sh turns it off.
gcloud run deploy "$SERVICE" \
  --project "$PROJECT" --region "$REGION" --source "$BUILD_DIR" \
  --allow-unauthenticated \
  --memory 2Gi --cpu 1 --concurrency 8 --timeout 60 \
  --min-instances 0 --max-instances 2 \
  --set-env-vars "^@^HWT_DEPLOYMENT=hosted@HWT_ACCOUNTS=firebase@HWT_BETA_FREE=${HWT_BETA_FREE:-1}@HWT_NEURAL_MODE=${HWT_NEURAL_MODE:-standard}@HWT_TRAFFIC=$TRAFFIC@HWT_ALLOWED_HOSTS=$HOSTS@HWT_ALLOWED_ORIGINS=$ORIGINS"

echo "Bundle: $BUILD_DIR"
