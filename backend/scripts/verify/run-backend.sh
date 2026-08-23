#!/usr/bin/env bash
set -euo pipefail

ROOT=/Users/leo/WorkBuddy/20260421163042/growth-system
ENV_FILE=/private/tmp/growth-verify/verify.env

test -f "$ENV_FILE" || "$ROOT/backend/scripts/verify/mkenv.sh"
grep -qx 'DB_STORAGE=/private/tmp/growth-verify/verify.sqlite' "$ENV_FILE"
grep -qx 'AUDIT_MODE=1' "$ENV_FILE"

cd "$ROOT/backend"
export DOTENV_PATH="$ENV_FILE"
exec node src/app.js
