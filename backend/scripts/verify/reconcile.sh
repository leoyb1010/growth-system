#!/bin/bash
# 发布前后只读对账（2026-10-17 R1b）。
#   reconcile.sh baseline <out.json>      [--db <库路径>]   发布前取基线
#   reconcile.sh compare  <baseline.json> [--db <库路径>] [--out <current.json>]
#                                         发布后比对，Markdown 报告写到 stdout（可直接追加进 job summary）
# 内容：integrity_check、外键违规数、表数（与 backup.sh 同一份 lib/sqlite-checks.sh）、每张表行数、
#       KPI 按年季汇总（在用行的条数 / target / actual）、CPS 按月金额（cps_daily_metrics 在用行）、
#       schema 摘要（sqlite_master 的 sha256）、已应用迁移列表。
# 只读：一律 sqlite3 -readonly + file:…?mode=ro 打开，不建表、不写库、不 checkpoint；绝不 cp 库文件。
# 退出码：baseline 成功 0；compare 恒为 0（对账只告警不拦部署），只有参数错 / 读不了库才非 0。
# 库路径：--db > RECONCILE_DB > backend/.env 的 DB_STORAGE（相对路径按 backend/ 解析）> backend/growth_system.sqlite。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BACKEND="$(cd "${SCRIPT_DIR}/../.." && pwd)"
. "${BACKEND}/scripts/lib/sqlite-checks.sh"

usage() { echo "用法：$0 baseline <out.json> [--db <path>] | compare <baseline.json> [--db <path>] [--out <current.json>]" >&2; exit 2; }
MODE="${1:-}"; FILE="${2:-}"
[ -n "${MODE}" ] && [ -n "${FILE}" ] || usage
shift 2
DB="${RECONCILE_DB:-}"; OUT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --db) DB="${2:-}"; shift 2 ;;
    --out) OUT="${2:-}"; shift 2 ;;
    *) usage ;;
  esac
done
case "${MODE}" in baseline|compare) ;; *) usage ;; esac

