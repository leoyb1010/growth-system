#!/usr/bin/env bash
# 重构期专用：把构建产物输出到临时目录，绝不覆盖生产托管的 frontend/build。
# 生产发布仍走 npm run build（由 auto-deploy.yml 调用），两者互不干扰。
set -euo pipefail
OUT="${1:-/private/tmp/growth-ui-preview}"
cd "$(dirname "$0")"
npx vite build --outDir "$OUT" --emptyOutDir
echo "预览产物: $OUT"
