#!/bin/bash
# Growth System SQLite 自动备份脚本
# 用法: ./backup.sh [daily|weekly|manual]
# crontab 示例:
#   每日凌晨2点: 0 2 * * * /path/to/backup.sh daily
#   每周日凌晨3点: 0 3 * * 0 /path/to/backup.sh weekly

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# BACKUP_DB_FILE 仅用于演练；BACKUP_LOCAL_DIR 是快照主目录，生产固定外置。
DB_FILE="${BACKUP_DB_FILE:-${SCRIPT_DIR}/growth_system.sqlite}"
MODE="${1:-manual}"

# ---------------------------------------------------------------------------
# 从 backend/.env 读取备份相关配置（2026-10）：cron 调用时不带任何环境变量，此前
# BACKUP_RSYNC_DEST 等只能写进 crontab 才生效，等于没人配得上。这里只按白名单读取
# BACKUP_* / PREDEPLOY_KEEP / RELEASE_KEEP_VERSIONS 这几个键，逐行解析、不 source、不 eval；
# 进程环境里已有的值优先（测试 / 手工演练可覆盖）。BACKUP_ENV_FILE 可指定别的文件（测试用）。
# ---------------------------------------------------------------------------
BACKUP_ENV_FILE="${BACKUP_ENV_FILE:-${SCRIPT_DIR}/.env}"
load_backup_env() {
  [ -f "${BACKUP_ENV_FILE}" ] || return 0
  local key line value
  for key in BACKUP_LOCAL_DIR BACKUP_COMPAT_DIR BACKUP_EXTERNAL_DIR BACKUP_EXTERNAL_VOLUME_UUID BACKUP_EXTERNAL_KEEP_DAILY BACKUP_EXTERNAL_KEEP_WEEKLY \
             BACKUP_RSYNC_DEST BACKUP_RCLONE_REMOTE PREDEPLOY_KEEP RELEASE_KEEP_VERSIONS; do
    [ -n "${!key:-}" ] && continue
    line=$(grep -E "^[[:space:]]*${key}[[:space:]]*=" "${BACKUP_ENV_FILE}" 2>/dev/null | tail -n 1) || true
    [ -n "${line}" ] || continue
    value="${line#*=}"
    value="$(printf '%s' "${value}" | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//; s/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/')"
    [ -n "${value}" ] && export "${key}=${value}"
  done
  return 0
}
load_backup_env
BACKUP_DIR="${BACKUP_LOCAL_DIR:-${SCRIPT_DIR}/backups}"

# 运维脚本统一用 Node 22（Homebrew 的 node 可能是更高的大版本）；只用内置模块的脚本两者都能跑。
NODE_BIN="${NODE_BIN:-}"
if [ -z "${NODE_BIN}" ]; then
  for candidate in "${HOME}/.local/bin/node" /opt/homebrew/bin/node "$(command -v node 2>/dev/null || true)"; do
    if [ -n "${candidate}" ] && [ -x "${candidate}" ]; then NODE_BIN="${candidate}"; break; fi
  done
fi
DATE=$(date +%Y%m%d_%H%M)
TIMESTAMP=$(date +%Y%m%d_%H%M%S)

