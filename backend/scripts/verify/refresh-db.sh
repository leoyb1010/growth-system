#!/usr/bin/env bash
set -euo pipefail

ROOT=/Users/leo/WorkBuddy/20260421163042/growth-system
VERIFY=/private/tmp/growth-verify/verify.sqlite

lsof -ti :58941 | xargs -r kill || true
sleep 1
find /private/tmp/growth-verify -maxdepth 1 -type f -name 'verify.sqlite*' -delete
sqlite3 "$ROOT/backend/growth_system.sqlite" ".backup '$VERIFY'"
test "$(sqlite3 "$VERIFY" 'pragma integrity_check;' | head -1)" = ok
echo "verify.sqlite 已通过在线备份刷新并完成完整性检查"
