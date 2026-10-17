#!/bin/bash
# 一次性 cron 验证。传入专用状态目录；原子锁保证重复触发不会重复备份。
# 不轮转历史恢复点，不发送测试告警。完成后由调用方移除临时 crontab 条目。
set -euo pipefail
BACKEND_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
RUN_DIR="${1:?需要验证状态目录}"
case "${RUN_DIR}" in "${BACKEND_DIR}"/backups/cron-verify-*) ;; *) exit 2 ;; esac
mkdir -p "${RUN_DIR}"
mkdir "${RUN_DIR}/running" 2>/dev/null || exit 0
exec >> "${RUN_DIR}/result.log" 2>&1
export BACKUP_NOTIFY=0 BACKUP_SKIP_PRUNE=1
result=0
for mode in daily weekly; do
  /bin/bash "${BACKEND_DIR}/backup.sh" "${mode}" || result=1
done
echo "CRON_VERIFY_EXIT=${result}"
echo "${result}" > "${RUN_DIR}/exit-code"
exit "${result}"
