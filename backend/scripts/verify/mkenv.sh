#!/usr/bin/env bash
set -euo pipefail

ROOT=/Users/leo/WorkBuddy/20260421163042/growth-system
SRC="$ROOT/backend/.env"
OUT=/private/tmp/growth-verify/verify.env

mkdir -p /private/tmp/growth-verify
umask 077

# 只继承验收登录所需的 JWT 密钥；外发、邮箱、LLM、第三方凭证一律不进入隔离栈。
grep -E '^JWT_SECRET=' "$SRC" > "$OUT"
cat >> "$OUT" <<'EOF'
PORT=58941
DB_DIALECT=sqlite
DB_STORAGE=/private/tmp/growth-verify/verify.sqlite
RATE_LIMIT_MAX=100000
NODE_ENV=test
AUDIT_MODE=1
FORECAST_CRON_ENABLED=false
EOF

chmod 600 "$OUT"
echo "verify.env 已重建（隔离凭证允许列表）"
