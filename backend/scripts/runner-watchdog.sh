#!/bin/bash
# growth-system self-hosted runner 看门狗：每 5 分钟由 crontab 调用。
#
# 解决的故障模式：断网 → runner 长轮询挂死 → 进程还活着但 GitHub 侧显示 offline →
# push 后的自动部署 job 排队不被领取（launchd KeepAlive 也救不了，因为进程没死）。
#
# 逻辑：查 GitHub 侧 runner 状态；连续 2 次确认 offline、且该 runner 没有进行中的 job
# (无 Runner.Worker) 时，用 launchctl kickstart -k 强制重启监听进程并飞书告警。
#
# 全程 fail-safe：拿不到 token / API 失败 / 状态未知 一律不动手，只记日志。
# 动作(kickstart+告警)受 30 分钟节流约束，避免持续断网时反复拉活/刷屏。
set -uo pipefail

GH_BIN="/opt/homebrew/bin/gh"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BACKEND_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
STATE_DIR="${BACKEND_DIR}/backups"
THROTTLE_SEC=1800   # 30 分钟内最多拉活/告警一次
TS="$(date '+%Y-%m-%d %H:%M:%S')"
UID_NUM="$(id -u)"

mkdir -p "${STATE_DIR}" 2>/dev/null || true

# 飞书 webhook（复用 backend/.env，未配置则只记日志不外发）
FEISHU_WEBHOOK_URL=""
if [ -f "${BACKEND_DIR}/.env" ]; then
  FEISHU_WEBHOOK_URL="$(grep -E '^FEISHU_WEBHOOK_URL=' "${BACKEND_DIR}/.env" | head -1 | cut -d= -f2- | tr -d '"'"'"'' | tr -d '\r')"
fi

# GitHub token：优先 backend/.env 的 RUNNER_WATCHDOG_GH_TOKEN（cron 可读），
# 兜底 gh keyring（交互 shell 可用，cron 下 Keychain 不可达会拿不到）。
GH_TOKEN_VAL=""
if [ -f "${BACKEND_DIR}/.env" ]; then
  GH_TOKEN_VAL="$(grep -E '^RUNNER_WATCHDOG_GH_TOKEN=' "${BACKEND_DIR}/.env" | head -1 | cut -d= -f2- | tr -d '"'"'"'' | tr -d '\r')"
fi
[ -z "${GH_TOKEN_VAL}" ] && GH_TOKEN_VAL="$(${GH_BIN} auth token 2>/dev/null || true)"

# 监控清单：repo|runnerName|launchdLabel|listenerDir
RUNNERS=(
  "leoyb1010/growth-system|LeodeMac-mini|actions.runner.leoyb1010-growth-system.LeodeMac-mini|/Users/leo/actions-runner"
  "leoyb1010/chinabridge|LeodeMac-mini-Chinabridge|actions.runner.leoyb1010-chinabridge.LeodeMac-mini-Chinabridge|/Users/leo/chinabridge-actions-runner"
  "leoyb1010/dipai|LeodeMac-mini-Dipai|actions.runner.leoyb1010-dipai.LeodeMac-mini-Dipai|/Users/leo/dipai-actions-runner"
  "leoyb1010/leonote|LeodeMac-mini-Leonote|actions.runner.leoyb1010-leonote.LeodeMac-mini-Leonote|/Users/leo/leonote-actions-runner"
)

send_feishu() {
  local text="$1"
  [ -z "${FEISHU_WEBHOOK_URL}" ] && return 1
  curl -sf --noproxy '*' --max-time 8 -H 'Content-Type: application/json' \
    -d "{\"msg_type\":\"text\",\"content\":{\"text\":\"${text}\"}}" \
    "${FEISHU_WEBHOOK_URL}" >/dev/null 2>&1
}

get_status() {
  # 输出 runner 的 GitHub 侧 status(online/offline)；任何失败输出空串
  local repo="$1" name="$2"
  [ -z "${GH_TOKEN_VAL}" ] && { echo ""; return 0; }
  # -L：仓库改名后 API 返回 301，需跟随重定向（chinabridge 踩过）
  curl -sL --noproxy '*' --max-time 10 \
    -H "Authorization: Bearer ${GH_TOKEN_VAL}" -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/${repo}/actions/runners" 2>/dev/null \
  | python3 -c '
import sys, json
try:
    d = json.load(sys.stdin)
    m = {r.get("name"): r.get("status") for r in d.get("runners", [])}
    print(m.get(sys.argv[1], ""))
except Exception:
    print("")
' "${name}" 2>/dev/null
}

for entry in "${RUNNERS[@]}"; do
  IFS='|' read -r repo name label listener <<< "${entry}"
  status="$(get_status "${repo}" "${name}")"
  MARK="${STATE_DIR}/.runner_offline_${name}"
  ALERT_STATE="${STATE_DIR}/.runner_alert_${name}"

  if [ -z "${status}" ]; then
    echo "[${TS}] ${name}: 状态未知(API/token 不可用)，跳过"
    continue
  fi
  if [ "${status}" = "online" ]; then
    rm -f "${MARK}" 2>/dev/null
    echo "[${TS}] ${name}: online"
    continue
  fi

  echo "[${TS}] ${name}: GitHub 侧 ${status}"

  # 进行中 job 保护：有 Runner.Worker 在跑说明正在执行 job，绝不打断
  if pgrep -f "${listener}/bin/Runner.Worker" >/dev/null 2>&1; then
    echo "[${TS}] ${name}: 检测到进行中 job，跳过(不打断)"
    continue
  fi

  # 连续 2 次确认：首次只打标记，下一轮(5min 后)仍 offline 才动手，避开 API 抖动误杀
  if [ ! -f "${MARK}" ]; then
    echo "${TS}" > "${MARK}"
    echo "[${TS}] ${name}: 首次 offline，标记待下轮确认"
    continue
  fi

  # 动作节流：30 分钟内已拉活过则不重复(持续断网时避免反复 kickstart)
  now=$(date +%s); last=0
  [ -f "${ALERT_STATE}" ] && last="$(cat "${ALERT_STATE}" 2>/dev/null || echo 0)"
  if [ $((now - last)) -lt "${THROTTLE_SEC}" ]; then
    echo "[${TS}] ${name}: 已在节流窗口内(上次已处理)，跳过"
    continue
  fi

  # 拉活：kickstart -k(GUI 域)。cron 下若域不可达会失败，best-effort，告警仍会发。
  if launchctl kickstart -k "gui/${UID_NUM}/${label}" >/dev/null 2>&1; then
    kick="已执行 kickstart 强制重启监听进程"
  else
    kick="kickstart 失败(cron 可能无 GUI 域权限，需登录后手动重启该 runner)"
  fi
  echo "[${TS}] ${name}: 连续 offline，${kick}"

  if send_feishu "【Runner 看门狗】${name}(${repo}) 在 GitHub 侧 offline\n处置：${kick}\n影响：该仓库 push 后自动部署会排队不执行。\n时间：${TS}"; then
    echo "[${TS}] ${name}: 已发送飞书告警"
  else
    echo "[${TS}] ${name}: 飞书未配置或发送失败(仅记录日志)"
  fi
  echo "${now}" > "${ALERT_STATE}"
done
exit 0
