const { Project, Kpi, MonthlyTask, Achievement, Department } = require('../models');
const { success, error } = require('../utils/response');
const { Op } = require('sequelize');
const { withProjectCycles } = require('../services/projectCycleService');

/**
 * 构建搜索条件下的数据范围过滤
 * - all: 不加过滤
 * - department: dept_id = user.dept_id
 * - self: dept_id = user.dept_id AND (owner_user_id/creator_id = user.id OR owner_name = user.name)
 */
function buildScopeWhere(access, resourceType) {
  // 失败关闭：没有访问上下文就查不到任何行，绝不退化成"不过滤"
  if (!access) return { id: -1 };

  const { dataScopeType, dataScopeValue, deptId } = access;
  const where = {};

  switch (dataScopeType) {
    case 'all':
      // 不加任何过滤
      break;
    case 'department':
      where.dept_id = deptId;
      break;
    case 'self': {
      where.dept_id = deptId;
      const userId = dataScopeValue;
      const userName = access.username;

      if (resourceType === 'project') {
        // 项目有 owner_user_id 和 creator_id
        where[Op.or] = [
          { owner_user_id: userId },
          { creator_id: userId },
          { owner_name: userName },
          ...require('../utils/projectMembers').memberLikeClauses(userId),
        ];
      } else if (resourceType === 'monthly_task') {
        where[Op.or] = [
          { creator_id: userId },
          { owner_name: userName }
        ];
      } else if (resourceType === 'achievement') {
        where[Op.or] = [
          { creator_id: userId },
          { owner_name: userName }
        ];
      }
      // kpi 没有 owner 字段，self 只看本部门
      break;
    }
    default:
      where.dept_id = deptId;
  }

  return where;
}

/**
 * 把「数据范围条件」与「关键词条件」安全合并。
 *
 * 不能写成 `{ ...scope, [Op.or]: 关键词 }`：对象展开会把 scope 里的 Op.or（Symbol 键）
 * 一起复制过来，紧接着同一字面量里的计算键 [Op.or] 又把它覆盖掉 ——
 * self 范围的归属收窄就这样变成死码，只剩 dept_id 生效。
 * 用 Op.and 把两组条件并列，谁也不吃掉谁。
 */
function withKeyword(scope, keywordConditions) {
  const { [Op.or]: scopeOr, ...rest } = scope || {};
  const and = [{ [Op.or]: keywordConditions }];
  if (scopeOr) and.push({ [Op.or]: scopeOr });
  return { ...rest, [Op.and]: and };
}

/**
 * 全局搜索
 * GET /api/search?q=keyword
 * 跨项目、指标、月度工作、季度成果搜索
 */
async function globalSearch(req, res) {
  try {
    const { q } = req.query;
    if (!q || q.trim().length === 0) {
      return success(res, []);
    }
    const keyword = q.trim();
    // 注意：SQLite 默认 LIKE 不带 ESCAPE 子句，之前的 `\%` 转义会变成字面反斜杠，
    // 反而导致「含 % 或 _ 的关键词搜不到」。这里直接用通配语义(% / _ 视为通配符)；
    // 关键词仍作为参数传入 Op.like，无 SQL 注入风险。
    // SQLite 不支持 ILIKE，使用 LIKE（对 ASCII 默认大小写不敏感）
    const likeQuery = { [Op.like]: `%${keyword}%` };

    // 使用 access 权限上下文构建数据范围
    const projectScope = buildScopeWhere(req.access, 'project');
    const kpiScope = buildScopeWhere(req.access, 'kpi');
    const monthlyTaskScope = buildScopeWhere(req.access, 'monthly_task');
    const achievementScope = buildScopeWhere(req.access, 'achievement');

    // 1. 搜索重点工作
    const projects = await Project.findAll({
      where: withKeyword(projectScope, [
          { name: likeQuery },
          { owner_name: likeQuery },
          { weekly_progress: likeQuery },
          { risk_desc: likeQuery }
        ]),
      include: [{ model: Department, attributes: ['name'] }],
      limit: 10,
      order: [['updated_at', 'DESC']]
    });

    // 2. 搜索核心指标
    const kpis = await Kpi.findAll({
      where: withKeyword(kpiScope, [
          { indicator_name: likeQuery },
          { unit: likeQuery }
        ]),
      include: [{ model: Department, attributes: ['name'] }],
      limit: 10,
      order: [['updated_at', 'DESC']]
    });

    // 3. 搜索月度工作
    const monthlyTasks = await MonthlyTask.findAll({
      where: withKeyword(monthlyTaskScope, [
          { task: likeQuery },
          { owner_name: likeQuery },
          { actual_result: likeQuery },
          { next_month_plan: likeQuery }
        ]),
      include: [{ model: Department, attributes: ['name'] }],
      limit: 10,
      order: [['updated_at', 'DESC']]
    });

    // 4. 搜索季度成果
    const achievements = await Achievement.findAll({
      where: withKeyword(achievementScope, [
          { project_name: likeQuery },
          { owner_name: likeQuery },
          { achievement_type: likeQuery },
          { quantified_result: likeQuery },
          { business_value: likeQuery }
        ]),
      include: [{ model: Department, attributes: ['name'] }],
      limit: 10,
      order: [['updated_at', 'DESC']]
    });

    const results = [
      ...(await withProjectCycles(projects)).map(p => ({
        type: 'project',
        typeLabel: '重点工作',
        id: p.id,
        title: p.name,
        subtitle: p.Department?.name || '',
        meta: `${p.owner_name} · ${p.operating_status} · ${p.project_progress_text}`,
        url: `/projects`,
        updated_at: p.updated_at
      })),
      ...kpis.map(k => ({
        type: 'kpi',
        typeLabel: '核心指标',
        id: k.id,
        title: k.indicator_name,
        subtitle: k.Department?.name || '',
        meta: `目标 ${k.target} · 实际 ${k.actual} · ${k.unit}`,
        url: `/kpis`,
        updated_at: k.updated_at
      })),
      ...monthlyTasks.map(t => ({
        type: 'monthly_task',
        typeLabel: '月度工作',
        id: t.id,
        title: t.task,
        subtitle: t.Department?.name || '',
        meta: `${t.owner_name} · ${t.status || '进行中'}`,
        url: `/monthly-tasks`,
        updated_at: t.updated_at
      })),
      ...achievements.map(a => ({
        type: 'achievement',
        typeLabel: '季度成果',
        id: a.id,
        title: a.project_name,
        subtitle: a.Department?.name || '',
        meta: `${a.owner_name} · ${a.achievement_type}`,
        url: `/achievements`,
        updated_at: a.updated_at
      }))
    ];

    // 按更新时间降序排列
    results.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));

    success(res, results.slice(0, 20));
  } catch (err) {
    console.error('全局搜索失败:', err);
    error(res, '搜索失败', 1, 500);
  }
}

module.exports = { globalSearch };
