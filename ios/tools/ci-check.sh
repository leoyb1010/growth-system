#!/bin/bash
# iOS 编译门禁（CI 与本地共用）：build 号 → xcodegen → iPhone 模拟器 build+test → iPad 模拟器 build → 告警清零。
#
#   ios/tools/ci-check.sh                 # 在仓库根或 ios/ 下执行均可
#   ALLOW_WARNINGS=1 ios/tools/ci-check.sh   # 只报告告警数，不因告警失败
#
# 不签名（CODE_SIGNING_ALLOWED=NO）、不连任何后端、不装真机。产物放 $GROWTH_CI_OUT（默认 ios/build/ci）。
set -euo pipefail
IOS="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${GROWTH_CI_OUT:-$IOS/build/ci}"
DD="$OUT/DerivedData"
mkdir -p "$OUT"
rm -rf "$OUT/test.xcresult"   # xcodebuild 拒绝覆盖已有结果包
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

command -v xcodegen >/dev/null || { echo "ci-check: 缺 xcodegen（brew install xcodegen）" >&2; exit 2; }
command -v xcodebuild >/dev/null || { echo "ci-check: 缺 Xcode（需要完整 Xcode，不是 Command Line Tools）" >&2; exit 2; }

pick() {  # $1 = 设备名前缀（iPhone / iPad）
  xcrun simctl list devices available -j | python3 -c '
import json, sys
prefix = sys.argv[1]
j = json.load(sys.stdin)
for runtime, ds in sorted(j["devices"].items(), reverse=True):
    if "iOS" not in runtime: continue
    for d in ds:
        if d.get("isAvailable", True) and d["name"].startswith(prefix):
            print(d["udid"]); sys.exit(0)
sys.exit(1)' "$1"
}

echo "== build 号"
"$IOS/tools/set-build-number.sh"

echo "== xcodegen（默认不带推送能力，与免费账号装机一致）"
(cd "$IOS" && env -u GROWTH_PUSH xcodegen generate --quiet)

IPHONE="$(pick iPhone)" || { echo "ci-check: 没有可用的 iPhone 模拟器" >&2; exit 2; }
IPAD="$(pick iPad)" || { echo "ci-check: 没有可用的 iPad 模拟器" >&2; exit 2; }
echo "== iPhone 模拟器 $IPHONE / iPad 模拟器 $IPAD"

set +e
(cd "$IOS" && xcodebuild -project GrowthApp.xcodeproj -scheme GrowthApp -sdk iphonesimulator \
  -destination "id=$IPHONE" -derivedDataPath "$DD" -resultBundlePath "$OUT/test.xcresult" \
  CODE_SIGNING_ALLOWED=NO clean build test) > "$OUT/iphone.log" 2>&1
IPHONE_RC=$?
(cd "$IOS" && xcodebuild -project GrowthApp.xcodeproj -scheme GrowthApp -sdk iphonesimulator \
  -destination "id=$IPAD" -derivedDataPath "$DD" CODE_SIGNING_ALLOWED=NO build) > "$OUT/ipad.log" 2>&1
IPAD_RC=$?
set -e

grep -E "Executed [0-9]+ tests" "$OUT/iphone.log" | tail -1 || true
grep -E "\*\* (BUILD|TEST) (SUCCEEDED|FAILED) \*\*" "$OUT/iphone.log" "$OUT/ipad.log" || true

# 编译告警：只数编译器 / 链接器格式的「<文件>: warning:」，去重（同一条在 build 与 test 阶段会各出一次）
WARN="$(cat "$OUT/iphone.log" "$OUT/ipad.log" | grep -E ': warning: ' | sed -E 's/^[[:space:]]+//' | sort -u || true)"
WARN_COUNT=0
[ -n "$WARN" ] && WARN_COUNT=$(printf '%s\n' "$WARN" | wc -l | tr -d ' ')
echo "== 编译告警：$WARN_COUNT 条"
if [ "$WARN_COUNT" -gt 0 ]; then printf '%s\n' "$WARN"; fi

if [ "$IPHONE_RC" -ne 0 ]; then echo "ci-check: iPhone build/test 失败，见 $OUT/iphone.log" >&2; grep -E "error:|failed" "$OUT/iphone.log" | head -40 >&2; exit 1; fi
if [ "$IPAD_RC" -ne 0 ]; then echo "ci-check: iPad build 失败，见 $OUT/ipad.log" >&2; grep -E "error:" "$OUT/ipad.log" | head -40 >&2; exit 1; fi
if [ "$WARN_COUNT" -gt 0 ] && [ "${ALLOW_WARNINGS:-0}" != "1" ]; then echo "ci-check: 告警必须为 0" >&2; exit 1; fi
echo "ci-check: OK"
