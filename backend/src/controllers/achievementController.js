const { markScoped } = require('../utils/scopeWhere');
const { Achievement, Department, sequelize } = require('../models');
const { success, error } = require('../utils/response');
const { Op } = require('sequelize');
const { logAudit } = require('../services/auditLogService');
const { checkArchived } = require('../services/archiveCheckService');
const { reportingYear } = require('../utils/reportingPeriod');

function byDept(req, id) {
  return markScoped(req.deptFilter ? { id, dept_id: req.deptFilter } : { id });
}

function getOperator(req) {
  return { id: req.user.id, name: req.user.name || req.user.username };
}

/**
 * 成果所属年份的唯一口径（2026-09-02 审计，低危）。
 * 模型早已有持久化 year 列（models/index.js:190，历史行由迁移回填、新行由 beforeValidate 从
 * completed_at 派生），而归档判定这里却每次从 completed_at 现推 ——
 * 两者一旦不一致（completed_at 被改过、或迁移回填时用的是 created_at），
 * 就会出现「列表按 year 查得到、归档锁按推算年份查不到」的错位：封了账的季度还能改。
 * 一律以持久化的 year 为准，只有它缺失时才退回 completed_at / 当前年（与模型 hook 同序）。
 */
function achievementYear(row) {
  const persisted = Number(row?.year);
  if (Number.isInteger(persisted) && persisted >= 2000 && persisted <= 2199) return persisted;
  const src = row?.completed_at ? new Date(row.completed_at) : null;
  if (src && !Number.isNaN(src.getTime())) return src.getFullYear();
  return new Date().getFullYear();
}

/**
 * 获取季度成果列表
 * GET /api/achievements?quarter=Q1&priority=高&owner_name=张三
 */
async function getAchievements(req, res) {
  try {
    const { quarter, year, priority, owner_name, dept_id, include_next_quarter } = req.query;
    const where = {};
    if (year !== undefined) where.year = reportingYear(year);

    if (quarter) {
      where.quarter = quarter;
      // achievements 无 month 列，按 quarter 过滤必须带 year，否则 2027 起同季度跨年数据混入。
      where.year = reportingYear(year);
    }
    if (priority) where.priority = priority;
    if (owner_name) {
      // SQLite 默认 LIKE 无 ESCAPE 子句，`\%` 转义会变字面反斜杠导致含 % / _ 的关键词搜不到；
      // 直接用通配语义，关键词仍参数化传入无注入风险。
      where.owner_name = { [Op.like]: `%${String(owner_name)}%` };
    }
    if (dept_id && req.deptFilter && parseInt(dept_id) !== req.deptFilter) {
      return error(res, '无权查看其他部门数据', 403, 403);
    }
    if (include_next_quarter !== undefined) where.include_next_quarter = include_next_quarter === 'true';
    if (req.deptFilter) where.dept_id = req.deptFilter;
    else if (dept_id) where.dept_id = parseInt(dept_id);

    // self 范围：department_member 只能看自己负责或创建的
    if (req.dataScope && req.dataScope.type === 'self') {
      const userId = req.dataScope.userId;
      const userName = req.user?.name || req.user?.username;
      where[Op.or] = [
        { creator_id: userId },
        { owner_name: userName }
      ];
    }

    const achievements = await Achievement.findAll({
      where: markScoped(where),
      include: [{ model: Department, attributes: ['id', 'name'] }],
      order: [
        ['quarter', 'DESC'],
        [sequelize.literal("CASE priority WHEN '高' THEN 1 WHEN '中' THEN 2 ELSE 3 END"), 'ASC'],
        ['updated_at', 'DESC']
      ]
    });

    success(res, achievements);
  } catch (err) {
    console.error('获取成果列表失败:', err);
    error(res, err.status === 400 ? err.message : '获取成果列表失败', 1, err.status || 500);
  }
}

/**
 * 创建季度成果
 * POST /api/achievements
 */
async function createAchievement(req, res) {
  try {
    const data = req.body;

    if (!data.dept_id || !data.quarter || !data.project_name) {
      return error(res, '部门、季度和项目名称不能为空');
    }

    if (req.deptFilter && req.deptFilter !== parseInt(data.dept_id)) {
      return error(res, '无权为其他部门创建数据', 403, 403);
    }

    // 归档锁（2026-09-02 审计 M-8）：此前只有 update/delete 查归档，create 不查，
    // 于是「已封账的季度」还能继续新增成果，季度复盘的条目数和内容都会在归档后继续变。
    // 年份口径与 update/delete 一致：走 achievementYear（模型 hook 也是这个顺序）。
    const createBlocked = await checkArchived(
      'achievements', data.quarter, achievementYear(data), error, res,
    );
    if (createBlocked) return;

    // 字段白名单
    const allowedFields = ['dept_id', 'project_id', 'quarter', 'owner_name', 'achievement_type', 'project_name', 'description', 'quantified_result', 'business_value', 'reusable_content', 'include_next_quarter', 'archive_owner', 'completed_at', 'priority', 'achievement_status'];
    const payload = {};
    allowedFields.forEach(f => { if (data[f] !== undefined) payload[f] = data[f]; });
    payload.creator_id = req.user?.id || null;
    payload.updater_id = req.user?.id || null;

    const achievement = await Achievement.create(payload);
    await logAudit('achievements', achievement.id, 'create', getOperator(req), null, achievement.toJSON());
    success(res, achievement, '成果创建成功');
  } catch (err) {
    console.error('创建成果失败:', err);
    error(res, '创建成果失败', 1, 500);
  }
}

