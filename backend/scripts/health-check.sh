#!/bin/bash
# growth-system 健康探针：每 5 分钟由 crontab 调用一次。
# 探测本地健康接口，连续失败则通过飞书 webhook 告警(带 30 分钟节流，避免宕机期间刷屏)。
# crontab 示例:
#   */5 * * * * /Users/leo/WorkBuddy/20260421163042/growth-system/backend/scripts/health-check.sh >> /Users/leo/WorkBuddy/20260421163042/growth-system/backend/backups/health.log 2>&1

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BACKEND_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
HEALTH_URL="${HEALTH_URL:-http://localhost:58931/api/changelog}"
STATE_FILE="${BACKEND_DIR}/backups/.health_alert_state"
THROTTLE_SEC=1800   # 30 分钟内最多告警一次
TS="$(date '+%Y-%m-%d %H:%M:%S')"

# 从 backend/.env 读取飞书 webhook（若配置了）
FEISHU_WEBHOOK_URL=""
if [ -f "${BACKEND_DIR}/.env" ]; then
  FEISHU_WEBHOOK_URL="$(grep -E '^FEISHU_WEBHOOK_URL=' "${BACKEND_DIR}/.env" | head -1 | cut -d= -f2- | tr -d '"'"'"'' | tr -d '\r')"
fi

# 探测：连续 3 次(间隔 5s)都失败才判定为宕机，避免瞬时抖动误报
ok=0
for i in 1 2 3; do
  if curl -sf --noproxy '*' --max-time 8 "${HEALTH_URL}" >/dev/null 2>&1; then ok=1; break; fi
  sleep 5
done

if [ "${ok}" = "1" ]; then
  # 恢复：清掉告警状态，便于下次宕机能立即再报
  rm -f "${STATE_FILE}" 2>/dev/null
  echo "[${TS}] OK"
  exit 0
fi

echo "[${TS}] ❌ 健康检查失败: ${HEALTH_URL}"

# 节流：距上次告警不足 THROTTLE_SEC 则不重复发
now=$(date +%s)
last=0
[ -f "${STATE_FILE}" ] && last="$(cat "${STATE_FILE}" 2>/dev/null || echo 0)"
if [ $((now - last)) -lt "${THROTTLE_SEC}" ]; then
  echo "[${TS}] (告警节流中，跳过发送)"
  exit 1
fi

if [ -n "${FEISHU_WEBHOOK_URL}" ]; then
  text="【增长系统告警】后端健康检查失败\n接口 ${HEALTH_URL} 连续无响应，服务可能已宕机，请尽快排查(pm2 状态 / ./start-prod.sh)。\n时间：${TS}"
  if curl -sf --noproxy '*' --max-time 8 -H 'Content-Type: application/json' \
       -d "{\"msg_type\":\"text\",\"content\":{\"text\":\"${text}\"}}" \
       "${FEISHU_WEBHOOK_URL}" >/dev/null 2>&1; then
    echo "[${TS}] 已发送飞书告警"
    echo "${now}" > "${STATE_FILE}"
  else
    echo "[${TS}] ⚠️ 飞书告警发送失败"
  fi
else
  echo "[${TS}] ⚠️ 未配置 FEISHU_WEBHOOK_URL，无法外发告警(仅记录日志)"
  echo "${now}" > "${STATE_FILE}"
fi
exit 1
