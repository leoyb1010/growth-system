#!/bin/bash
# SQLite 校验的唯一出处（2026-10-17）：backup.sh 的备份校验与 scripts/verify/reconcile.sh 的发布前后对账共用。
# 只定义函数，不执行任何动作；被 source 后才生效。
#
#   sqlite_integrity   <db 或 URI> [sqlite3 选项…]   → 输出 PRAGMA integrity_check 结果（正常为 ok）
#   sqlite_table_count <db 或 URI> [sqlite3 选项…]   → 输出 sqlite_master 中表的数量
#   sqlite_ro_uri      <db 路径> [immutable]         → 输出只读 URI：file:<路径>?mode=ro[&immutable=1]
# 只读打开生产库一律：sqlite_integrity "$(sqlite_ro_uri "$DB")" -readonly
# 退出码沿用 sqlite3 自身（调用方在 set -e 下的行为与直接写 sqlite3 一致）。

sqlite_integrity() {
  local db="$1"; shift
  sqlite3 "$@" "${db}" "PRAGMA integrity_check;" 2>&1
}

sqlite_table_count() {
  local db="$1"; shift
  sqlite3 "$@" "${db}" "SELECT COUNT(*) FROM sqlite_master WHERE type='table';" 2>&1
}

sqlite_ro_uri() {
  # URI 里 % ? # 空格 需要转义，否则会被当成查询串 / 片段
  # 第二个参数为 immutable 时追加 &immutable=1：只用于「WAL 库旁没有 -shm、也没有非空 -wal」（无进程打开）的情形，
  # 那时 mode=ro 打不开（只读连接不能新建 -shm），而没有 -wal 就没有未合并的数据可漏读。
  local p="$1"
  p="${p//%/%25}"; p="${p// /%20}"; p="${p//\?/%3F}"; p="${p//#/%23}"
  if [ "${2:-}" = "immutable" ]; then printf 'file:%s?mode=ro&immutable=1' "${p}"; else printf 'file:%s?mode=ro' "${p}"; fi
}