# ---------------------------------------------------------------------------
# 备份失败必须外发告警（2026-08-29 审计 OPS-N2）：此前失败只写日志，
# 次日 iCloud 同步取「最新一份」会拿到昨天的文件且报 already_synced——连败多日无人知，
# 直到需要恢复那天。POPO 契约同 scripts/health-check.sh；告警自身失败不改变退出码。
# ---------------------------------------------------------------------------
# BACKUP_NOTIFY=0 关闭外发（仅测试 / 演练用）
ops_alert() {
  [ "${BACKUP_NOTIFY:-1}" = "0" ] && return 0
  [ -n "${NODE_BIN}" ] || return 0
  /usr/bin/python3 "${SCRIPT_DIR}/scripts/run-with-timeout.py" 20 "${NODE_BIN}" "${SCRIPT_DIR}/scripts/notify-ops.js" "$1" || true
}
# 外部心跳（2026-10-17）：只给周期性的 daily / weekly 打（predeploy / manual 不是定时任务）。
# 打在外层监督进程上，超时被杀也能报 /fail。未配置 HEARTBEAT_BASE_URL 时 heartbeat.sh 什么都不做；
# 配置从与本脚本相同的 env 文件读（测试把 BACKUP_ENV_FILE 指向不存在的文件，就不会读到生产心跳地址）。
backup_heartbeat() {
  case "${MODE}" in daily|weekly) ;; *) return 0 ;; esac
  HEARTBEAT_ENV_FILE="${BACKUP_ENV_FILE}" /usr/bin/python3 "${SCRIPT_DIR}/scripts/run-with-timeout.py" 10 \
    /bin/bash "${SCRIPT_DIR}/scripts/heartbeat.sh" "backup-${MODE}" "$1" >/dev/null 2>&1 || true
}
# Bound the entire job, including a stuck filesystem syscall in cp/sqlite/node.
# The supervisor owns a separate process group and kills descendants on timeout.
if [ "${BACKUP_SUPERVISED:-0}" != "1" ]; then
  backup_heartbeat start
  if BACKUP_SUPERVISED=1 /usr/bin/python3 "${SCRIPT_DIR}/scripts/run-with-timeout.py" "${BACKUP_TIMEOUT_SECONDS:-180}" /bin/bash "$0" "${MODE}"; then
    backup_heartbeat ok
    exit 0
  else
    backup_rc=$?
    backup_heartbeat fail
    if [ "${backup_rc}" = "124" ]; then
      ops_alert "【增长系统备份】${MODE} 备份超时，已终止本轮；已有备份保留，请检查存储 I/O。"
    fi
    exit "${backup_rc}"
  fi
fi
# integrity_check 与表数核对的唯一出处，发布前后对账（scripts/verify/reconcile.sh）共用
. "${SCRIPT_DIR}/scripts/lib/sqlite-checks.sh"
notify_backup_failure() {
  local exit_code=$?
  if [ -n "${PENDING_FILE:-}" ]; then
    rm -f "${PENDING_FILE}" "${PENDING_FILE}-shm" "${PENDING_FILE}-wal" || true
  fi
  if [ -n "${TEMP_RESTORE:-}" ]; then
    rm -f "${TEMP_RESTORE}" "${TEMP_RESTORE}-shm" "${TEMP_RESTORE}-wal" || true
  fi
  [ "${exit_code}" -eq 0 ] && return 0
  ops_alert "【增长系统备份】${MODE} 备份失败
退出码 ${exit_code}，请查看 backend/backups/backup.log"
}
trap notify_backup_failure EXIT

