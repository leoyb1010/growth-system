#!/bin/bash
# growth-system 健康探针：每 5 分钟由 crontab 调用一次。
# 探测本地健康接口 → 失败则外发告警(POPO 优先、飞书兜底，30 分钟节流)；
# 连续 HEAL_AFTER_FAILS 轮(≈15 分钟)仍失败则调用仓库根 start-prod.sh 自愈(30 分钟内最多一次)。
# 只探测不拉起的话，宕机后是「静默停机」——告警若也发不出去就完全无人知晓。
# crontab 示例:
#   */5 * * * * /Users/leo/WorkBuddy/20260421163042/growth-system/backend/scripts/health-check.sh >> /Users/leo/WorkBuddy/20260421163042/growth-system/backend/backups/health.log 2>&1

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BACKEND_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
ROOT_DIR="$(cd "${BACKEND_DIR}/.." && pwd)"
# 探针必须打真做事的端点。此前指向 /api/changelog —— 它只读一次 JSON 文件并缓存，
# 既不碰数据库也不碰任何业务路由，「进程活着但业务全 500」「库变只读」「前端产物被清空」
# 三类故障它一律返回 200。/health 会实查数据库、报告只读标志位、确认 index.html 还在，
# 任一不满足返回 503（curl -sf 会因此判失败）。
HEALTH_URL="${HEALTH_URL:-http://localhost:58931/health}"
STATE_DIR="${BACKEND_DIR}/backups"
STATE_FILE="${STATE_DIR}/.health_alert_state"
FAIL_FILE="${STATE_DIR}/.health_fail_count"
HEAL_STATE="${STATE_DIR}/.health_heal_state"
THROTTLE_SEC=1800        # 告警：30 分钟内最多一次
HEAL_THROTTLE_SEC=1800   # 自愈：30 分钟内最多一次，避免陷入重启风暴
HEAL_AFTER_FAILS=3       # 连续 3 轮确认宕机才动手，避开单轮网络抖动
HEAL_TIMEOUT_SEC=240     # 自愈硬超时：cron 任务绝不允许挂死（下一轮 5 分钟后就来）
TS="$(date '+%Y-%m-%d %H:%M:%S')"

mkdir -p "${STATE_DIR}" 2>/dev/null || true

# cron 的 PATH 只有 /usr/bin:/bin，node 与 pm2 都不在其中。不补 PATH 的话
# start-prod.sh 的 `command -v pm2` 会落空并退化成前台 node 启动，把生产进程
# 挂在 cron 子进程上（本轮 cron 一结束就被回收），比不自愈更糟。
export PATH="/Users/leo/.npm-global/bin:/Users/leo/.local/bin:/opt/homebrew/bin:${PATH}"

# 从 backend/.env 取单个键：cron 下不整体 source .env，避免把生产变量带进本脚本环境
read_env() {
  [ -f "${BACKEND_DIR}/.env" ] || { echo ""; return 0; }
  grep -E "^$1=" "${BACKEND_DIR}/.env" | head -1 | cut -d= -f2- | tr -d '"'"'"'' | tr -d '\r'
}

POPO_APP_KEY="$(read_env POPO_APP_KEY)"
POPO_APP_SECRET="$(read_env POPO_APP_SECRET)"
POPO_ADMIN_RECEIVER="$(read_env POPO_ADMIN_RECEIVER)"
POPO_BASE_URL="$(read_env POPO_BASE_URL)"
POPO_BASE_URL="${POPO_BASE_URL:-https://open.popo.netease.com}"
FEISHU_WEBHOOK_URL="$(read_env FEISHU_WEBHOOK_URL)"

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

# 两条通道都试：POPO 是主通道，飞书配了就一并发（多一条路总比静默强）。
# 任一条成功即返回 0。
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
  if [ "${sent}" != "0" ]; then
    echo "[${TS}] ⚠️ 无可用外发通道(POPO/飞书均未配置或均失败)，仅记录日志"
  fi
  return "${sent}"
}

# 便携超时：本机没有 coreutils 的 timeout/gtimeout，自己实现轮询兜底。
# 杀的是包装 shell，npm 子进程可能残留——但 pm2 已 daemon 化，属可接受的 best-effort。
run_with_timeout() {
  local secs="$1"; shift
  if command -v timeout >/dev/null 2>&1; then timeout "${secs}" "$@"; return $?; fi
  if command -v gtimeout >/dev/null 2>&1; then gtimeout "${secs}" "$@"; return $?; fi
  "$@" &
  local pid=$! waited=0
  while kill -0 "${pid}" 2>/dev/null; do
    if [ "${waited}" -ge "${secs}" ]; then
      # 先收子进程再杀包装 shell：反过来的话子进程会被 reparent 到 init 后失联。
      # 超时若正好落在 start-prod.sh 的 pm2 delete 与 pm2 start 之间，服务会被删掉没人拉起，
      # 所以这里尽量把整棵进程树带走，让下一轮 cron 从干净状态重来。
      pkill -9 -P "${pid}" 2>/dev/null || true
      kill -9 "${pid}" 2>/dev/null
      wait "${pid}" 2>/dev/null
      return 124
    fi
    sleep 2
    waited=$((waited + 2))
  done
  wait "${pid}"
}

