#!/bin/bash
# Growth System SQLite 自动备份脚本
# 用法: ./backup.sh [daily|weekly|manual]
# crontab 示例:
#   每日凌晨2点: 0 2 * * * /path/to/backup.sh daily
#   每周日凌晨3点: 0 3 * * 0 /path/to/backup.sh weekly

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DB_FILE="${SCRIPT_DIR}/growth_system.sqlite"
BACKUP_DIR="${SCRIPT_DIR}/backups"
MODE="${1:-manual}"
DATE=$(date +%Y%m%d_%H%M)
TIMESTAMP=$(date +%Y%m%d_%H%M%S)

# ---------------------------------------------------------------------------
# 备份失败必须外发告警（2026-08-29 审计 OPS-N2）：此前失败只写日志，
# 次日 iCloud 同步取「最新一份」会拿到昨天的文件且报 already_synced——连败多日无人知，
# 直到需要恢复那天。POPO 契约同 scripts/health-check.sh；告警自身失败不改变退出码。
# ---------------------------------------------------------------------------
notify_backup_failure() {
  local exit_code=$?
  [ "${exit_code}" -eq 0 ] && return 0
  local env_file="${SCRIPT_DIR}/.env" key secret receiver base tok payload
  # ⚠️ `|| true` 不能省（2026-09-02 第七轮审计 S-4）：本脚本开头是 `set -euo pipefail`，
  # 而 grep 找不到键时退出码为 1 —— pipefail 会把整条管道判失败，命令替换随之失败，
  # errexit 当场终止这个 trap 函数。生产 .env 里恰好没有 POPO_BASE_URL，
  # 于是「备份失败要外发告警」这段从上线起就一次都没执行到（读到 key 那行就断了）。
  # 已用最小脚本复现：无该键时 trap 停在取值处，走不到 curl。
  _rd() { [ -f "${env_file}" ] || { echo ""; return 0; }; grep -E "^$1=" "${env_file}" | head -1 | cut -d= -f2- | tr -d '"' | tr -d "'" | tr -d '\r' || true; }
  key="$(_rd POPO_APP_KEY)"; secret="$(_rd POPO_APP_SECRET)"; receiver="$(_rd POPO_ADMIN_RECEIVER)"
  base="$(_rd POPO_BASE_URL)"; base="${base:-https://open.popo.netease.com}"
  { [ -z "${key}" ] || [ -z "${secret}" ] || [ -z "${receiver}" ]; } && return 0
  payload="$(P_K="${key}" P_S="${secret}" python3 -c 'import json,os;print(json.dumps({"appKey":os.environ["P_K"],"appSecret":os.environ["P_S"]}))' 2>/dev/null)" || return 0
  tok="$(curl -s --noproxy '*' --max-time 10 -H 'Content-Type: application/json' -d "${payload}" "${base}/open-apis/robots/v1/token" 2>/dev/null \
        | python3 -c 'import json,sys
try:
    d=json.load(sys.stdin); print(d["data"]["accessToken"] if d.get("errcode")==0 else "")
except Exception:
    print("")' 2>/dev/null)"
  [ -z "${tok}" ] && return 0
  payload="$(P_TO="${receiver}" P_TEXT="【增长系统备份】${MODE} 备份失败（退出码 ${exit_code}，$(date '+%F %T')），请查看 backend/backup.log。异地副本今晚不会更新。" \
    python3 -c 'import json,os;print(json.dumps({"receiver":os.environ["P_TO"],"msgType":"text","message":{"content":os.environ["P_TEXT"][:3000]}}))' 2>/dev/null)" || return 0
  curl -s --noproxy '*' --max-time 10 -H 'Content-Type: application/json' -H "Open-Access-Token: ${tok}" \
    -d "${payload}" "${base}/open-apis/robots/v1/im/send-msg" >/dev/null 2>&1 || true
}
trap notify_backup_failure EXIT

# 创建备份目录
mkdir -p "${BACKUP_DIR}"

# 检查数据库文件存在
if [ ! -f "${DB_FILE}" ]; then
  echo "[${TIMESTAMP}] ERROR: 数据库文件不存在: ${DB_FILE}" >&2
  exit 1
