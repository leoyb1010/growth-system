const { AuditLog } = require('../models');

// 累计（不是连续）失败到这个次数就告警一次，再清零重新计。审计流水是事后追责的唯一凭据，
// 静默丢条等于没有审计（2026-08-22 一天丢了 9 条都无人知道）。不按「连续」计是因为
// 失败行往往夹在大量成功行之间，连续计数永远够不到阈值。告警本身由 adminAlertService 按 key 节流。
const FAIL_ALERT_THRESHOLD = 5;
let failCount = 0;

// 凭证类字段绝不进审计流水：users 表的增删改都以 user.toJSON() 整行入参，
// password_hash / token_version 会原样落进 old_values/new_values 并经
// /api/audit-logs 回传给持 audit.read 的角色（2026-08-29 审计 S-4，生产实证 33 行）。
// 在唯一入口统一剥除；对其他表这些键本就不存在，剥除无副作用。
const SENSITIVE_KEYS = ['password_hash', 'token_version'];
function stripSensitive(values) {
  if (!values || typeof values !== 'object') return values;
  const out = { ...values };
  for (const k of SENSITIVE_KEYS) delete out[k];
  return out;
}

/**
 * 变更字段差分（2026-09-04 L1）。
 * 旧实现用 `!==` 逐键比较：old/new 都来自 model.toJSON()，created_at/updated_at 是两个
 * 不同的 Date 对象，`!==` 恒 true → 每条 KPI update 都把时间戳记成「已变更」；
 * `Kpi.findByPk(id, { include: [Department] })` 带出来的关联对象同理，每次都被记成改了部门。
 * 现在：Date 按 valueOf 比、对象按 JSON 比、include 进来的关联对象（大写开头的键，值为对象）直接忽略。
 */
function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !(v instanceof Date);
}
function isAssociationKey(key, oldV, newV) {
  return /^[A-Z]/.test(key) && (isPlainObject(oldV) || isPlainObject(newV) || oldV === null || newV === null);
}
function toTime(v) {
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'string' || typeof v === 'number') {
    const t = new Date(v).getTime();
    return Number.isNaN(t) ? null : t;
  }
  return null;
}
function sameValue(a, b) {
  if (a === b) return true;
  if (a instanceof Date || b instanceof Date) {
    const ta = toTime(a); const tb = toTime(b);
    return ta !== null && ta === tb;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; }
  }
  return false;
}
function computeChangedFields(oldValues, newValues) {
  const changed = {};
  for (const key of Object.keys(newValues)) {
    if (oldValues[key] === undefined) continue;
    if (isAssociationKey(key, oldValues[key], newValues[key])) continue;
    if (sameValue(oldValues[key], newValues[key])) continue;
    changed[key] = { old: oldValues[key], new: newValues[key] };
  }
  return Object.keys(changed).length ? changed : null;
}

/**
 * 记录审计日志
 * @param {string} tableName - 表名
 * @param {number} recordId - 记录ID
 * @param {string} action - create/update/delete
 * @param {object} operator - 操作者 { id, name }
 * @param {object} oldValues - 变更前值（update/delete）
 * @param {object} newValues - 变更后值（create/update）
 */
async function logAudit(tableName, recordId, action, operator, oldValues = null, newValues = null, options = {}) {
  try {
    oldValues = stripSensitive(oldValues);
    newValues = stripSensitive(newValues);
    let changedFields = null;
    if (action === 'update' && oldValues && newValues) {
      changedFields = computeChangedFields(oldValues, newValues);
    }

    await AuditLog.create({
      table_name: tableName,
      record_id: recordId,
      action,
      // operator_id / operator_name 都是 NOT NULL：缺任一项，整条审计就在 catch 里静默消失，
      // 而「谁改了什么」正是事后追责唯一的凭据。宁可记成 system(0) 也不能丢行——
      // operator_id 无外键、只被审计查询当过滤条件用，0 即「系统/未知上下文」。
      operator_id: operator?.id ?? 0,
      operator_name: operator?.name || operator?.username || 'system',
      changed_fields: changedFields,
      old_values: oldValues,
      new_values: newValues,
      created_at: new Date()
    }, options);
  } catch (err) {
    if (options.transaction) throw err; // Atomic Agent writes require their audit record too.
    failCount += 1;
    console.error('审计日志记录失败:', err.message);
    if (failCount >= FAIL_ALERT_THRESHOLD && process.env.AUDIT_MODE !== '1') {
      failCount = 0;
      try {
        const { notifyAdmin } = require('./adminAlertService');
        notifyAdmin('audit_log_write_failed', '审计日志写入失败',
          `已累计 ${FAIL_ALERT_THRESHOLD} 次写入失败，这些业务操作正在无痕通过。最新原因：${err.message}`).catch(() => {});
      } catch (e) {
        console.error('审计日志告警外发失败:', e.message);
      }
    }
  }
}

module.exports = { logAudit, __private: { computeChangedFields, sameValue } };
