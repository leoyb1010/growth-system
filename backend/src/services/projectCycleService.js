const { Op } = require('sequelize');
const { ProjectCycleGoal } = require('../models');
const { isArchived } = require('./archiveCheckService');
const { logAudit } = require('./auditLogService');
const { isContinuous, managementPeriod, projectManagement } = require('../utils/projectManagement');

const invalid = message => Object.assign(new Error(message), { status: 400 });
function validatePeriod(value = {}) {
  const year = Number(value.year), quarter = value.quarter;
  if (!Number.isInteger(year) || year < 2000 || year > 2199 || !/^Q[1-4]$/.test(quarter || '')) throw invalid('周期目标的年份或季度无效');
  return { year, quarter };
}
function writePeriod(body = {}, project) {
  const supplied = body.cycle_goal || body.goal_period;
  return supplied ? validatePeriod(supplied) : isContinuous(project) ? managementPeriod() : validatePeriod(project);
}
async function assertCycleWritable(period, transaction) {
  if (await isArchived('projects', period.quarter, period.year, { transaction })) throw invalid('该目标周期已归档，不可修改');
}
async function assertProjectWritable(project, body = {}, transaction) {
  const mode = body.management_mode ?? project.management_mode;
  if (mode !== undefined && !['continuous', 'delivery'].includes(mode)) throw invalid('项目管理模式无效');
  // An operating project keeps its original identity. Archiving its starting
  // quarter does not stop next-quarter operations, but the edited cycle is locked.
  if (isContinuous(project) && ((body.year != null && Number(body.year) !== Number(project.year)) || (body.quarter && body.quarter !== project.quarter))) throw invalid('长期项目保留建立季度，请为新季度设置周期目标，不要修改项目归属季度');
  if (isContinuous(project)) await assertCycleWritable(writePeriod(body, project), transaction);
  else await assertCycleWritable(validatePeriod(project), transaction);
}
function finiteValue(value, label, nullable = false) {
  if (nullable && (value === null || value === '')) return null;
  if (typeof value === 'boolean' || value == null || String(value).trim() === '' || !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 1e12) throw invalid(`${label}必须是 0 到 1 万亿之间的有效数值`);
  return Number(value);
}
function normalizeGoal(input, existing, project) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('周期目标格式无效');
  const period = validatePeriod(input);
  if (period.year * 4 + Number(period.quarter[1]) < Number(project.year) * 4 + Number(project.quarter[1])) throw invalid('目标周期不能早于项目建立季度');
  const value = { ...(existing?.toJSON ? existing.toJSON() : existing || {}), ...Object.fromEntries(Object.entries(input).filter(([key]) => ['metric_name', 'target_value', 'actual_value', 'unit', 'checkpoint_value', 'checkpoint_date'].includes(key))), ...period };
  value.metric_name = String(value.metric_name || '').trim();
  if (!value.metric_name || value.metric_name.length > 200) throw invalid('请填写 200 字以内的目标指标名称');
  value.target_value = finiteValue(value.target_value, '目标值');
  if (value.target_value <= 0) throw invalid('目标值必须大于 0');
  value.actual_value = finiteValue(value.actual_value ?? 0, '实际值');
  value.unit = String(value.unit || '').trim();
  if (value.unit.length > 20) throw invalid('目标单位不能超过 20 字');
  value.checkpoint_value = value.checkpoint_value === undefined ? null : finiteValue(value.checkpoint_value, '检查点计划值', true);
  value.checkpoint_date = value.checkpoint_date || null;
  if (value.checkpoint_date) {
    const d = new Date(value.checkpoint_date + 'T12:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value.checkpoint_date) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value.checkpoint_date || Number(value.checkpoint_date.slice(0, 4)) !== period.year || Math.ceil(Number(value.checkpoint_date.slice(5, 7)) / 3) !== Number(period.quarter[1])) throw invalid('检查点日期必须是目标季度内的有效日期');
  }
  if ((value.checkpoint_value == null) !== (value.checkpoint_date == null)) throw invalid('检查点计划值和日期需要一起填写');
  return Object.fromEntries(['year', 'quarter', 'metric_name', 'target_value', 'actual_value', 'unit', 'checkpoint_value', 'checkpoint_date'].map(k => [k, value[k]]));
}
async function saveCycleGoal(project, input, { transaction, operator } = {}) {
  if (input == null) return null;
  if (!isContinuous(project)) throw invalid('一次性交付项目不使用运营周期目标');
  if (!transaction) throw new Error('周期目标必须和项目更新在同一事务中保存');
  const period = validatePeriod(input);
  await assertCycleWritable(period, transaction);
  const previous = await ProjectCycleGoal.findOne({ where: { project_id: project.id, ...period }, transaction });
  const value = normalizeGoal(input, previous, project), before = previous?.toJSON() || null;
  const goal = previous ? await previous.update(value, { transaction }) : await ProjectCycleGoal.create({ ...value, project_id: project.id }, { transaction });
  await logAudit('project_cycle_goals', goal.id, previous ? 'update' : 'create', operator || { id: null, name: '' }, before, goal.toJSON(), { transaction });
  return goal;
}
async function withProjectCycles(projects, options = {}) {
  const list = projects.map(p => p?.toJSON ? p.toJSON() : { ...p });
  const period = managementPeriod(options), ids = list.filter(isContinuous).map(p => p.id).filter(Boolean);
  const goals = ids.length ? await ProjectCycleGoal.findAll({ where: { project_id: { [Op.in]: ids }, ...period }, transaction: options.transaction, raw: true }) : [];
  const byId = new Map(goals.map(g => [Number(g.project_id), g]));
  return list.map(p => projectManagement(p, byId.get(Number(p.id)) || null, { ...options, ...period }));
}
async function cycleSnapshot(project, period, transaction) {
  if (!isContinuous(project)) return null;
  const goal = await ProjectCycleGoal.findOne({ where: { project_id: project.id, ...period }, transaction, raw: true });
  return JSON.stringify({ ...period, goal: goal || null });
}
module.exports = { withProjectCycles, saveCycleGoal, cycleSnapshot, writePeriod, assertCycleWritable, assertProjectWritable, validatePeriod, normalizeGoal };
