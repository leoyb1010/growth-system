const {
  Project,
  Kpi,
  MonthlyTask,
  Achievement,
  Department,
  WeeklyReport,
  CpsChannel,
  CpsProduct,
  sequelize,
} = require('../models');
const { success, error } = require('../utils/response');
const { Op, fn, col, where: sqWhere } = require('sequelize');
const { withProjectCycles } = require('../services/projectCycleService');
const { markScoped } = require('../utils/scopeWhere');

/**
 * 字面量大小写不敏感子串匹配（100% 参数化）：
 * 用 SQLite INSTR / Postgres STRPOS 替代 LIKE，避免 % / _ 成为通配符且兼容双库无注入风险。
 */
function substringMatch(columnName, keyword) {
  const fnName = sequelize.getDialect() === 'postgres' ? 'STRPOS' : 'INSTR';
  return sqWhere(fn(fnName, fn('LOWER', col(columnName)), String(keyword).toLowerCase()), { [Op.gt]: 0 });
}

/**
 * 构建搜索条件下的数据范围过滤
 * - all: 不加过滤
 * - department: dept_id = user.dept_id
 * - self: dept_id = user.dept_id AND (owner_user_id/creator_id = user.id OR owner_name = user.name)
 */
function buildScopeWhere(access, resourceType) {
  // 失败关闭：没有访问上下文就查不到任何行，绝不退化成"不过滤"
  if (!access) return markScoped({ id: -1 });

  const { dataScopeType, dataScopeValue, deptId } = access;
  const where = {};

  switch (dataScopeType) {
    case 'all':
      break;
    case 'department':
      where.dept_id = deptId;
      break;
    case 'self': {
      where.dept_id = deptId;
      const userId = dataScopeValue;
      const userName = access.username;

      if (resourceType === 'project') {
        where[Op.or] = [
          { owner_user_id: userId },
          { creator_id: userId },
          ...(userName ? [{ owner_name: userName }] : []),
          ...require('../utils/projectMembers').memberLikeClauses(userId),
        ];
      } else if (resourceType === 'monthly_task') {
        where[Op.or] = [
          { creator_id: userId },
          ...(userName ? [{ owner_name: userName }] : []),
        ];
      } else if (resourceType === 'achievement') {
        where[Op.or] = [
          { creator_id: userId },
          ...(userName ? [{ owner_name: userName }] : []),
        ];
      }
      break;
    }
    default:
      return markScoped({ id: -1 });
  }

  return markScoped(where);
}

/**
 * 把数据范围与关键词 OR 条件安全合并：用 Op.and 并列，绝不覆盖 scope 的 Op.or，并保留 SCOPE_MARK。
 */
function withKeyword(scope, keywordConditions) {
  const { [Op.or]: scopeOr, ...rest } = scope || {};
  const and = [{ [Op.or]: keywordConditions }];
  if (scopeOr) and.push({ [Op.or]: scopeOr });
  return markScoped({ ...rest, [Op.and]: and });
}

function projectFocusUrl(p) {
  const q = new URLSearchParams({ focus: String(p.id) });
  // 始终用项目自身归属年份/季度（持续运营优先当期目标期），不盲填当前季度
  const src = p.management_mode === 'continuous' ? (p.goal_period || p.cycle_goal || p) : p;
  const y = Number(src.year || p.year);
  const qtr = src.quarter || p.quarter;
  if (Number.isInteger(y) && y >= 2000 && y <= 2199 && /^Q[1-4]$/.test(String(qtr || ''))) {
    q.set('year', String(y));
    q.set('quarter', String(qtr));
  }
  return `/projects?${q.toString()}`;
}

/**
 * 全局搜索
 * GET /api/search?q=keyword
 * 跨项目、指标、月度工作、季度成果、周报（按可见范围）、CPS 渠道/产品（按 cps.read 与渠道范围）检索
 */