# 主快照目录也必须 fail closed，不能等复制外盘副本时才发现盘不在。
case "${BACKUP_DIR}" in
  /Volumes/Leo-bubu/Mac-Offload/*)
    /Users/leo/.local/bin/leo-storage status >/dev/null || exit 1 ;;
esac

# 创建备份目录
mkdir -p "${BACKUP_DIR}"

# 检查数据库文件存在
if [ ! -f "${DB_FILE}" ]; then
  echo "[${TIMESTAMP}] ERROR: 数据库文件不存在: ${DB_FILE}" >&2
  exit 1
fi

# 检查数据库完整性
INTEGRITY=$(sqlite_integrity "${DB_FILE}")
if [[ "${INTEGRITY}" != "ok" ]]; then
  echo "[${TIMESTAMP}] ERROR: 数据库完整性检查失败: ${INTEGRITY}" >&2
  exit 1
fi

# 使用 SQLite 内置备份（安全热备，不锁表）
BACKUP_FILE="${BACKUP_DIR}/growth_system_${MODE}_${DATE}.sqlite"
PENDING_FILE="${BACKUP_FILE}.partial-$$"
sqlite3 "${DB_FILE}" ".backup '${PENDING_FILE}'"

# 验证备份文件
if [ ! -f "${PENDING_FILE}" ]; then
  echo "[${TIMESTAMP}] ERROR: 备份文件未生成: ${BACKUP_FILE}" >&2
  exit 1
fi

BACKUP_SIZE=$(stat -f%z "${PENDING_FILE}" 2>/dev/null || stat -c%s "${PENDING_FILE}" 2>/dev/null)
DB_SIZE=$(stat -f%z "${DB_FILE}" 2>/dev/null || stat -c%s "${DB_FILE}" 2>/dev/null)

# ====== 备份恢复验证 ======
TEMP_RESTORE="${BACKUP_DIR}/_verify_restore_$$.sqlite"
cp "${PENDING_FILE}" "${TEMP_RESTORE}"
VERIFY_INTEGRITY=$(sqlite_integrity "${TEMP_RESTORE}")

if [[ "${VERIFY_INTEGRITY}" != "ok" ]]; then
  echo "[${TIMESTAMP}] FATAL: 备份验证失败(integrity_check): ${VERIFY_INTEGRITY}" >&2
  rm -f "${TEMP_RESTORE}" "${TEMP_RESTORE}-shm" "${TEMP_RESTORE}-wal"
  exit 1
fi

# 验证备份中的表数量与原库一致
BACKUP_TABLE_COUNT=$(sqlite_table_count "${TEMP_RESTORE}")
DB_TABLE_COUNT=$(sqlite_table_count "${DB_FILE}")

if [ "${BACKUP_TABLE_COUNT}" != "${DB_TABLE_COUNT}" ]; then
  echo "[${TIMESTAMP}] FATAL: 备份表数量(${BACKUP_TABLE_COUNT})与原库(${DB_TABLE_COUNT})不一致" >&2
  rm -f "${TEMP_RESTORE}" "${TEMP_RESTORE}-shm" "${TEMP_RESTORE}-wal"
  exit 1
fi

# 校验期间 sqlite3 会在临时库旁产生 -shm/-wal（WAL 模式），只删主文件会留下孤儿文件
rm -f "${TEMP_RESTORE}" "${TEMP_RESTORE}-shm" "${TEMP_RESTORE}-wal"
TEMP_RESTORE=""
mv -f "${PENDING_FILE}" "${BACKUP_FILE}"
PENDING_FILE=""
echo "[${TIMESTAMP}] ✅ 备份验证通过 (${BACKUP_TABLE_COUNT} 张表, 完整性ok)"
# ====== 验证完成 ======

echo "[${TIMESTAMP}] ✅ 本地快照验证完成: ${BACKUP_FILE} (${BACKUP_SIZE} bytes, 源DB: ${DB_SIZE} bytes)"

# 只有要求的外盘副本验证成功后才能轮转旧恢复点。
prune_local_backups() {
if [ "${BACKUP_SKIP_PRUNE:-0}" = "1" ]; then
  echo "[${TIMESTAMP}] 验证模式：保留全部本地恢复点，跳过轮转"
  return 0
fi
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
    # 部署前快照：按「份数」保留（由下方 prune-backups.js 统一处理，默认 10 份），保证连续部署也有回滚点，
    # 不按天数清理，避免高频部署当天把回滚点删光。
    ;;
  release-*)
    # 发版快照（backup.sh release-v1.105.0 之类）：按版本号保留最近 10 个版本，由 prune-backups.js 处理
    ;;
  *)
    echo "[${TIMESTAMP}] 未知模式 '${MODE}'，跳过按天清理（仅生成备份）" >&2
    ;;
esac

# predeploy 份数 + 版本快照保留（每次备份都跑一次，幂等）。best-effort：清理失败只记日志并告警，
# 绝不让「清理」把「备份」判成失败 —— predeploy 备份是部署门禁，失败会中止发版。
if [ -n "${NODE_BIN}" ]; then
  if PRUNE_OUT=$(/usr/bin/python3 "${SCRIPT_DIR}/scripts/run-with-timeout.py" 15 "${NODE_BIN}" "${SCRIPT_DIR}/scripts/prune-backups.js" --dir "${BACKUP_DIR}" --apply 2>&1); then
    printf '%s\n' "${PRUNE_OUT}" | sed "s/^/[${TIMESTAMP}] /"
  else
    echo "[${TIMESTAMP}] ⚠️  备份目录清理失败(已忽略): ${PRUNE_OUT}" >&2
  fi
else
  echo "[${TIMESTAMP}] ⚠️  找不到 node，跳过备份目录清理" >&2
fi
}

# ====== 外置盘副本（BACKUP_EXTERNAL_DIR，2026-10）======
# 生产建议：BACKUP_EXTERNAL_DIR=/Volumes/Leo-bubu/Mac-Offload/Backups/growth-system（写进 backend/.env）。
#   · 只外发 daily / weekly 两种（灾备恢复点）；predeploy / 发版快照是回滚用的，留在本机即可；
#   · 目标在 /Volumes/<盘>/ 下时，必须确认该盘**确实挂载**（设备号与根分区不同）才写，
#     否则 mkdir -p 会在系统盘上凭空造出 /Volumes/<盘>/...，把备份写回同一块盘还以为异盘了；
#   · 先写 .partial 临时名 → integrity_check → 原子改名，半截文件永远不会冒充成功副本；
#   · 保留 daily 14 份 + weekly 8 份（BACKUP_EXTERNAL_KEEP_DAILY / BACKUP_EXTERNAL_KEEP_WEEKLY）；
#   · 配置了外盘即为必需：失败保留本地恢复点，但整体非零退出，不冒充完整备份成功。
external_copy() {
  local dest="${BACKUP_EXTERNAL_DIR%/}"
  local sub="${MODE}"
  case "${sub}" in
    daily|weekly) ;;
    *) echo "[${TIMESTAMP}] 外置盘副本：${MODE} 模式不外发（只外发 daily / weekly）"; return 0 ;;
  esac
  case "${dest}" in
    /*) ;;
    *) echo "外置盘路径必须是绝对路径: ${dest}"; return 1 ;;
  esac
  case "${dest}" in
    /Volumes/*)
      local vol_name vol
      vol_name="$(printf '%s' "${dest}" | cut -d/ -f3)"
      vol="/Volumes/${vol_name}"
      if [ -z "${vol_name}" ] || [ ! -d "${vol}" ]; then
        echo "外置盘未挂载: ${vol}"; return 1
      fi
      local dev_vol dev_root
      dev_vol=$(stat -f %d "${vol}" 2>/dev/null || stat -c %d "${vol}" 2>/dev/null || echo x)
      dev_root=$(stat -f %d / 2>/dev/null || stat -c %d / 2>/dev/null || echo y)
      if [ "${dev_vol}" = "${dev_root}" ]; then
        echo "外置盘未挂载（${vol} 位于系统盘上）"; return 1
      fi
      ;;
  esac
  # 本机维护策略指定盘的 UUID；同名挂载点不能替代磁盘身份验证。
  local expected_uuid="${BACKUP_EXTERNAL_VOLUME_UUID:-}" actual_uuid
  case "${dest}" in
    /Volumes/Leo-bubu/Mac-Offload/*)
      expected_uuid="${expected_uuid:-B9F254BC-E339-477A-B618-1057E85AD7F2}" ;;
  esac
  if [ -n "${expected_uuid}" ]; then
    actual_uuid=$(/usr/sbin/diskutil info -plist "${vol:-${dest}}" 2>/dev/null | /usr/bin/plutil -extract VolumeUUID raw -o - - 2>/dev/null) || {
      echo "无法验证外盘 UUID，停止写入"; return 1;
    }
    if [ "${actual_uuid}" != "${expected_uuid}" ]; then
      echo "外盘 UUID 不匹配，停止写入"; return 1
    fi
  fi
  mkdir -p "${dest}/${sub}" || { echo "无法创建目录 ${dest}/${sub}"; return 1; }
  local name tmp final check
  name="$(basename "${BACKUP_FILE}")"
  final="${dest}/${sub}/${name}"
  tmp="${dest}/${sub}/.${name}.partial"
  rm -f "${tmp}" "${tmp}-shm" "${tmp}-wal"
  # 拷贝的是刚生成且已校验的 .backup 产物（没有进程在写），不是在线库，cp 是安全的
  cp "${BACKUP_FILE}" "${tmp}" || { rm -f "${tmp}"; echo "拷贝失败"; return 1; }
  check=$(sqlite_integrity "${tmp}" || true)
  rm -f "${tmp}-shm" "${tmp}-wal"
  if [[ "${check}" != "ok" ]]; then
    rm -f "${tmp}"
    echo "外置盘副本校验失败: ${check}"; return 1
  fi
  mv -f "${tmp}" "${final}" || { rm -f "${tmp}"; echo "改名失败"; return 1; }
  echo "[${TIMESTAMP}] ✅ 已写外置盘副本 -> ${final}"
  if [ -n "${NODE_BIN}" ] && [ "${BACKUP_SKIP_PRUNE:-0}" != "1" ]; then
    /usr/bin/python3 "${SCRIPT_DIR}/scripts/run-with-timeout.py" 15 "${NODE_BIN}" "${SCRIPT_DIR}/scripts/prune-backups.js" --external "${dest}" --apply 2>&1 | sed "s/^/[${TIMESTAMP}] /" \
      || echo "[${TIMESTAMP}] ⚠️  外置盘清理失败(已忽略)" >&2
  fi
  return 0
}
if [ -n "${BACKUP_EXTERNAL_DIR:-}" ]; then
  if EXT_ERR=$(external_copy 2>&1); then
    printf '%s\n' "${EXT_ERR}"
  else
    echo "[${TIMESTAMP}] ERROR: 外置盘副本失败，整体备份未完成；保留本地恢复点，跳过轮转 -> ${BACKUP_EXTERNAL_DIR} | ${EXT_ERR}" >&2
    ops_alert "【增长系统备份】${MODE} 备份未完成：必需的外置盘副本失败（本地快照保留，未轮转旧备份）
${EXT_ERR}"
    # 已发出包含根因的告警，避免 EXIT 再发送重复告警。
    trap - EXIT
    exit 1
  fi
fi

prune_local_backups

# 旧路径仅保留符号链接，兼容仍读取 backend/backups 的 iCloud 同步和回滚工具。
# 日志/发送账本等运维状态继续留原目录，绝不随快照迁移。
if [ -n "${BACKUP_COMPAT_DIR:-}" ] && [ "${BACKUP_COMPAT_DIR}" != "${BACKUP_DIR}" ]; then
  mkdir -p "${BACKUP_COMPAT_DIR}"
  compat_file="${BACKUP_COMPAT_DIR}/$(basename "${BACKUP_FILE}")"
  if [ ! -e "${compat_file}" ] && [ ! -L "${compat_file}" ]; then
    ln -s "${BACKUP_FILE}" "${compat_file}"
  fi
  for compat_link in "${BACKUP_COMPAT_DIR}"/growth_system_*.sqlite; do
    if [ -L "${compat_link}" ] && [ ! -e "${compat_link}" ]; then
      case "$(readlink "${compat_link}")" in
        "${BACKUP_DIR}"/*) rm "${compat_link}" ;;
      esac
    fi
  done
fi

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
if [ -z "${BACKUP_RSYNC_DEST:-}" ] && [ -z "${BACKUP_RCLONE_REMOTE:-}" ] && [ -z "${BACKUP_EXTERNAL_DIR:-}" ]; then
  echo "[${TIMESTAMP}] 提示：未配置异地副本(BACKUP_EXTERNAL_DIR / BACKUP_RSYNC_DEST / BACKUP_RCLONE_REMOTE)，备份仅存本机磁盘。"
fi

# 输出本次备份文件路径到 stdout 末行，便于部署脚本捕获用于回滚
echo "[${TIMESTAMP}] ✅ 备份完成（本地及已配置的必需外盘验证通过）"
# 写入本机 SSD 状态邮戳（避免 Node proactivePulseService 探测外置 /Volumes 阻塞 libuv）
STAMP_DIR="${SCRIPT_DIR}/backups"
mkdir -p "${STAMP_DIR}" 2>/dev/null || true
if [ -f "${BACKUP_FILE}" ]; then
  /usr/bin/python3 - "${BACKUP_FILE}" "${STAMP_DIR}/.last-backup-info.json" "${MODE}" << "PYSTAMP" || true
import json, os, sys, time
src, dst, mode = sys.argv[1], sys.argv[2], sys.argv[3]
st = os.stat(src)
tmp = dst + ".tmp"
payload = {
    "file": os.path.basename(src),
    "mtime_ms": int(st.st_mtime * 1000),
    "size_bytes": int(st.st_size),
    "mode": mode,
    "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
}
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(payload, f, ensure_ascii=False)
os.replace(tmp, dst)
PYSTAMP
fi
echo "BACKUP_PATH=${BACKUP_FILE}"
