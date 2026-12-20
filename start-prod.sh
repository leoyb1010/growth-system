#!/bin/bash
# Growth System 生产环境启动脚本
# 使用方式: ./start-prod.sh
#
# 这是应急/手动重启的唯一入口（health-check.sh 自愈也调它），因此必须与
# .github/workflows/auto-deploy.yml 的部署路径保持一致：先迁移、再用同一组 pm2 参数启动。
# 两条路径一旦分叉，pm2 save 出来的 dump 就不是线上那一个，开机 resurrect 会起错形态。
#
# 安全要求：
# - JWT_SECRET 必须在 .env 或环境变量中设置，否则启动失败
# - AI 配置从 backend/.env 读取，不再硬编码在此脚本中

cd "$(dirname "$0")"

# 加载 backend/.env 中的环境变量（如果存在）
if [ -f "backend/.env" ]; then
  set -a
  source backend/.env
  set +a
  echo "已加载 backend/.env"
fi

# 生产环境变量（.env 未覆盖时使用）
export NODE_ENV=${NODE_ENV:-production}
export DB_DIALECT=${DB_DIALECT:-sqlite}
# 默认端口必须与 Cloudflare 隧道(~/.cloudflared/config.yml)及 vite 代理一致 = 58931
# 历史默认值 3001 与隧道不符，会导致 .env 未显式设置 PORT 时线上失联
export PORT=${PORT:-58931}

# Node 22 闸门（2026-10-12）：交互 shell 的 PATH 里 /opt/homebrew/bin/node 是 Node 26，直接跑本脚本会把
# 生产进程拉到 26，下次 CI 的「Assert Node 22」就会拦下部署。与 runner 一致，优先用 ~/.local/bin/node（→ Node 22）。
if [ -x "$HOME/.local/bin/node" ]; then export PATH="$HOME/.local/bin:$PATH"; fi
case "$(node -v)" in
  v22.*) ;;
  *) echo "❌ 需要 Node 22，当前 $(node -v)（检查 ~/.local/bin/node）"; exit 1 ;;
esac

# JWT_SECRET: 生产环境必须显式设置
if [ -z "$JWT_SECRET" ] || [ "$JWT_SECRET" = "growth-secret-key-2026" ]; then
  echo "❌ 错误：生产环境必须设置强 JWT_SECRET"
  echo "   请在 backend/.env 中添加：JWT_SECRET=$(openssl rand -hex 32)"
  echo "   或通过环境变量传入：JWT_SECRET=xxx ./start-prod.sh"
  exit 1
fi

