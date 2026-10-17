#!/bin/bash
# 注入 iOS build 号（CFBundleVersion）。在 `xcodegen generate` 之前执行。
#
#   ios/tools/set-build-number.sh            # 按当前仓库 git 提交数
#   ios/tools/set-build-number.sh 123        # 显式指定
#   GROWTH_BUILD_NUMBER=123 ios/tools/...    # 同上（CI 用）
#
# 结果写到 ios/Config/BuildNumber.local.xcconfig（gitignore，不弄脏工作区）。
# 不执行这个脚本时 build 号是 Config/Base.xcconfig 里的默认 19。
#
# 为什么按提交数：TestFlight 要求同一营销版本下 build 号严格递增；提交数单调、可复现，
# 任何一台机器在同一个提交上算出来的都一样，能从 build 号反查到源码。
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"          # ios/
OUT="$HERE/Config/BuildNumber.local.xcconfig"

N="${1:-${GROWTH_BUILD_NUMBER:-}}"
if [ -z "$N" ]; then
  if git -C "$HERE" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    N="$(git -C "$HERE" rev-list --count HEAD)"
  else
    echo "set-build-number: 不在 git 仓库里，也没有给出 build 号；保留默认值（Config/Base.xcconfig）" >&2
    rm -f "$OUT"
    exit 0
  fi
fi
if ! [[ "$N" =~ ^[0-9]+$ ]] || [ "$N" -lt 1 ]; then
  echo "set-build-number: build 号必须是正整数，收到「$N」" >&2
  exit 1
fi
printf '// 由 tools/set-build-number.sh 生成，勿手改、勿提交\nCURRENT_PROJECT_VERSION = %s\n' "$N" > "$OUT"
echo "set-build-number: CURRENT_PROJECT_VERSION = $N"