if [ -z "${DB}" ]; then
  DB_REL="$(grep -E '^DB_STORAGE=' "${BACKEND}/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '"'"'" || true)"
  DB_REL="${DB_REL:-./growth_system.sqlite}"
  case "${DB_REL}" in /*) DB="${DB_REL}" ;; *) DB="${BACKEND}/${DB_REL#./}" ;; esac
fi
[ -f "${DB}" ] || { echo "❌ 找不到库 ${DB}" >&2; exit 1; }
TARGET="$(sqlite_ro_uri "${DB}")"
q() { sqlite3 -readonly -bail "$@"; }
# 在线库（服务在跑）旁总有 -shm，mode=ro 直接可读；停机后的 WAL 库没有 -shm 时只读连接打不开，
# 且确认没有非空 -wal（无未合并数据）才退到 immutable，否则宁可报错也不给出漏读的数字。
if ! q "${TARGET}" "SELECT 1;" >/dev/null 2>&1; then
  if [ ! -s "${DB}-wal" ]; then
    TARGET="$(sqlite_ro_uri "${DB}" immutable)"
  fi
  q "${TARGET}" "SELECT 1;" >/dev/null || { echo "❌ 只读打开失败：${DB}" >&2; exit 1; }
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/gs-reconcile.XXXXXX")"
trap 'rm -rf "${WORK}"' EXIT

has_table() { [ "$(q "${TARGET}" "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='$1';")" = "1" ]; }
has_column() { [ "$(q "${TARGET}" "SELECT COUNT(*) FROM pragma_table_info('$1') WHERE name='$2';")" = "1" ]; }

collect() {
  sqlite_integrity "${TARGET}" -readonly > "${WORK}/integrity.txt" || true
  sqlite_table_count "${TARGET}" -readonly > "${WORK}/table_count.txt"
  q "${TARGET}" "PRAGMA foreign_key_check;" | wc -l | tr -d ' ' > "${WORK}/fk.txt" || echo "-1" > "${WORK}/fk.txt"
  # 每张表行数：表名来自 sqlite_master（内部常量），加双引号拼成一条 UNION ALL
  local sql
  sql="$(q "${TARGET}" "SELECT group_concat('SELECT ' || quote(name) || ' AS t, COUNT(*) AS n FROM \"' || replace(name, '\"', '\"\"') || '\"', ' UNION ALL ') FROM (SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name);")"
  if [ -n "${sql}" ]; then q -json "${TARGET}" "${sql};" > "${WORK}/rows.json"; else echo '[]' > "${WORK}/rows.json"; fi
  if has_table kpis; then
    local kw=""; has_column kpis deleted_at && kw="WHERE deleted_at IS NULL"
    q -json "${TARGET}" "SELECT year, quarter, COUNT(*) AS n, ROUND(SUM(target), 2) AS target, ROUND(SUM(actual), 2) AS actual FROM kpis ${kw} GROUP BY year, quarter ORDER BY year, quarter;" > "${WORK}/kpi.json"
  fi
  if has_table cps_daily_metrics; then
    local cw=""; has_column cps_daily_metrics deleted_at && cw="WHERE deleted_at IS NULL"
    q -json "${TARGET}" "SELECT substr(stat_date, 1, 7) AS month, COUNT(*) AS n, ROUND(SUM(actual_amount), 2) AS actual_amount FROM cps_daily_metrics ${cw} GROUP BY 1 ORDER BY 1;" > "${WORK}/cps.json"
  fi
  q "${TARGET}" "SELECT type || '|' || name || '|' || tbl_name || '|' || COALESCE(sql, '') FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name;" \
    | shasum -a 256 | cut -d' ' -f1 > "${WORK}/schema_sha.txt"
  if has_table schema_migrations; then q -json "${TARGET}" "SELECT id FROM schema_migrations ORDER BY id;" > "${WORK}/migrations.json"; fi
  for f in kpi cps migrations; do
    if [ ! -s "${WORK}/${f}.json" ]; then echo '[]' > "${WORK}/${f}.json"; fi
  done
}

assemble() {
  RC_DB="${DB}" /usr/bin/python3 - "${WORK}" "$1" <<'PY'
import json, os, sys, datetime
work, out = sys.argv[1], sys.argv[2]
def text(name):
    with open(os.path.join(work, name), encoding="utf-8") as f: return f.read().strip()
def js(name):
    raw = text(name)
    return json.loads(raw) if raw else []
data = {
    "version": 1,
    "generated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
    "db": os.environ["RC_DB"],
    "integrity": text("integrity.txt"),
    "foreign_key_violations": int(text("fk.txt") or -1),
    "table_count": int(text("table_count.txt")),
    "rows": {r["t"]: r["n"] for r in js("rows.json")},
    "kpi_by_quarter": {f'{r["year"]}{r["quarter"]}': {"n": r["n"], "target": r["target"], "actual": r["actual"]} for r in js("kpi.json")},
    "cps_by_month": {str(r["month"]): {"n": r["n"], "actual_amount": r["actual_amount"]} for r in js("cps.json")},
    "schema_sha256": text("schema_sha.txt"),
    "migrations": [r["id"] for r in js("migrations.json")],
}
with open(out, "w", encoding="utf-8") as f: json.dump(data, f, ensure_ascii=False, indent=1, sort_keys=True)
PY
}

collect
if [ "${MODE}" = "baseline" ]; then
  assemble "${FILE}"
  echo "✅ 对账基线已写入 ${FILE}（integrity=$(cat "${WORK}/integrity.txt" | head -1)，$(cat "${WORK}/table_count.txt") 张表）"
  exit 0
fi

[ -f "${FILE}" ] || { echo "❌ 找不到基线 ${FILE}" >&2; exit 1; }
CUR="${OUT:-${WORK}/current.json}"
assemble "${CUR}"
/usr/bin/python3 - "${FILE}" "${CUR}" <<'PY'
import json, sys
base = json.load(open(sys.argv[1], encoding="utf-8"))
cur = json.load(open(sys.argv[2], encoding="utf-8"))
# 运行 / 日志类表：部署窗口里由在线进程、cron、请求自然写入（或 03:30 清理删除），增减都属预期
NATURAL = {
    "audit_logs", "ai_call_logs", "ai_result_cache", "ai_user_digests", "ai_user_digest_items", "email_logs",
    "notifications", "notification_deliveries", "refresh_tokens", "scheduled_runs", "forecast_snapshots",
    "forecast_eval_runs", "agent_requests", "_db_write_probe", "schema_migrations", "aso_snapshots", "cps_snapshots",
}
out = []
add = out.append
new_migs = [m for m in cur.get("migrations", []) if m not in set(base.get("migrations", []))]
warn = 0
add("### 发布前后对账（只读）")
add("")
add(f"- 基线：{base.get('generated_at')}　当前：{cur.get('generated_at')}")
add(f"- 本次新应用迁移：{', '.join(new_migs) if new_migs else '无'}")
if cur.get("integrity") != "ok":
    warn += 1; add(f"- 🚨 integrity_check 不是 ok：`{cur.get('integrity')[:200]}`（基线：{base.get('integrity')}）")
else:
    add("- integrity_check：ok")
fk_b, fk_c = base.get("foreign_key_violations"), cur.get("foreign_key_violations")
if fk_c != fk_b:
    warn += 1; add(f"- ⚠️ 外键违规数 {fk_b} → {fk_c}")
if base.get("schema_sha256") != cur.get("schema_sha256") or base.get("table_count") != cur.get("table_count"):
    note = "预期（本次有迁移 / 新模型建表）" if new_migs or cur.get("table_count", 0) > base.get("table_count", 0) else "⚠️ 无新迁移但 schema 变了，请核对"
    if not new_migs and cur.get("table_count", 0) <= base.get("table_count", 0): warn += 1
    add(f"- schema 变化：表 {base.get('table_count')} → {cur.get('table_count')}，摘要 {str(base.get('schema_sha256'))[:12]} → {str(cur.get('schema_sha256'))[:12]}：{note}")
else:
    add(f"- schema 未变（{cur.get('table_count')} 张表）")

def diff_map(b, c):
    keys = sorted(set(b) | set(c))
    return [(k, b.get(k), c.get(k)) for k in keys if b.get(k) != c.get(k)]

biz, nat = [], []
for t, x, y in diff_map(base.get("rows", {}), cur.get("rows", {})):
    (nat if t in NATURAL else biz).append((t, x, y))
if biz:
    warn += 1
    add("")
    add("**业务表行数变化（请核对是否为部署窗口内的真实录入）**")
    add("")
    add("| 表 | 基线 | 当前 | 差 |")
    add("|---|---:|---:|---:|")
    for t, x, y in biz:
        add(f"| {t} | {x if x is not None else '—'} | {y if y is not None else '—'} | {(y or 0) - (x or 0):+d} |")
if nat:
    add("")
    add("运行/日志类表的自然增减（预期）：" + "，".join(f"{t} {(y or 0) - (x or 0):+d}" for t, x, y in nat))

for label, key, fields in (("KPI 按年季汇总", "kpi_by_quarter", ("n", "target", "actual")), ("CPS 按月金额", "cps_by_month", ("n", "actual_amount"))):
    d = diff_map(base.get(key, {}), cur.get(key, {}))
    if not d:
        add(f"- {label}：一致")
        continue
    warn += 1
    add("")
    add(f"**{label}有变化**")
    add("")
    add("| 期间 | " + " | ".join(f"基线 {f} | 当前 {f}" for f in fields) + " |")
    add("|---|" + "---:|" * (2 * len(fields)))
    for k, x, y in d:
        x = x or {}; y = y or {}
        add(f"| {k} | " + " | ".join(f"{x.get(f, '—')} | {y.get(f, '—')}" for f in fields) + " |")
add("")
add(f"> {'⚠️ 有 ' + str(warn) + ' 处需要核对' if warn else '✅ 无异常差异'}。对账只告警、不拦部署；数字对不上且 5 分钟定位不到，按安全清单直接 revert。")
print("\n".join(out))
PY
exit 0