/**
 * 更新季度成果
 * PUT /api/achievements/:id
 */
async function updateAchievement(req, res) {
  try {
    const { id } = req.params;
    let achievement = await Achievement.findOne({ where: byDept(req, id) });

    if (!achievement) {
      return error(res, '成果不存在');
    }

    if (req.deptFilter && req.deptFilter !== achievement.dept_id) {
      return error(res, '无权修改其他部门数据', 403, 403);
    }

    // self 范围：只能修改自己创建的。creator_id 为空失败关闭、仅回退 owner_name 匹配
    // （此前空值整段跳过收窄，Excel 导入行读窄写宽，AC-N3）
    if (req.dataScope && req.dataScope.type === 'self') {
      const isMine = achievement.creator_id
        ? achievement.creator_id === req.user.id
        : (achievement.owner_name && achievement.owner_name === req.user.name);
      if (!isMine) {
        return error(res, '只能修改自己创建的成果', 403, 403);
      }
    }

    // 年份以持久化的 year 列为准（见 achievementYear 注释，审计低危项）
    const recordYear = achievementYear(achievement);
    const isBlocked = await checkArchived('achievements', achievement.quarter, recordYear, error, res);
    if (isBlocked) return;

    // 字段白名单
    const allowedFields = ['dept_id', 'project_id', 'quarter', 'owner_name', 'achievement_type', 'project_name', 'description', 'quantified_result', 'business_value', 'reusable_content', 'include_next_quarter', 'archive_owner', 'completed_at', 'priority', 'achievement_status'];
    const updateData = {};
    allowedFields.forEach(f => { if (req.body[f] !== undefined) updateData[f] = req.body[f]; });
    updateData.updater_id = req.user?.id || null;

    // 校验新 dept_id 是否在权限范围内（防止跨部门转移）
    if (updateData.dept_id !== undefined && req.deptFilter && parseInt(updateData.dept_id) !== req.deptFilter) {
      return error(res, '无权将数据转移到其他部门', 403, 403);
    }

    const oldValues = achievement.toJSON();
    // 乐观锁：口径与 kpiController/monthlyTaskController 一致（缺 updated_at 拒绝，版本不符 409）
    const providedUpdatedAt = req.body.updated_at;
    if (!providedUpdatedAt) {
      return error(res, '缺少 updated_at 参数，无法验证数据版本', 400, 400);
    }
    const [affectedRows] = await Achievement.update(updateData, {
      where: { id: achievement.id, updated_at: providedUpdatedAt },
      individualHooks: false,
    });
    if (affectedRows === 0) {
      return error(res, '这条成果已被他人修改，请刷新页面后重试', 409, 409);
    }
    achievement = await Achievement.findOne({ where: byDept(req, id) });
    await logAudit('achievements', achievement.id, 'update', getOperator(req), oldValues, achievement.toJSON());
    success(res, achievement, '成果更新成功');
  } catch (err) {
    console.error('更新成果失败:', err);
    error(res, '更新成果失败', 1, 500);
  }
}

/**
 * 删除季度成果
 * DELETE /api/achievements/:id
 */
async function deleteAchievement(req, res) {
  try {
    const { id } = req.params;
    const achievement = await Achievement.findOne({ where: byDept(req, id) });

    if (!achievement) {
      return error(res, '成果不存在');
    }

    if (req.deptFilter && req.deptFilter !== achievement.dept_id) {
      return error(res, '无权删除其他部门数据', 403, 403);
    }

    // self 范围：只能删除自己创建的（creator_id 为空失败关闭，同 update，AC-N3）
    if (req.dataScope && req.dataScope.type === 'self') {
      const isMine = achievement.creator_id
        ? achievement.creator_id === req.user.id
        : (achievement.owner_name && achievement.owner_name === req.user.name);
      if (!isMine) {
        return error(res, '只能删除自己创建的成果', 403, 403);
      }
    }

    // 年份以持久化的 year 列为准（见 achievementYear 注释，审计低危项）
    const recordYear = achievementYear(achievement);
    const isBlocked = await checkArchived('achievements', achievement.quarter, recordYear, error, res);
    if (isBlocked) return;

    const oldValues = achievement.toJSON();
    await achievement.destroy();
    await logAudit('achievements', id, 'delete', getOperator(req), oldValues, null);
    success(res, null, '成果删除成功');
  } catch (err) {
    console.error('删除成果失败:', err);
    error(res, '删除成果失败', 1, 500);
  }
}

module.exports = { getAchievements, createAchievement, updateAchievement, deleteAchievement };