fi

# 检查数据库完整性
INTEGRITY=$(sqlite3 "${DB_FILE}" "PRAGMA integrity_check;" 2>&1)
if [[ "${INTEGRITY}" != *"ok"* ]]; then
  echo "[${TIMESTAMP}] ERROR: 数据库完整性检查失败: ${INTEGRITY}" >&2
  exit 1
fi

# 使用 SQLite 内置备份（安全热备，不锁表）
BACKUP_FILE="${BACKUP_DIR}/growth_system_${MODE}_${DATE}.sqlite"
sqlite3 "${DB_FILE}" ".backup '${BACKUP_FILE}'"

# 验证备份文件
if [ ! -f "${BACKUP_FILE}" ]; then
  echo "[${TIMESTAMP}] ERROR: 备份文件未生成: ${BACKUP_FILE}" >&2
  exit 1
fi

BACKUP_SIZE=$(stat -f%z "${BACKUP_FILE}" 2>/dev/null || stat -c%s "${BACKUP_FILE}" 2>/dev/null)
DB_SIZE=$(stat -f%z "${DB_FILE}" 2>/dev/null || stat -c%s "${DB_FILE}" 2>/dev/null)

# ====== 备份恢复验证 ======
TEMP_RESTORE="${BACKUP_DIR}/_verify_restore.sqlite"
cp "${BACKUP_FILE}" "${TEMP_RESTORE}"
VERIFY_INTEGRITY=$(sqlite3 "${TEMP_RESTORE}" "PRAGMA integrity_check;" 2>&1)

if [[ "${VERIFY_INTEGRITY}" != *"ok"* ]]; then
  echo "[${TIMESTAMP}] FATAL: 备份验证失败(integrity_check): ${VERIFY_INTEGRITY}" >&2
  rm -f "${TEMP_RESTORE}" "${TEMP_RESTORE}-shm" "${TEMP_RESTORE}-wal"
  exit 1
fi

# 验证备份中的表数量与原库一致
BACKUP_TABLE_COUNT=$(sqlite3 "${TEMP_RESTORE}" "SELECT COUNT(*) FROM sqlite_master WHERE type='table';" 2>&1)
DB_TABLE_COUNT=$(sqlite3 "${DB_FILE}" "SELECT COUNT(*) FROM sqlite_master WHERE type='table';" 2>&1)

if [ "${BACKUP_TABLE_COUNT}" != "${DB_TABLE_COUNT}" ]; then
  echo "[${TIMESTAMP}] FATAL: 备份表数量(${BACKUP_TABLE_COUNT})与原库(${DB_TABLE_COUNT})不一致" >&2
  rm -f "${TEMP_RESTORE}" "${TEMP_RESTORE}-shm" "${TEMP_RESTORE}-wal"
  exit 1
fi

# 校验期间 sqlite3 会在临时库旁产生 -shm/-wal（WAL 模式），只删主文件会留下孤儿文件
rm -f "${TEMP_RESTORE}" "${TEMP_RESTORE}-shm" "${TEMP_RESTORE}-wal"
echo "[${TIMESTAMP}] ✅ 备份验证通过 (${BACKUP_TABLE_COUNT} 张表, 完整性ok)"
# ====== 验证完成 ======

echo "[${TIMESTAMP}] ✅ 备份成功: ${BACKUP_FILE} (${BACKUP_SIZE} bytes, 源DB: ${DB_SIZE} bytes)"

