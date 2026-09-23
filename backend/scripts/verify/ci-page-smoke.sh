#!/usr/bin/env bash
# 部署前页面冒烟（2026-09-23 v1.101.0）：新前端产物切上线之前，在隔离端口起一个临时实例真实打开主要页面。
#   用法：ci-page-smoke.sh <新产物目录>
# 隔离：生产库的在线备份（sqlite .backup，绝不 cp —— WAL 会拷坏）、随机 JWT 密钥（与生产无关）、
#       AUDIT_MODE=1（定时任务与一切外发禁用）、独立端口与临时目录、不经 pm2；无论成败都停进程、删目录。
# 临时实例启动时会对临时库跑一遍迁移 —— 等于在生产库副本上预演了本次迁移。
set -euo pipefail
unset HTTP_PROXY HTTPS_PROXY http_proxy https_proxy ALL_PROXY all_proxy NO_PROXY no_proxy

BUILD_DIR="$(cd "${1:?用法：ci-page-smoke.sh <新产物目录>}" && pwd)"
test -f "$BUILD_DIR/index.html" || { echo "❌ $BUILD_DIR 没有 index.html"; exit 1; }
BACKEND="$(cd "$(dirname "$0")/../.." && pwd)"
PORT="${SMOKE_PORT:-58951}"
[ "$PORT" != "58931" ] || { echo "❌ 不许用生产端口"; exit 1; }
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "❌ 端口 $PORT 已被占用，不冒险连到别的实例"; exit 1; fi

# 生产库路径：以 backend/.env 的 DB_STORAGE 为准（相对路径按 backend/ 解析），缺省同 config/database
DB_REL="$(grep -E '^DB_STORAGE=' "$BACKEND/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '"'"'" || true)"
DB_REL="${DB_REL:-./growth_system.sqlite}"
case "$DB_REL" in /*) PROD_DB="$DB_REL" ;; *) PROD_DB="$BACKEND/$DB_REL" ;; esac
# 本地演练用：指向隔离库副本，连在线备份都不碰生产库（CI 里不设）
PROD_DB="${SMOKE_SOURCE_DB:-$PROD_DB}"
test -f "$PROD_DB" || { echo "❌ 找不到生产库 $PROD_DB"; exit 1; }

WORK="$(mktemp -d /private/tmp/growth-smoke.XXXXXX)"
PID=""
cleanup() {
  if [ -n "$PID" ]; then
    kill "$PID" 2>/dev/null || true
    # 事件循环若被新代码卡死，SIGTERM 处理函数根本跑不到：等 12 秒还在就强杀，绝不留进程也不让这一步挂住
    for _ in $(seq 1 12); do kill -0 "$PID" 2>/dev/null || break; sleep 1; done
    kill -9 "$PID" 2>/dev/null || true
    wait "$PID" 2>/dev/null || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

sqlite3 "$PROD_DB" ".backup '$WORK/smoke.sqlite'"
test "$(sqlite3 "$WORK/smoke.sqlite" 'pragma integrity_check;' | head -1)" = ok

umask 077
cat > "$WORK/smoke.env" <<ENV
JWT_SECRET=$(openssl rand -hex 32)
PORT=$PORT
DB_DIALECT=sqlite
DB_STORAGE=$WORK/smoke.sqlite
RATE_LIMIT_MAX=100000
NODE_ENV=test
AUDIT_MODE=1
FORECAST_CRON_ENABLED=false
FRONTEND_BUILD_PATH=$BUILD_DIR
ENV

( cd "$BACKEND" && DOTENV_PATH="$WORK/smoke.env" exec node src/app.js > "$WORK/smoke.log" 2>&1 ) &
PID=$!
UP=""
for _ in $(seq 1 60); do
  CODE="$(curl -s --max-time 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/health" || true)"
  if [ "$CODE" = "200" ]; then UP=1; break; fi
  kill -0 "$PID" 2>/dev/null || break
  sleep 1
done
if [ -z "$UP" ]; then
  echo "❌ 临时实例没起来（/health 未就绪）"; tail -n 40 "$WORK/smoke.log" || true; exit 1
fi

DOTENV_PATH="$WORK/smoke.env" SMOKE_BASE="http://127.0.0.1:$PORT" node "$BACKEND/scripts/verify/page-smoke.js" || {
  echo "---- 临时实例日志（末 40 行）----"; tail -n 40 "$WORK/smoke.log" || true; exit 1
}
