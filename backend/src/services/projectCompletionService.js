const { Achievement } = require('../models');
const { isArchived } = require('./archiveCheckService');
const { logAudit } = require('./auditLogService');
const { periodAt } = require('../utils/projectPeriod');

// New completions belong to the period in which the project actually closed.
// Existing achievements are never moved or rewritten by a quarter transition.
async function createCompletionAchievement(project, req, transaction) {
  const closed = project.closed_at ? new Date(project.closed_at) : new Date();
  const period = periodAt(closed);
  if (await isArchived('achievements', period.quarter, period.year, { transaction })) {
    throw Object.assign(new Error('完成季度的成果已归档，不可生成成果'), { status: 400 });
  }
  const existing = await Achievement.findOne({ where: { project_id: project.id, ...period }, transaction });
  if (existing) return { achievement: existing, created: false };
  const achievement = await Achievement.create({
    dept_id: project.dept_id, project_id: project.id, ...period,
    owner_name: project.owner_name || '', achievement_type: project.type || '其他',
    project_name: project.name,
    description: `项目已完成，请补充成果详情。${project.weekly_progress ? '\n最终进展：' + project.weekly_progress : ''}`,
    quantified_result: '', business_value: '', reusable_content: '', include_next_quarter: false,
    priority: project.priority || '中', achievement_status: '草稿',
    completed_at: `${period.year}-${String(closed.getMonth() + 1).padStart(2, '0')}-${String(closed.getDate()).padStart(2, '0')}`,
    creator_id: req.user?.id || null, updater_id: req.user?.id || null,
  }, { transaction });
  // Persisted defaults/nulls must be present in the audit/effect snapshot so undo
  // compares exactly the stored row, not Sequelize's partial create response.
  await achievement.reload({ transaction });
  await logAudit('achievements', achievement.id, 'create',
    { id: req.user.id, name: req.user.name || req.user.username }, null,
    { ...achievement.toJSON(), note: '项目完成时自动生成成果草稿' }, { transaction });
  return { achievement, created: true };
}

module.exports = { createCompletionAchievement };
