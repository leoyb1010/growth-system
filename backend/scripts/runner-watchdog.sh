#!/bin/bash
# growth-system self-hosted runner 看门狗：每 5 分钟由 crontab 调用。
#
# 解决的故障模式：断网 → runner 长轮询挂死 → 进程还活着但 GitHub 侧显示 offline →
# push 后的自动部署 job 排队不被领取（launchd KeepAlive 也救不了，因为进程没死）。
#
# 逻辑：查 GitHub 侧 runner 状态；连续 2 次确认 offline、且该 runner 没有进行中的 job
# (无 Runner.Worker) 时，用 launchctl kickstart -k 强制重启监听进程并外发告警(POPO 优先)。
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

# 从 backend/.env 取单个键：cron 下不整体 source .env，避免把生产变量带进本脚本环境。
# 末尾 `|| true`：本脚本是 `set -uo pipefail`，grep 找不到键时 pipefail 会让整条管道
# 返回 1；虽然这里没有 errexit 不会当场退出，但 backup.sh 同款写法就是这样被 trap
# 吞掉整段告警的（2026-09-02 第七轮审计 S-4），统一按安全写法收口。
read_env() {
  [ -f "${BACKEND_DIR}/.env" ] || { echo ""; return 0; }
  grep -E "^$1=" "${BACKEND_DIR}/.env" | head -1 | cut -d= -f2- | tr -d '"'"'"'' | tr -d '\r' || true
}

# 运维专用凭证文件（2026-09-02 第七轮审计 M-15）。
#
# 此前 RUNNER_WATCHDOG_GH_TOKEN 与业务变量同放 backend/.env，而 start-prod.sh 与
# auto-deploy 的 Restart 步都会 `set -a; . backend/.env`，于是一个 GitHub 全权限
# 用户令牌被整份注入生产 node 进程的环境（pm2 env 实证），任何能读进程环境或
# pm2 dump 的路径都能拿到它——而这个令牌只有这个看门狗脚本需要。
# 拆到 backend/.env.ops（不进 dotenv、不被 source），并保留对 .env 的兜底读取，
# 这样其他机器上还没拆的环境不会因为这次改动突然失去令牌。
read_ops_env() {
  [ -f "${BACKEND_DIR}/.env.ops" ] || { echo ""; return 0; }
  grep -E "^$1=" "${BACKEND_DIR}/.env.ops" | head -1 | cut -d= -f2- | tr -d '"'"'"'' | tr -d '\r' || true
}

# 告警通道凭证（复用 backend/.env，未配置则只记日志不外发）
POPO_APP_KEY="$(read_env POPO_APP_KEY)"
POPO_APP_SECRET="$(read_env POPO_APP_SECRET)"
POPO_ADMIN_RECEIVER="$(read_env POPO_ADMIN_RECEIVER)"
POPO_BASE_URL="$(read_env POPO_BASE_URL)"
POPO_BASE_URL="${POPO_BASE_URL:-https://open.popo.netease.com}"
FEISHU_WEBHOOK_URL="$(read_env FEISHU_WEBHOOK_URL)"

# GitHub token：优先 backend/.env.ops（运维专用，不进生产进程环境），
# 其次 backend/.env 的同名键（老布局兜底），最后 gh keyring
# （交互 shell 可用，cron 下 Keychain 不可达会拿不到）。
GH_TOKEN_VAL="$(read_ops_env RUNNER_WATCHDOG_GH_TOKEN)"
[ -z "${GH_TOKEN_VAL}" ] && GH_TOKEN_VAL="$(read_env RUNNER_WATCHDOG_GH_TOKEN)"
[ -z "${GH_TOKEN_VAL}" ] && GH_TOKEN_VAL="$(${GH_BIN} auth token 2>/dev/null || true)"

# 监控清单：repo|runnerName|launchdLabel|listenerDir
RUNNERS=(
  "leoyb1010/growth-system|LeodeMac-mini|actions.runner.leoyb1010-growth-system.LeodeMac-mini|/Users/leo/actions-runner"
  "leoyb1010/chinabridge|LeodeMac-mini-Chinabridge|actions.runner.leoyb1010-chinabridge.LeodeMac-mini-Chinabridge|/Users/leo/chinabridge-actions-runner"
  "leoyb1010/dipai|LeodeMac-mini-Dipai|actions.runner.leoyb1010-dipai.LeodeMac-mini-Dipai|/Users/leo/dipai-actions-runner"
  "leoyb1010/leonote|LeodeMac-mini-Leonote|actions.runner.leoyb1010-leonote.LeodeMac-mini-Leonote|/Users/leo/leonote-actions-runner"
)