read_counter() {
  local f="$1" v=0
  [ -f "${f}" ] && v="$(cat "${f}" 2>/dev/null || echo 0)"
  case "${v}" in ''|*[!0-9]*) v=0 ;; esac
  echo "${v}"
}

# 顺带轮转 crontab 那几条只增不减的运维日志（成本是三次 stat）。
# 失败不影响健康探测本身，所以 `|| true`。
bash "${BACKEND_DIR}/scripts/rotate-ops-logs.sh" >/dev/null 2>&1 || true

# ---------------------------------------------------------------------------
# 磁盘余量哨兵（2026-09-02 第七轮审计 M-26）
#
# 全链此前没有任何磁盘监控：审计当天数据卷已用 93%（余 14Gi），而磁盘一旦写满，
# 业务写全部 500、备份脚本也会失败，探针却仍然全绿——因为 /health 只看只读位。
# 应用侧已把 SQLITE_FULL 纳入降级（backend/src/middleware/dbHealthCheck.js），
# 这里补上「写满之前就提醒」的那一半：低于阈值即告警，节流复用 THROTTLE_SEC。
# 刻意只告警不自愈：清盘要人判断删什么。
# ---------------------------------------------------------------------------
DISK_MIN_FREE_PCT="${DISK_MIN_FREE_PCT:-10}"
DISK_STATE="${STATE_DIR}/.health_disk_state"
disk_used_pct="$(df -P "${ROOT_DIR}" 2>/dev/null | awk 'NR==2 {gsub(/%/,"",$5); print $5}')"
case "${disk_used_pct}" in ''|*[!0-9]*) disk_used_pct='' ;; esac
if [ -n "${disk_used_pct}" ] && [ "$((100 - disk_used_pct))" -lt "${DISK_MIN_FREE_PCT}" ]; then
  disk_now=$(date +%s)
  disk_last=0
  [ -f "${DISK_STATE}" ] && disk_last="$(cat "${DISK_STATE}" 2>/dev/null || echo 0)"
  case "${disk_last}" in ''|*[!0-9]*) disk_last=0 ;; esac
  if [ $((disk_now - disk_last)) -ge "${THROTTLE_SEC}" ]; then
    disk_free="$(df -h "${ROOT_DIR}" 2>/dev/null | awk 'NR==2 {print $4}')"
    if notify "【增长系统告警】磁盘余量不足