# 清理旧备份
# daily: 保留7天
# weekly: 保留4周
# manual: 保留30天
case "${MODE}" in
  daily)
    # 用 .sqlite* 通配：一并清理可能遗留的 -shm/-wal 孤儿文件
    find "${BACKUP_DIR}" -name "growth_system_daily_*.sqlite*" -mtime +7 -delete 2>/dev/null
    echo "[${TIMESTAMP}] 已清理7天前的daily备份"
    ;;
  weekly)
    find "${BACKUP_DIR}" -name "growth_system_weekly_*.sqlite*" -mtime +28 -delete 2>/dev/null
    echo "[${TIMESTAMP}] 已清理4周前的weekly备份"
    ;;
  manual)
    find "${BACKUP_DIR}" -name "growth_system_manual_*.sqlite*" -mtime +30 -delete 2>/dev/null
    echo "[${TIMESTAMP}] 已清理30天前的manual备份"
    ;;
  predeploy)
    # 部署前快照：按「份数」保留最近 N 份（默认 20），保证连续部署也有回滚点，
    # 不按天数清理，避免高频部署当天把回滚点删光。
    KEEP="${PREDEPLOY_KEEP:-20}"
    ls -1t "${BACKUP_DIR}"/growth_system_predeploy_*.sqlite 2>/dev/null \
      | tail -n +$((KEEP + 1)) \
      | while IFS= read -r old; do rm -f "${old}" "${old}-shm" "${old}-wal"; done
    echo "[${TIMESTAMP}] 已保留最近 ${KEEP} 份 predeploy 备份"
    ;;
  *)
    echo "[${TIMESTAMP}] 未知模式 '${MODE}'，跳过清理（仅生成备份）" >&2
    ;;
esac

# ====== 异地/异盘副本（opt-in，最重要的抗风险手段）======
# 所有备份默认都在生产同一块磁盘上，磁盘损坏会连备份一起丢。配置以下任一环境变量即可自动外发本次备份：
#   BACKUP_RSYNC_DEST   —— rsync 目标(如 user@host:/path 或 /Volumes/外置盘/growth-backups 或 ~/Library/Mobile Documents/... 的 iCloud 目录)
#   BACKUP_RCLONE_REMOTE—— rclone 远端(如 mydrive:growth-backups)，需已 rclone config 好
# best-effort：外发失败只告警，不影响本地备份成功。
if [ -n "${BACKUP_RSYNC_DEST:-}" ]; then
  if command -v rsync >/dev/null 2>&1; then
    # 不吞 stderr：cron 下写 iCloud 目录会被 macOS TCC 拦(Operation not permitted)，
    # 之前 2>/dev/null 把根因吞掉导致连败多日无人知。真实报错进日志。
    RSYNC_ERR=$(rsync -a "${BACKUP_FILE}" "${BACKUP_RSYNC_DEST}/" 2>&1) && RSYNC_OK=1 || RSYNC_OK=0
    if [ "${RSYNC_OK}" = "1" ]; then
      echo "[${TIMESTAMP}] ✅ 已 rsync 异地副本 -> ${BACKUP_RSYNC_DEST}"
    else
      echo "[${TIMESTAMP}] ⚠️  rsync 异地副本失败(已忽略) -> ${BACKUP_RSYNC_DEST} | ${RSYNC_ERR}" >&2
    fi
  else
    echo "[${TIMESTAMP}] ⚠️  未安装 rsync，跳过异地副本" >&2
  fi
fi
if [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
  if command -v rclone >/dev/null 2>&1; then
    if rclone copy "${BACKUP_FILE}" "${BACKUP_RCLONE_REMOTE}" 2>/dev/null; then
      echo "[${TIMESTAMP}] ✅ 已 rclone 异地副本 -> ${BACKUP_RCLONE_REMOTE}"
    else
      echo "[${TIMESTAMP}] ⚠️  rclone 异地副本失败(已忽略) -> ${BACKUP_RCLONE_REMOTE}" >&2
    fi
  else
    echo "[${TIMESTAMP}] ⚠️  未安装 rclone，跳过异地副本" >&2
  fi
fi
if [ -z "${BACKUP_RSYNC_DEST:-}" ] && [ -z "${BACKUP_RCLONE_REMOTE:-}" ]; then
  echo "[${TIMESTAMP}] 提示：未配置异地副本(BACKUP_RSYNC_DEST / BACKUP_RCLONE_REMOTE)，备份仅存本机磁盘。"
fi

# 输出本次备份文件路径到 stdout 末行，便于部署脚本捕获用于回滚
echo "BACKUP_PATH=${BACKUP_FILE}"