# ---------------------------------------------------------------------------
# 外发通道
# POPO 契约与 backend/src/services/popoService.js 一致（改那边这里要同步改）：
#   POST {base}/open-apis/robots/v1/token        {appKey,appSecret} → data.accessToken
#   POST {base}/open-apis/robots/v1/im/send-msg  头 Open-Access-Token；
#                                                体 {receiver,msgType:'text',message:{content}}
# receiver 为用户邮箱原文或群 sessionId（不加前缀）；正文 3000 字硬上限。
# HTTP 200 不代表成功，必须判 body.errcode===0。
# 所有 curl 都带 --max-time：本脚本在 cron 里跑，任何一次网络僵死都不许阻塞。
# ---------------------------------------------------------------------------
send_popo() {
  local text="$1" token_payload token_resp token msg_payload send_resp
  if [ -z "${POPO_APP_KEY}" ] || [ -z "${POPO_APP_SECRET}" ] || [ -z "${POPO_ADMIN_RECEIVER}" ]; then
    return 1
  fi

  # 用 python3 组 JSON 而非字符串拼接：正文含换行/引号时手拼会产出非法 JSON
  token_payload="$(P_K="${POPO_APP_KEY}" P_S="${POPO_APP_SECRET}" python3 -c \
    'import json,os;print(json.dumps({"appKey":os.environ["P_K"],"appSecret":os.environ["P_S"]}))' 2>/dev/null)" || return 1
  token_resp="$(curl -s --noproxy '*' --max-time 10 -H 'Content-Type: application/json' \
    -d "${token_payload}" "${POPO_BASE_URL}/open-apis/robots/v1/token" 2>/dev/null)" || return 1
  token="$(printf '%s' "${token_resp}" | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
    print(d["data"]["accessToken"] if d.get("errcode") == 0 else "")
except Exception:
    print("")
' 2>/dev/null)"
  # token 只进变量不进日志
  if [ -z "${token}" ]; then return 1; fi

  msg_payload="$(P_TO="${POPO_ADMIN_RECEIVER}" P_TEXT="${text}" python3 -c \
    'import json,os;print(json.dumps({"receiver":os.environ["P_TO"],"msgType":"text","message":{"content":os.environ["P_TEXT"][:3000]}}))' 2>/dev/null)" || return 1
  send_resp="$(curl -s --noproxy '*' --max-time 10 -H 'Content-Type: application/json' \
    -H "Open-Access-Token: ${token}" -d "${msg_payload}" \
    "${POPO_BASE_URL}/open-apis/robots/v1/im/send-msg" 2>/dev/null)" || return 1
  printf '%s' "${send_resp}" | python3 -c '
import json, sys
try:
    sys.exit(0 if json.load(sys.stdin).get("errcode") == 0 else 1)
except Exception:
    sys.exit(1)
' 2>/dev/null
}

send_feishu() {
  local text="$1" payload
  [ -n "${FEISHU_WEBHOOK_URL}" ] || return 1
  payload="$(F_TEXT="${text}" python3 -c \
    'import json,os;print(json.dumps({"msg_type":"text","content":{"text":os.environ["F_TEXT"]}}))' 2>/dev/null)" || return 1
  curl -sf --noproxy '*' --max-time 10 -H 'Content-Type: application/json' \
    -d "${payload}" "${FEISHU_WEBHOOK_URL}" >/dev/null 2>&1
}

# 两条通道都试：POPO 是主通道，飞书配了就一并发。任一条成功即返回 0。
notify() {
  local text="$1" sent=1
  if send_popo "${text}"; then
    sent=0
    echo "[${TS}] 已发送 POPO 告警"
  elif [ -n "${POPO_APP_KEY}" ]; then
    echo "[${TS}] ⚠️ POPO 告警发送失败"
  fi
  if [ -n "${FEISHU_WEBHOOK_URL}" ]; then
    if send_feishu "${text}"; then
      sent=0
      echo "[${TS}] 已发送飞书告警"
    else
      echo "[${TS}] ⚠️ 飞书告警发送失败"
    fi
  fi
  return "${sent}"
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

  if ! notify "【Runner 看门狗】${name}(${repo}) 在 GitHub 侧 offline
处置：${kick}
影响：该仓库 push 后自动部署会排队不执行。
时间：${TS}"; then
    echo "[${TS}] ${name}: 无可用外发通道(POPO/飞书均未配置或均失败)，仅记录日志"
  fi
  echo "${now}" > "${ALERT_STATE}"
done
exit 0
