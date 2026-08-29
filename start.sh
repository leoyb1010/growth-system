#!/bin/bash
# 增长组业务管理系统 —— 本地开发启动脚本（前端+后端同端口 3001）
#
# ⚠️ 这台机器既是开发机又是生产机，而本脚本会用 NODE_ENV=development
#    连上 backend/growth_system.sqlite —— 也就是生产库本身。开发模式下
#    全局错误兜底会把 err.message 原文返回给前端（见 backend/src/app.js），
#    且任何写操作直接落在真实业务数据上。
#
#    生产启动/重启一律用 ./start-prod.sh（pm2 delete + start，防 SQLITE_READONLY）。

set -euo pipefail
cd "$(dirname "$0")"

if [ "${ALLOW_DEV_ON_PROD_DB:-0}" != "1" ]; then
  if command -v pm2 >/dev/null 2>&1 && pm2 pid growth-system >/dev/null 2>&1 \
     && [ -n "$(pm2 pid growth-system 2>/dev/null | tr -d '[:space:]')" ]; then
    echo "❌ 拒绝启动：生产进程 growth-system 正在 pm2 中运行。"
    echo "   本脚本是开发模式，会连同一个生产库并泄漏错误堆栈。"
    echo "   · 要重启生产 → ./start-prod.sh"
    echo "   · 确实要在本机起开发实例 → ALLOW_DEV_ON_PROD_DB=1 ./start.sh"
    echo "     （建议改用隔离库：DB_STORAGE=/private/tmp/growth-verify/verify.sqlite）"
    exit 1
  fi
fi

export DB_DIALECT=sqlite
export NODE_ENV=development

echo "🚀 启动增长组业务管理系统（开发模式）..."
echo "   后端端口: 3001 (同时托管前端静态文件)"
echo "   数据库:   ${DB_STORAGE:-backend/growth_system.sqlite}"
echo "   访问地址: http://localhost:3001"

node backend/src/app.js
