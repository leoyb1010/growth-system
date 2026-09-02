#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 运维日志轮转（2026-09-02 第七轮审计）
#
# pm2 的日志有 pm2-logrotate 管着（10M / 14 份 / 压缩），但 crontab 那几条
# `>> xxx.log 2>&1` 的日志从来没人轮转：审计时 runner-watchdog.log 已 3.4MB
# （每 5 分钟 4 行、永久追加）、cloudflared-error.log 17MB。磁盘余量本就吃紧，
# 这类只增不减的文件是最没必要的占用。
#
# 由 health-check.sh 每 5 分钟顺带调用一次（三次 stat 的成本），不另加 cron 条目，
# 也不碰 /etc/newsyslog.d（那需要 sudo，本脚本要能在无人值守下自己跑）。
#
# 两种轮转方式的取舍：
#   · 自家脚本的日志用 mv（写入方是每次新起的 cron 进程，下一轮会重新创建文件）
#   · 常驻进程持有的日志（cloudflared）用「拷贝后原地清空」——mv 之后它的 fd
#     还指向被改名的文件，会一直写进去，等于没轮转。
# ---------------------------------------------------------------------------
set -uo pipefail

MAX_BYTES="${OPS_LOG_MAX_BYTES:-2097152}"   # 2MB
KEEP=1                                       # 只留一份历史，够查最近一次问题

file_size() {
  [ -f "$1" ] || { echo 0; return 0; }
  # macOS 与 GNU 的 stat 参数不同，两种都试
  stat -f %z "$1" 2>/dev/null || stat -c %s "$1" 2>/dev/null || echo 0
}

rotate_move() {
  local f="$1"
  [ "$(file_size "$f")" -gt "$MAX_BYTES" ] || return 0
  rm -f "${f}.${KEEP}" 2>/dev/null || true
  mv "$f" "${f}.1" 2>/dev/null || return 0
  echo "已轮转 ${f}（超过 ${MAX_BYTES} 字节）"
}

rotate_truncate() {
  local f="$1"
  [ "$(file_size "$f")" -gt "$MAX_BYTES" ] || return 0
  cp "$f" "${f}.1" 2>/dev/null || return 0
  : > "$f" 2>/dev/null || return 0
  echo "已轮转（拷贝后原地清空）${f}"
}

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BACKEND_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

rotate_move "${BACKEND_DIR}/backups/runner-watchdog.log"
rotate_move "${BACKEND_DIR}/backups/health.log"
rotate_move "${BACKEND_DIR}/backups/backup.log"
rotate_truncate "${HOME}/.cloudflared/cloudflared-error.log"
rotate_truncate "${HOME}/.cloudflared/cloudflared.log"

exit 0
