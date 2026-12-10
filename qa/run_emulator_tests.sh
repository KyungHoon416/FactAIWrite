#!/usr/bin/env bash
# Run the Firestore-backed member tests against the local emulator (needs Java).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
exec firebase emulators:exec --only firestore --project demo-hwt \
  "$ROOT/.venv/bin/python -m unittest qa.test_members_emulator qa.test_retired_intake_emulator qa.test_payments_emulator -v"
