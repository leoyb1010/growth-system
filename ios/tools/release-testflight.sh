#!/bin/bash
# 归档 → 导出（app-store-connect）→ 上传 TestFlight。
#
# 需要的环境变量（缺任何一个都会直接报错退出，不会半途失败）：
#   DEVELOPMENT_TEAM   Apple 开发者 Team ID（10 位，developer.apple.com → Membership）
#   ASC_KEY_ID         App Store Connect API Key 的 Key ID
#   ASC_ISSUER_ID      App Store Connect API Key 的 Issuer ID
#   ASC_KEY_PATH       下载的 AuthKey_XXXX.p8 的路径（只下载一次，按存储规则放受控目录，勿入库）
# 可选：
#   GROWTH_PUSH=0      不带推送能力打包（默认 1：TestFlight 包带 aps-environment）
#   DRY_RUN=1          只归档+导出，不上传
#
#   ios/tools/release-testflight.sh
#
# 在 MacBook（有完整 Xcode）上执行。SSH 会话里签名访问不到登录钥匙串：
# 先 `security unlock-keychain ~/Library/Keychains/login.keychain-db`，
# 或用 `launchctl asuser 501` / 在图形会话的终端里跑（见 ios/README.md「发布到 TestFlight」）。
set -euo pipefail
IOS="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

missing=()
for v in DEVELOPMENT_TEAM ASC_KEY_ID ASC_ISSUER_ID ASC_KEY_PATH; do
  [ -n "${!v:-}" ] || missing+=("$v")
done
if [ ${#missing[@]} -gt 0 ]; then
  echo "release-testflight: 缺少环境变量：${missing[*]}" >&2
  echo "  DEVELOPMENT_TEAM=<Team ID> ASC_KEY_ID=<Key ID> ASC_ISSUER_ID=<Issuer ID> ASC_KEY_PATH=<AuthKey_xxx.p8> $0" >&2
  echo "  怎么拿到这些值见 ios/README.md「发布到 TestFlight」。" >&2
  exit 2
fi
[[ "$DEVELOPMENT_TEAM" =~ ^[A-Z0-9]{10}$ ]] || { echo "release-testflight: DEVELOPMENT_TEAM 应为 10 位大写字母数字，收到「$DEVELOPMENT_TEAM」" >&2; exit 2; }
[ -f "$ASC_KEY_PATH" ] || { echo "release-testflight: ASC_KEY_PATH 指向的文件不存在：$ASC_KEY_PATH" >&2; exit 2; }
command -v xcodegen >/dev/null || { echo "release-testflight: 缺 xcodegen（brew install xcodegen）" >&2; exit 2; }
command -v xcodebuild >/dev/null || { echo "release-testflight: 缺完整 Xcode" >&2; exit 2; }

OUT="$IOS/build/release"
ARCHIVE="$OUT/GrowthApp.xcarchive"
EXPORT="$OUT/export"
rm -rf "$OUT"; mkdir -p "$OUT"

AUTH=(-allowProvisioningUpdates
      -authenticationKeyPath "$ASC_KEY_PATH"
      -authenticationKeyID "$ASC_KEY_ID"
      -authenticationKeyIssuerID "$ASC_ISSUER_ID")

echo "== build 号（按 git 提交数；TestFlight 要求同一版本下严格递增）"
"$IOS/tools/set-build-number.sh"

echo "== xcodegen（GROWTH_PUSH=${GROWTH_PUSH:-1}）"
if [ "${GROWTH_PUSH:-1}" = "1" ]; then
  (cd "$IOS" && GROWTH_PUSH=1 xcodegen generate --quiet)
else
  (cd "$IOS" && env -u GROWTH_PUSH xcodegen generate --quiet)
fi

echo "== archive"
xcodebuild -project "$IOS/GrowthApp.xcodeproj" -scheme GrowthApp -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$ARCHIVE" \
  DEVELOPMENT_TEAM="$DEVELOPMENT_TEAM" CODE_SIGN_STYLE=Automatic \
  "${AUTH[@]}" archive | tail -5

echo "== export（app-store-connect）"
sed "s/__TEAM_ID__/$DEVELOPMENT_TEAM/" "$IOS/tools/ExportOptions.plist" > "$OUT/ExportOptions.plist"
xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportPath "$EXPORT" \
  -exportOptionsPlist "$OUT/ExportOptions.plist" "${AUTH[@]}" | tail -5
IPA="$(ls "$EXPORT"/*.ipa 2>/dev/null | head -1)"
[ -n "$IPA" ] || { echo "release-testflight: 导出目录里没有 ipa：$EXPORT" >&2; exit 1; }
VERSION=$(/usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:CFBundleShortVersionString' "$ARCHIVE/Info.plist")
BUILD=$(/usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:CFBundleVersion' "$ARCHIVE/Info.plist")
echo "== 产物 $IPA（$VERSION build $BUILD）"

if [ "${DRY_RUN:-0}" = "1" ]; then echo "DRY_RUN=1：不上传"; exit 0; fi

echo "== upload（altool，App Store Connect API Key）"
# altool 只认固定文件名 AuthKey_<KeyID>.p8，且只在几个固定目录或 API_PRIVATE_KEYS_DIR 里找
KEYDIR="$(mktemp -d)"; trap 'rm -rf "$KEYDIR"' EXIT
cp "$ASC_KEY_PATH" "$KEYDIR/AuthKey_${ASC_KEY_ID}.p8"; chmod 600 "$KEYDIR/AuthKey_${ASC_KEY_ID}.p8"
API_PRIVATE_KEYS_DIR="$KEYDIR" xcrun altool --upload-app -f "$IPA" -t ios \
  --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID"
echo "已上传 $VERSION ($BUILD)。App Store Connect 处理完（通常 5–30 分钟）后在 TestFlight 里可见。"