async function globalSearch(req, res) {
  try {
    const { q } = req.query || {};
    if (!q || String(q).trim().length === 0) {
      return success(res, []);
    }
    const keyword = String(q).trim().slice(0, 80);
    const kwLower = keyword.toLowerCase();
    const perms = Array.isArray(req.access?.permissions) ? req.access.permissions : [];
    const hasPerm = (p) => perms.includes(p);
    const isAllScope = req.access?.dataScopeType === 'all';

    const projectScope = buildScopeWhere(req.access, 'project');
    const kpiScope = buildScopeWhere(req.access, 'kpi');
    const monthlyTaskScope = buildScopeWhere(req.access, 'monthly_task');
    const achievementScope = buildScopeWhere(req.access, 'achievement');

    const searchWeekly = async () => {
      // 5. 历史周报（上限 5；全范围可按日期/结论检索，非全范围仅按日期检索，避免泄露他部门摘要）
      const weeklyHits = [];
      if (hasPerm('weekly_report.read') || hasPerm('dashboard.read')) {
        const recentReports = await WeeklyReport.findAll({
          attributes: ['id', 'week_start', 'week_end', 'generated_at', ...(isAllScope ? ['content_json'] : [])],
          order: [['week_end', 'DESC']],
          limit: 40,
        });
        for (const r of recentReports) {
          const rangeLabel = `${r.week_start} ~ ${r.week_end}`;
          const conclusion = isAllScope ? String(r.content_json?.management_conclusion || r.content_json?.summary || '') : '';
          const matched = rangeLabel.toLowerCase().includes(kwLower) || (isAllScope && conclusion.toLowerCase().includes(kwLower));
          if (!matched) continue;
          weeklyHits.push({
            type: 'weekly_report',
            typeLabel: '周报复盘',
            id: r.id,
            title: `周报 ${rangeLabel}`,
            subtitle: '周度复盘',
            meta: isAllScope && conclusion ? conclusion.slice(0, 60) : '点击查看该期周报',
            url: `/weekly-reports?reportId=${encodeURIComponent(r.id)}`,
            updated_at: r.generated_at,
          });
          if (weeklyHits.length >= 5) break;
        }
      }
      return weeklyHits;
    };

    const searchCps = async () => {
      // 6. CPS 渠道与产品（仅对拥有 cps.read 的账号检索，渠道账号严格限定绑定渠道与产品白名单）
      const cpsHits = [];
      if (hasPerm('cps.read') && !req.access?.cpsProductScopeInvalid) {
        const isChannelScope = req.access?.dataScopeType === 'cps_channel' || req.access?.cpsDataScopeType === 'cps_channel';
        const boundChannelId = req.access?.cpsDataScopeType === 'cps_channel'
          ? req.access.cpsDataScopeValue
          : (req.access?.dataScopeType === 'cps_channel' ? req.access.dataScopeValue : null);
        const allowedProducts = Array.isArray(req.access?.cpsProductIds) && req.access.cpsProductIds.length
          ? req.access.cpsProductIds
          : null;

        const chWhere = {
          [Op.and]: [
            ...(isChannelScope && boundChannelId ? [{ id: boundChannelId }] : []),
            { [Op.or]: [substringMatch('CpsChannel.name', keyword), substringMatch('CpsChannel.code', keyword)] },
          ],
        };
        const prWhere = {
          [Op.and]: [
            ...(allowedProducts ? [{ id: { [Op.in]: allowedProducts } }] : []),
            { [Op.or]: [substringMatch('CpsProduct.name', keyword), substringMatch('CpsProduct.code', keyword)] },
          ],
        };
        const [channels, products] = await Promise.all([
          (isChannelScope && !boundChannelId)
            ? Promise.resolve([])
            : CpsChannel.findAll({ where: chWhere, limit: 5, order: [['id', 'ASC']] }),
          CpsProduct.findAll({ where: prWhere, limit: 5, order: [['id', 'ASC']] }),
        ]);
        for (const ch of channels) {
          cpsHits.push({
            type: 'cps_channel',
            typeLabel: 'CPS 渠道',
            id: ch.id,
            title: ch.name,
            subtitle: ch.code || 'CPS',
            meta: `状态：${ch.status || 'active'}`,
            url: `/cps?tab=dashboard&channel_ids=${ch.id}`,
            updated_at: ch.updated_at,
          });
        }
        for (const pr of products) {
          cpsHits.push({
            type: 'cps_product',
            typeLabel: 'CPS 产品',
            id: pr.id,
            title: pr.name,
            subtitle: pr.code || 'CPS',
            meta: `类型：${pr.product_type || '会员'}`,
            url: `/cps?tab=dashboard&product_ids=${pr.id}`,
            updated_at: pr.updated_at,
          });
        }
      }
      return cpsHits;
    };

    // 每类最多一组查询，周报与 CPS 在权限检查通过后才发起。
    const [projects, kpis, monthlyTasks, achievements, weeklyHits, cpsHits] = await Promise.all([
      // 1. 重点工作（上限 8）
      Project.findAll({
        where: withKeyword(projectScope, [
          substringMatch('Project.name', keyword),
          substringMatch('Project.owner_name', keyword),
          substringMatch('Project.weekly_progress', keyword),
          substringMatch('Project.risk_desc', keyword),
        ]),
        include: [{ model: Department, attributes: ['name'] }],
        limit: 8,
        order: [['updated_at', 'DESC']],
      }).then((rows) => withProjectCycles(rows)),

      // 2. 核心指标（上限 6）
      Kpi.findAll({
        where: withKeyword(kpiScope, [
          substringMatch('Kpi.indicator_name', keyword),
          substringMatch('Kpi.unit', keyword),
        ]),
        include: [{ model: Department, attributes: ['name'] }],
        limit: 6,
        order: [['updated_at', 'DESC']],
      }),

      // 3. 月度工作（上限 6）
      MonthlyTask.findAll({
        where: withKeyword(monthlyTaskScope, [
          substringMatch('MonthlyTask.task', keyword),
          substringMatch('MonthlyTask.owner_name', keyword),
          substringMatch('MonthlyTask.actual_result', keyword),
          substringMatch('MonthlyTask.next_month_plan', keyword),
        ]),
        include: [{ model: Department, attributes: ['name'] }],
        limit: 6,
        order: [['updated_at', 'DESC']],
      }),

      // 4. 季度成果（上限 6）
      Achievement.findAll({
        where: withKeyword(achievementScope, [
          substringMatch('Achievement.project_name', keyword),
          substringMatch('Achievement.owner_name', keyword),
          substringMatch('Achievement.achievement_type', keyword),
          substringMatch('Achievement.quantified_result', keyword),
          substringMatch('Achievement.business_value', keyword),
        ]),
        include: [{ model: Department, attributes: ['name'] }],
        limit: 6,
        order: [['updated_at', 'DESC']],
      }),

      searchWeekly(),
      searchCps(),
    ]);

    const results = [
      ...projects.map((p) => ({
        type: 'project',
        typeLabel: '重点工作',
        id: p.id,
        title: p.name,
        subtitle: p.Department?.name || '',
        meta: `${p.owner_name} · ${p.operating_status} · ${p.project_progress_text}`,
        url: projectFocusUrl(p),
        updated_at: p.updated_at,
      })),
      ...kpis.map((k) => ({
        type: 'kpi',
        typeLabel: '核心指标',
        id: k.id,
        title: k.indicator_name,
        subtitle: k.Department?.name || '',
        meta: `目标 ${k.target} · 实际 ${k.actual} · ${k.unit}`,
        url: `/kpis`,
        updated_at: k.updated_at,
      })),
      ...monthlyTasks.map((t) => ({
        type: 'monthly_task',
        typeLabel: '月度工作',
        id: t.id,
        title: t.task,
        subtitle: t.Department?.name || '',
        meta: `${t.owner_name} · ${t.status || '进行中'}`,
        url: `/monthly-tasks`,
        updated_at: t.updated_at,
      })),
      ...achievements.map((a) => ({
        type: 'achievement',
        typeLabel: '季度成果',
        id: a.id,
        title: a.project_name,
        subtitle: a.Department?.name || '',
        meta: `${a.owner_name} · ${a.achievement_type}`,
        url: `/achievements`,
        updated_at: a.updated_at,
      })),
      ...weeklyHits,
      ...cpsHits,
    ];

    results.sort((a, b) => new Date(b.updated_at || 0) - new Date(a.updated_at || 0));

    return success(res, results.slice(0, 20));
  } catch (err) {
    console.error('全局搜索失败:', err);
    return error(res, '搜索失败', 1, 500);
  }
}

module.exports = { globalSearch, _internal: { projectFocusUrl, substringMatch } };
