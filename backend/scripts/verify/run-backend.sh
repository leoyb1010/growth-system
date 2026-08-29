#!/usr/bin/env bash
set -euo pipefail

ROOT=/Users/leo/WorkBuddy/20260421163042/growth-system
ENV_FILE=/private/tmp/growth-verify/verify.env

test -f "$ENV_FILE" || "$ROOT/backend/scripts/verify/mkenv.sh"

# 隔离栈放在 /private/tmp 下，而 macOS 会定期清理该目录里久未访问的文件：
# 隔了几天再来验收时，verify.env 与 verify.sqlite 可能已被吞掉。
# env 缺失上面那行会自动补，库缺失则必须补——否则 Sequelize 会当场建一个空库，
# 验收跑在空数据上，满屏空态会被误读成"界面炸了"。
if [ ! -f /private/tmp/growth-verify/verify.sqlite ]; then
  echo "⚠️ verify.sqlite 不存在（多半被 /private/tmp 日清吞掉），正在从生产库在线备份重建…"
  "$ROOT/backend/scripts/verify/refresh-db.sh"
fi

grep -qx 'DB_STORAGE=/private/tmp/growth-verify/verify.sqlite' "$ENV_FILE"
grep -qx 'AUDIT_MODE=1' "$ENV_FILE"

cd "$ROOT/backend"
export DOTENV_PATH="$ENV_FILE"
exec node src/app.js