挂载点已用 ${disk_used_pct}%，剩余 ${disk_free}（告警阈值：剩余 < ${DISK_MIN_FREE_PCT}%）。
写满后业务写入会全部失败、备份也会失败。
常见大头：backend/backups/、~/.pm2/logs/、~/.cloudflared/*.log。
时间：${TS}"; then
      echo "${disk_now}" > "${DISK_STATE}"
    fi
  fi
  echo "[${TS}] ⚠️ 磁盘已用 ${disk_used_pct}%"
elif [ -n "${disk_used_pct}" ]; then
  rm -f "${DISK_STATE}" 2>/dev/null || true
fi

# 探测：连续 3 次(间隔 5s)都失败才判定为宕机，避免瞬时抖动误报
ok=0
for i in 1 2 3; do
  if curl -sf --noproxy '*' --max-time 8 "${HEALTH_URL}" >/dev/null 2>&1; then ok=1; break; fi
  sleep 5
done

if [ "${ok}" = "1" ]; then
  # 恢复：清掉告警/计数状态，便于下次宕机能立即再报
  rm -f "${STATE_FILE}" "${FAIL_FILE}" 2>/dev/null
  echo "[${TS}] OK"
  exit 0
fi

fails=$(( $(read_counter "${FAIL_FILE}") + 1 ))
echo "${fails}" > "${FAIL_FILE}"
echo "[${TS}] ❌ 健康检查失败(连续第 ${fails} 轮): ${HEALTH_URL}"

now=$(date +%s)

# 告警节流：距上次告警不足 THROTTLE_SEC 则不重复发（宕机期间避免刷屏）
last="$(read_counter "${STATE_FILE}")"
if [ $((now - last)) -ge "${THROTTLE_SEC}" ]; then
  if notify "【增长系统告警】后端健康检查失败
接口 ${HEALTH_URL} 连续无响应，服务可能已宕机。
已连续失败 ${fails} 轮(每轮 5 分钟)，达到 ${HEAL_AFTER_FAILS} 轮将自动执行 ./start-prod.sh 自愈。
时间：${TS}"; then
    echo "${now}" > "${STATE_FILE}"
  else
    # 全通道外发失败时只退避一轮，不占满 30 分钟。
    # 服务已经挂了、这条告警又没发出去，还要静默半小时的话，
    # 被牺牲掉的恰好是唯一一次通知机会——代价与「防刷屏」的收益不对等。
    echo "$((now - THROTTLE_SEC + 300))" > "${STATE_FILE}"
    echo "[${TS}] (告警外发失败，5 分钟后重试)"
  fi
else
  echo "[${TS}] (告警节流中，跳过发送)"
fi

# ---------------------------------------------------------------------------
# 自愈：连续 HEAL_AFTER_FAILS 轮失败后拉起 start-prod.sh
# ---------------------------------------------------------------------------
if [ "${fails}" -lt "${HEAL_AFTER_FAILS}" ]; then
  exit 1
fi

heal_last="$(read_counter "${HEAL_STATE}")"
if [ $((now - heal_last)) -lt "${HEAL_THROTTLE_SEC}" ]; then
  echo "[${TS}] (自愈节流中，${HEAL_THROTTLE_SEC}s 内已尝试过，跳过)"
  exit 1
fi

# 与部署互斥：部署 job 本身会让服务短暂不健康（reset --hard + 两次 npm install + vite build，
# 网络慢时能拖很久），此时自愈会和部署同时操作同一个 pm2 应用与同一份 node_modules。
# 有 Runner.Worker 在跑就让路，只告警不动手——部署自己有回滚与健康检查兜底。
if pgrep -f "Runner.Worker" >/dev/null 2>&1; then
  echo "[${TS}] (检测到 GitHub Actions job 正在运行，本轮不自愈，交给部署流程的回滚护栏)"
  exit 1
fi

# 先落节流戳再动手：即使自愈过程卡死或本进程被杀，下一轮 cron 也不会重复拉起
echo "${now}" > "${HEAL_STATE}"

if ! command -v pm2 >/dev/null 2>&1; then
  echo "[${TS}] ⚠️ 未找到 pm2，跳过自愈(避免 start-prod.sh 退化为前台 node 启动)"
  notify "【增长系统告警】自愈未执行：cron 环境找不到 pm2
服务已连续 ${fails} 轮健康检查失败，但自动拉起被跳过（避免以前台 node 方式误启）。
请人工登录执行：${ROOT_DIR}/start-prod.sh
时间：${TS}"
  exit 1
fi

echo "[${TS}] 🚑 连续 ${fails} 轮失败，执行自愈：${ROOT_DIR}/start-prod.sh"
run_with_timeout "${HEAL_TIMEOUT_SEC}" bash "${ROOT_DIR}/start-prod.sh"
heal_rc=$?
if [ "${heal_rc}" = "124" ]; then
  echo "[${TS}] ⚠️ 自愈脚本超时(${HEAL_TIMEOUT_SEC}s)被终止"
  # 超时可能正好卡在 pm2 delete 之后、pm2 start 之前——服务被删掉且无人拉起。
  # 这种自伤状态不能再等 30 分钟，清掉节流戳让下一轮 cron（5 分钟后）立刻重试。
  rm -f "${HEAL_STATE}" 2>/dev/null || true
fi

sleep 5
if curl -sf --noproxy '*' --max-time 8 "${HEALTH_URL}" >/dev/null 2>&1; then
  rm -f "${FAIL_FILE}" "${STATE_FILE}" 2>/dev/null
  echo "[${TS}] ✅ 自愈成功，服务已恢复"
  notify "【增长系统自愈】服务已自动拉起并恢复
连续 ${fails} 轮健康检查失败后执行 start-prod.sh，当前 ${HEALTH_URL} 已正常响应。
请复查宕机根因(pm2 logs growth-system)。
时间：${TS}"
  exit 0
fi

echo "[${TS}] 🚨 自愈已执行但服务仍未恢复(start-prod.sh 退出码 ${heal_rc})"
notify "【增长系统告警】自愈失败，需要人工介入
已执行 ${ROOT_DIR}/start-prod.sh（退出码 ${heal_rc}），${HEALTH_URL} 仍无响应。
排查：pm2 list / pm2 logs growth-system / 迁移是否失败。
时间：${TS}"
exit 1
