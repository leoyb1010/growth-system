const { AuditLog, User } = require('../models');
const { success, error } = require('../utils/response');
const { Op } = require('sequelize');
const { readableDiffs } = require('../utils/auditDiff');
const { canSeeCpsSensitive, maskMetricSensitive } = require('../utils/cpsAccess');

// 审计流水是 CPS 成本口径（留成比例 / 通道费率 / 投放消耗）的旁路出口（2026-09-11 审计 M-2）：
// 研究台与明细接口对督导等角色抹掉的字段，会原样躺在 cps_* 表的 old_values/new_values 里。
// 出口按调用方 canSeeCpsSensitive 二次抹除，复用同一张敏感字段表，别再各判各的。
function maskCpsAuditRow(row, allowed) {
  if (allowed || !row || !/^cps_/.test(String(row.table_name || ''))) return row;
  const out = { ...row };
  for (const k of ['old_values', 'new_values', 'changed_fields', 'diffs']) {
    if (out[k] !== undefined && out[k] !== null) out[k] = maskMetricSensitive(out[k], false);
  }
  return out;
}

/**
 * 获取审计日志列表（管理员）
 */
async function getAuditLogs(req, res) {
  try {
    const { table_name, action, operator_id, record_id, page = 1, pageSize = 20 } = req.query;
    const where = {};

    if (table_name) where.table_name = table_name;
    if (action) where.action = action;
    if (operator_id) where.operator_id = parseInt(operator_id);
    if (record_id) where.record_id = parseInt(record_id);

    const offset = (parseInt(page) - 1) * parseInt(pageSize);

    const { count, rows } = await AuditLog.findAndCountAll({
      where,
      order: [['created_at', 'DESC']],
      limit: parseInt(pageSize),
      offset
    });
    const allowedSensitive = canSeeCpsSensitive(req);

    success(res, {
      // diffs：白名单字段的「旧值 → 新值」，供审计页时间轴直接呈现，
      // 避免前端各自解析 changed_fields 里那堆 created_at/updated_at 噪声
      list: rows.map((r) => {
        const o = typeof r.toJSON === 'function' ? r.toJSON() : r;
        return maskCpsAuditRow({ ...o, diffs: readableDiffs(o.changed_fields) }, allowedSensitive);
      }),
      pagination: {
        total: count,
        page: parseInt(page),
        pageSize: parseInt(pageSize),
        totalPages: Math.ceil(count / parseInt(pageSize))
      }
    });
  } catch (err) {
    console.error('获取审计日志失败:', err);
    error(res, '获取审计日志失败', 1, 500);
  }
}

/**
 * 获取某条记录的变更历史（版本对比）
 */
async function getRecordHistory(req, res) {
  try {
    const { table_name, record_id } = req.params;

    const logs = await AuditLog.findAll({
      where: { table_name, record_id },
      order: [['created_at', 'DESC']]
    });
    const allowedSensitive = canSeeCpsSensitive(req);
    success(res, logs.map((r) => maskCpsAuditRow(typeof r.toJSON === 'function' ? r.toJSON() : r, allowedSensitive)));
  } catch (err) {
    console.error('获取变更历史失败:', err);
    error(res, '获取变更历史失败', 1, 500);
  }
}

module.exports = { getAuditLogs, getRecordHistory, _internal: { maskCpsAuditRow } };
