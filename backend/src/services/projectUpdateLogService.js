/**
 * 项目更新日志（project_update_logs）的统一写入口（2026-10 主动能力 P0-3）
 * ------------------------------------------------------------------
 * 此前只有「快速更新」写日志，项目编辑弹窗（PUT /projects/:id）不写 → 9/11 之后的
 * 进展全部只躺在 audit_logs 里，体检/延展机会读不到历史。
 *
 * 规则：只有「内容字段」真的变了才记一条（改负责人/截止日不算进展）。
 * progress_content 与快速更新同口径：存当时的 weekly_progress 全文。
 */
const moment = require('moment');
const { Op } = require('sequelize');

const CONTENT_FIELDS = ['weekly_progress', 'status', 'progress_pct', 'risk_desc', 'next_action', 'next_week_focus', 'block_reason', 'management_mode'];

const norm = (v) => (v == null ? '' : String(v).trim());

/** old/new 两份项目快照之间，内容字段是否变化 */
function contentChanged(oldValues = {}, newValues = {}) {
  return CONTENT_FIELDS.some((f) => norm(oldValues[f]) !== norm(newValues[f]));
}

/** 由前后快照构造一行日志（不落库） */
function buildLogRow(oldValues = {}, newValues = {}, { userId = null, date = null, createdAt = null } = {}) {
  return {
    project_id: newValues.id || oldValues.id,
    update_date: date || moment().format('YYYY-MM-DD'),
    progress_content: newValues.weekly_progress || oldValues.weekly_progress || '',
    status: newValues.status || oldValues.status || null,
    progress_pct: newValues.progress_pct != null ? Number(newValues.progress_pct) : (oldValues.progress_pct != null ? Number(oldValues.progress_pct) : null),
    risk_desc: newValues.risk_desc || '',
    next_action: newValues.next_action || '',
    created_by: userId,
    ...(newValues.management_mode ? { management_mode: newValues.management_mode } : {}),
    ...(newValues.cycle_goal_snapshot !== undefined ? { cycle_goal_snapshot: newValues.cycle_goal_snapshot } : {}),
    ...(createdAt ? { created_at: createdAt } : {}),
  };
}

/**
 * 编辑保存后调用：内容有变化才写。
 * @returns {Promise<object|null>} 新建的日志行
 */
async function logProjectEdit(oldValues, newValues, { userId = null, transaction, cycleGoalSnapshot, force = false } = {}) {
  if (!force && !contentChanged(oldValues, newValues)) return null;
  const { ProjectUpdateLog } = require('../models');
  return ProjectUpdateLog.create(buildLogRow(oldValues, { ...newValues, ...(cycleGoalSnapshot !== undefined ? { cycle_goal_snapshot: cycleGoalSnapshot } : {}) }, { userId }), { transaction });
}

function parseJson(v) {
  if (v == null) return null;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch (e) { return null; }
}

/** 与业务时区一致的日期（audit created_at 为 UTC） */
function shanghaiDate(d) {
  return moment(new Date(new Date(d).getTime() + 8 * 3600000)).utc().format('YYYY-MM-DD');
}

/**
 * 从 audit_logs 回填缺失的项目更新日志（迁移与运维脚本共用）。
 * 幂等：同项目在审计时间 ±5 秒内已有日志 = 已记（快速更新与审计同一事务写入），跳过；
 * 回填行的 created_at 用审计时间，重跑时命中自身。只插入，不改不删。
 * @param {object} sequelize
 * @param {{since?: string}} opts
 * @returns {Promise<{scanned:number, inserted:number}>}
 */
async function backfillFromAudit(sequelize, { since = '2026-09-11' } = {}) {
  const [audits] = await sequelize.query(
    `SELECT id, record_id, operator_id, created_at, old_values, new_values
       FROM audit_logs
      WHERE table_name = 'projects' AND action = 'update' AND created_at >= :since
      ORDER BY created_at ASC, id ASC`,
    { replacements: { since } },
  );
  let inserted = 0;
  for (const a of audits) {
    const oldValues = parseJson(a.old_values) || {};
    const newValues = parseJson(a.new_values) || {};
    if (!newValues.id) newValues.id = a.record_id;
    if (!contentChanged(oldValues, newValues)) continue;
    const at = new Date(a.created_at);
    if (Number.isNaN(at.getTime())) continue;
    // eslint-disable-next-line no-await-in-loop
    const [hit] = await sequelize.query(
      'SELECT id FROM project_update_logs WHERE project_id = :pid AND created_at BETWEEN :lo AND :hi LIMIT 1',
      { replacements: { pid: Number(a.record_id), lo: new Date(at.getTime() - 5000), hi: new Date(at.getTime() + 5000) } },
    );
    if (hit.length) continue;
    const row = buildLogRow(oldValues, newValues, { userId: a.operator_id || null, date: shanghaiDate(at) });
    // eslint-disable-next-line no-await-in-loop
    await sequelize.query(
      `INSERT INTO project_update_logs (project_id, update_date, progress_content, status, progress_pct, risk_desc, next_action, created_by, created_at)
       VALUES (:project_id, :update_date, :progress_content, :status, :progress_pct, :risk_desc, :next_action, :created_by, :created_at)`,
      { replacements: { ...row, project_id: Number(a.record_id), created_at: at } },
    );
    inserted += 1;
  }
  return { scanned: audits.length, inserted };
}

module.exports = { CONTENT_FIELDS, contentChanged, buildLogRow, logProjectEdit, backfillFromAudit, _internal: { shanghaiDate, parseJson } };
