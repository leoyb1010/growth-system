#!/usr/bin/env bash
# 重构期专用：把构建产物输出到临时目录，绝不覆盖生产托管的 frontend/build。
# 生产发布仍走 npm run build（由 auto-deploy.yml 调用），两者互不干扰。
set -euo pipefail
OUT="${1:-/private/tmp/growth-ui-preview}"
if [ "$#" -gt 0 ]; then shift; fi
cd "$(dirname "$0")"
node scripts/update-pwa-revision.js
# CSS 语法闸门：vite build 对多余的 } 宽容，但 dev server 会 500 白屏；先严格 parse 一遍
node -e "
const postcss=require('postcss');const fs=require('fs');let bad=0;
for(const f of ['src/styles/shell.css','src/index.css','src/styles/refined.css','src/styles/cockpit.css']){try{postcss.parse(fs.readFileSync(f,'utf8'));}catch(e){console.error('CSS 语法错误:',f,e.message);bad=1;}}
process.exit(bad);" || { echo "❌ CSS 语法错误，构建中止"; exit 1; }
# Optional explicit config/loader arguments let isolated audits keep caches out of shared dependencies.
npx vite build --outDir "$OUT" --emptyOutDir "$@"
echo "预览产物: $OUT"
