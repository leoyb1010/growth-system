#!/bin/bash
# 外部心跳（healthchecks.io 风格）的 shell 端：备份、健康探针、runner 看门狗共用。
#   用法：heartbeat.sh <slug> [start|ok|fail]
#   地址：${HEARTBEAT_BASE_URL}/${HEARTBEAT_SLUG_PREFIX}${slug}[/start|/fail]
# 配置取进程环境，缺省再从 backend/.env 逐行读（不 source，cron 下不带环境变量）。
# 未配置 HEARTBEAT_BASE_URL 时什么都不做；任何失败都吞掉、恒返回 0 —— 心跳绝不能拖垮调用方。
# 一律直连（--noproxy '*'），与 pm2 进程（不带代理变量）一致；ClashX 开增强/TUN 模式时需给心跳域名加 DIRECT 规则。
# 与 Node 端 backend/src/utils/heartbeat.js 同一套地址规则，改一边要同步另一边。

SLUG="${1:-}"
KIND="${2:-ok}"
[ -n "${SLUG}" ] || exit 0
case "${SLUG}" in *[!A-Za-z0-9_-]*) exit 0 ;; esac
[ "${AUDIT_MODE:-0}" = "1" ] && exit 0

HB_SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
HB_ENV_FILE="${HEARTBEAT_ENV_FILE:-${HB_SCRIPT_DIR}/../.env}"

hb_read_env() {
  [ -f "${HB_ENV_FILE}" ] || return 0
  grep -E "^[[:space:]]*$1[[:space:]]*=" "${HB_ENV_FILE}" 2>/dev/null | tail -n 1 | cut -d= -f2- \
    | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//; s/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/' | tr -d '\r' || true
}

BASE="${HEARTBEAT_BASE_URL:-$(hb_read_env HEARTBEAT_BASE_URL)}"
PREFIX="${HEARTBEAT_SLUG_PREFIX:-$(hb_read_env HEARTBEAT_SLUG_PREFIX)}"
[ -n "${BASE}" ] || exit 0
case "${BASE}" in http://*|https://*) ;; *) exit 0 ;; esac

URL="${BASE%/}/${PREFIX}${SLUG}"
case "${KIND}" in
  start) URL="${URL}/start" ;;
  fail) URL="${URL}/fail" ;;
  *) ;;
esac

curl -fsS --noproxy '*' --max-time 5 --retry 0 -o /dev/null "${URL}" >/dev/null 2>&1 || true
exit 0