# AI 助手配置：如果未设置 API Key，AI 功能降级为 mock
if [ -n "$AI_LLM_API_KEY" ]; then
  export AI_LLM_PROVIDER=${AI_LLM_PROVIDER:-openai-compatible}
  export AI_LLM_MODEL=${AI_LLM_MODEL:-cn/deepseek-v4.1-flash}
  export AI_LLM_BASE_URL=${AI_LLM_BASE_URL:-http://127.0.0.1:8319/v1}
else
  export AI_LLM_PROVIDER=mock
  echo "⚠️  AI_LLM_API_KEY 未设置，AI 功能降级为 mock 模式"
fi

echo "========================================="
echo "  Growth System 生产环境启动"
echo "========================================="
echo "NODE_ENV:         $NODE_ENV"
echo "DB_DIALECT:       $DB_DIALECT"
echo "PORT:             $PORT"
echo "JWT_SECRET:       configured"
echo "AI_LLM_PROVIDER:  $AI_LLM_PROVIDER"
echo "========================================="

# 检查前端产物是否可用。
# 判目录存在是不够的：build/ 在、但 index.html 缺失（构建写盘阶段被杀/磁盘满）时，
# /health 的 frontend_ready 会恒 false → 哨兵每 30 分钟自愈一次 → 而重启并不重建前端，
# 于是陷入「重启修不好」的循环。判文件才判到了点子上。
if [ ! -f "frontend/build/index.html" ]; then
  echo "前端产物缺失（frontend/build/index.html 不存在），开始构建..."
  (cd frontend && npm install && npm run build)
  if [ ! -f "frontend/build/index.html" ]; then
    echo "❌ 前端构建后仍无 index.html，中止启动（起来也是全站 404）"
    exit 1
  fi
fi

# 数据库迁移（只增不改不删、幂等、可重放）。
# 本脚本是应急手动重启入口，必须与 .github/workflows/auto-deploy.yml 走同一条路径：
# 否则「代码已是新版、库还没迁移」的组合会被这里悄悄拉起来。
# 迁移失败即中止：schema 与代码不匹配时起服务只会写坏数据，比继续停机更糟。
# 确因迁移阻塞需强行拉起时：SKIP_MIGRATE=1 ./start-prod.sh
if [ "${SKIP_MIGRATE:-0}" = "1" ]; then
  echo "⚠️  SKIP_MIGRATE=1，已跳过数据库迁移（仅限应急，事后必须补跑 npm run db:migrate）"
else
  echo "执行数据库迁移..."
  # 启动关键路径不依赖 npm 缓存/日志目录（外盘 I/O 卡顿不能阻止自愈）。
  if ! (cd backend && /usr/bin/python3 scripts/run-with-timeout.py 60 node src/migrations/run.js); then
    echo "❌ 数据库迁移失败，已中止启动（代码与库 schema 不一致时启动会写坏数据）"
    echo "   排查后重试；确需强行拉起：SKIP_MIGRATE=1 ./start-prod.sh"
    exit 1
  fi
fi

# 生产进程不携带代理变量（与 auto-deploy.yml Restart 步一致，2026-08-29 产品决策）：
# 本机 shell 常年带全局代理，pm2 会把它灌进进程，POPO/DeepSeek 就押在代理存活上。
#
# 2026-09-02 第七轮审计补 ALL_PROXY/all_proxy：axios 的 proxy-from-env 在没有 https_proxy
# 时会回落到 all_proxy，只 unset HTTP_/HTTPS_ 两族等于没解除依赖（pm2 env 实证）。
# 这条 unset 刻意放在 source backend/.env 之后：.env 里若出现代理键也要被清掉。
unset HTTP_PROXY HTTPS_PROXY http_proxy https_proxy ALL_PROXY all_proxy NO_PROXY no_proxy

# 使用 pm2 启动（如果已安装），否则直接 node
if command -v pm2 &> /dev/null; then
  echo "使用 pm2 启动..."
  # ⚠️ 必须显式 export AI 环境变量，pm2 start 只继承当前 shell 环境
  export AI_LLM_PROVIDER="${AI_LLM_PROVIDER}"
  export AI_LLM_API_KEY="${AI_LLM_API_KEY}"
  export AI_LLM_MODEL="${AI_LLM_MODEL}"
  export AI_LLM_BASE_URL="${AI_LLM_BASE_URL}"
  # pm2 delete + start 避免 restart 导致的 SQLITE_READONLY 问题（刻意为之，勿改回 restart）
  pm2 delete growth-system 2>/dev/null || true
  # 启动参数必须与 auto-deploy.yml 的 Restart 步逐字一致（含仓库根为 cwd 的脚本路径）：
  # 两边不一致时，本脚本的 pm2 save 会把另一种形态的进程存进 dump，
  # 之后 pm2 resurrect 恢复出来的就不是线上那一个（曾丢过 --max-memory-restart 护栏）。
  if ! pm2 start backend/src/app.js --name growth-system --update-env --max-memory-restart 500M --time --kill-timeout 8000; then
    echo "❌ pm2 启动失败，未执行 pm2 save（避免把空进程列表写进 dump，导致开机 resurrect 起不来）"
    exit 1
  fi
  pm2 save
  echo "pm2 启动完成。使用 'pm2 logs growth-system' 查看日志"
else
  echo "使用 node 启动..."
  node backend/src/app.js
fi
