const { markScoped } = require('../../utils/scopeWhere');
/**
 * AI 上下文组装服务
 * 根据当前页面+用户权限，自动拉取并组装上下文数据
 * 计算衍生信号，不传原始数据给 LLM
 */

const { Project, Kpi, ProjectUpdateLog, Performance, WeeklyReport, Department, User, sequelize } = require('../../models');
const { Op } = require('sequelize');
const moment = require('moment');
const { withProjectCycles } = require('../../services/projectCycleService');
const { getQuarterTimeProgress, getProgressStatus } = require('../../utils/timeProgress');
const { detectRiskKeywords, analyzeOwnerLoad } = require('../utils/riskRules');
const { checkClosureCompleteness, comprehensiveClosureCheck } = require('../utils/closureRules');
const { inProjectPeriod } = require('../../utils/projectPeriod');

/**
 * 主入口：组装 AI 上下文
 * @param {Object} options
 * @param {string} options.currentPage - dashboard / week / kpis / projects / weekly_reports / project_detail
 * @param {Object} options.currentObject - { projectId, weekRange, ... }
 * @param {Object} options.currentUser - { id, role, deptId, dataScopeType, dataScopeValue }
 * @returns {Promise<Object>} { pageData, derivedSignals, currentPage, currentObject, currentUser }
 */
async function assembleContext(options) {
  const { currentPage, currentObject = {}, currentUser = {} } = options;

  try {
    // 根据页面拉取不同数据
    const pageData = await fetchPageData(currentPage, currentObject, currentUser);

    // 计算衍生信号
    const derivedSignals = await computeDerivedSignals(pageData, currentObject);

    return {
      pageData,
      derivedSignals,
      currentPage,
      currentObject,
      currentUser: {
        id: currentUser.id,
        role: currentUser.role,
        deptId: currentUser.deptId
      }
    };
  } catch (err) {
    console.error('[AI] assembleContext 失败，降级为空上下文:', err.message);
    // 降级：返回空上下文，让 AI 服务用 Mock 结果
    return {
      pageData: { projects: [], kpis: [], updateLogs: [] },
      derivedSignals: { projectSignals: [], kpiSignals: [], closureGaps: [], ownerLoads: {}, quarterTimeProgress: 0 },
      currentPage,
      currentObject,
      currentUser: { id: currentUser.id, role: currentUser.role, deptId: currentUser.deptId }
    };
  }
}

/**
 * 构建数据范围过滤条件（AI 上下文专用，故意 fail-closed 到部门范围）
 *
 * 注意：这与 utils/scopeWhere.js 的规范实现行为不同，是有意为之的防御性副本：
 *  - 规范版对「未知范围 / 未绑定渠道」抛错（请求级 403），适用于 API 入口鉴权；
 *  - 本版用于 AI 上下文组装，任何异常范围一律收敛为「只看本部门」并由上层 try/catch
 *    降级为空上下文，绝不放大可见范围、也绝不抛出导致 AI 接口 500。
 *  - AI 上下文只覆盖核心模块（project/kpi/performance），不涉及 cps_channel。
 * 两份实现的「all/department/self」分支语义保持一致；修改任一处需同步评估另一处。
 */
function buildScopeWhere(user, resourceType = 'project') {
  const where = {};
  if (!user) return where;

  const { dataScopeType, dataScopeValue, deptId } = user;
  switch (dataScopeType) {
    case 'all':
      break;
    case 'department':
      where.dept_id = deptId;
      break;
    case 'self':
      where.dept_id = deptId;
      if (resourceType === 'project') {
        where[Op.or] = [
          { owner_user_id: user.id },
          { creator_id: user.id }
        ];
      }
      // Kpi 和 Performance 表没有 creator_id 列，只用 dept_id 过滤
      break;
    default:
      where.dept_id = deptId;
  }
  return where;
}

/**
 * 根据页面拉取数据
 */
async function fetchPageData(page, object, user) {
  const now = new Date();
  const month = now.getMonth() + 1;
  const currentQuarter = month <= 3 ? 'Q1' : month <= 6 ? 'Q2' : month <= 9 ? 'Q3' : 'Q4';
  const currentYear = now.getFullYear();
  // 用户当前选择的年份/季度优先（仅接受合法值），否则用当前周期
  const validYear = Number.isInteger(object?.year) && object.year >= 2000 && object.year <= 2199;
  const validQuarter = typeof object?.quarter === 'string' && /^Q[1-4]$/.test(object.quarter);
  const targetYear = validYear ? object.year : currentYear;
  const targetQuarter = validQuarter ? object.quarter : currentQuarter;

  const data = {};
  const perms = Array.isArray(user?.permissions) ? new Set(user.permissions) : null;
  // 没有权限清单 = 不确定能不能读：失败关闭（此前默认全放行，会把全公司数据喂给没有权限的调用方）
  const canRead = (perm) => !!perms && (perms.has('*') || perms.has(perm));
  const projectScopeWhere = markScoped(buildScopeWhere(user, 'project'));
  const kpiScopeWhere = markScoped(buildScopeWhere(user, 'kpi'));
  const performanceScopeWhere = markScoped(buildScopeWhere(user, 'performance'));

  // 按模块读权限拉取项目数据
  if (canRead('project.read')) {
    data.projects = await Project.findAll({
      where: inProjectPeriod(projectScopeWhere, targetQuarter, targetYear),
      include: [{ model: Department, attributes: ['id', 'name'] }],
      order: [['updated_at', 'DESC']],
      raw: true,
      nest: true
    });
    data.projects = await withProjectCycles(data.projects, { quarter: targetQuarter, year: targetYear, now });
  } else {
    data.projects = [];
  }

  // 按模块读权限拉取KPI数据
  data.kpis = canRead('kpi.read') ? await Kpi.findAll({
    where: { quarter: targetQuarter, year: targetYear, ...kpiScopeWhere },
    include: [{ model: Department, attributes: ['id', 'name'] }],
    raw: true,
    nest: true
  }) : [];

  // 拉取项目的更新日志（最近7天）
  const projectIds = data.projects.map(p => p.id);
  if (projectIds.length > 0) {
    const sevenDaysAgo = moment().subtract(7, 'days').format('YYYY-MM-DD');
    data.updateLogs = await ProjectUpdateLog.findAll({
      where: {
        project_id: { [Op.in]: projectIds },
        update_date: { [Op.gte]: sevenDaysAgo }
      },
      order: [['update_date', 'DESC']],
      raw: true
    });
  } else {
    data.updateLogs = [];
  }

  // 页面特有数据
  switch (page) {
    case 'dashboard': {
      // Dashboard 需要业绩数据（按权限隔离）
      data.performances = canRead('performance.read') ? await Performance.findAll({
        where: { ...performanceScopeWhere },
        raw: true
      }) : [];
      const subPage = object?.page;
      if (subPage === 'cps' && canRead('cps.read')) {
        try {
          const cpsDashboardService = require('../../services/cpsDashboardService');
          const { resolveCpsScope, maskCpsAiResponse } = require('../controllers/cpsAiController').__private;
          const cpsType = user.cpsDataScopeType || user.dataScopeType;
          const cpsValue = user.cpsDataScopeType ? user.cpsDataScopeValue : user.dataScopeValue;
          // 只允许全公司或已绑定渠道的账号；产品白名单由 resolveCpsScope 强制收窄，出口再脱敏
          // 渠道账号缺渠道 id 一律不取（不回退到部门 / 用户 id）；非全范围也取不了渠道数据
          if (!user.cpsProductScopeInvalid && (cpsType === 'all' || (cpsType === 'cps_channel' && cpsValue))) {
            const fakeReq = {
              body: {},
              access: user,
              dataScope: { type: cpsType, value: cpsValue, productIds: user.cpsProductIds, countOnly: user.cpsCountOnly },
            };
            const { filters } = resolveCpsScope(fakeReq);
            const raw = await cpsDashboardService.getDashboard({ ...filters, __scoped: true });
            const cpsDash = maskCpsAiResponse(fakeReq, raw);
            data.cpsSummary = {
              period: cpsDash?.period || {},
              day_over_day: cpsDash?.day_over_day || null,
              alert_count: cpsDash?.alert_count ?? null,
              top_channels: (cpsDash?.top_channels || []).slice(0, 8).map(c => ({
                name: c.channel_name || c.name, amount: c.amount, count: c.count, refund_rate: c.refund_rate
              })),
            };
          }
        } catch (_) { /* best-effort：范围异常时不注入 CPS 数据 */ }
      } else if (subPage === 'aso' && canRead('aso.read')) {
        try {
          const asoDashboardService = require('../../services/asoDashboardService');
          const asoDash = await asoDashboardService.getDashboard({});
          data.asoSummary = {
            summary: asoDash?.summary || null,
            monthly: asoDash?.monthly_summary || null,
          };
        } catch (_) { /* best-effort */ }
      } else if (subPage === 'forecast' && (canRead('dashboard.read') || canRead('kpi.read'))) {
        try {
          // 部门/本人范围必须显式收窄；缺 deptId 时失败关闭，绝不拉全公司口径
          const forecastDept = user.dataScopeType === 'all'
            ? null
            : ((user.dataScopeType === 'department' || user.dataScopeType === 'self') && user.deptId ? user.deptId : undefined);
          if (forecastDept !== undefined) {
            const dashboardForecastService = require('../../services/dashboardForecastService');
            const fc = await dashboardForecastService.getForecast({ year: targetYear, factors: { scenario: 'neutral' }, deptFilter: forecastDept });
            data.forecastSummary = {
              as_of: fc?.as_of || null,
              year: fc?.year || null,
              current_quarter: fc?.current_quarter || null,
              quarter_time_progress_pct: fc?.quarter_time_progress_pct ?? null,
              indicators: Array.isArray(fc?.indicators) ? fc.indicators.slice(0, 12).map(i => ({
                name: i.name, unit: i.unit, basis: i.basis, quarter_projection: i.quarter_projection, horizons: i.horizons
              })) : [],
            };
          }
        } catch (_) { /* best-effort */ }
      }
      break;
    }

    case 'week':
      // 本周页面需要下周重点
      data.nextWeekFocus = data.projects
        .filter(p => p.next_week_focus)
        .map(p => ({ projectId: p.id, name: p.name, focus: p.next_week_focus }));
      break;

    case 'project_detail':
      // 项目详情需要单项目完整日志
      if (object.projectId) {
        // 越权防护：object.projectId 来自请求体，必须先确认它在当前用户的
        // 数据范围内（data.projects 已按 scope 过滤），否则会把其他部门的
        // 项目更新日志喂给 LLM，造成 IDOR 数据泄露。
        const detail = data.projects.find(p => p.id === parseInt(object.projectId));
        if (detail) {
          data.projectDetail = detail;
          data.updateLogs = await ProjectUpdateLog.findAll({
            where: { project_id: object.projectId },
            order: [['update_date', 'DESC']],
            limit: 30,
            raw: true
          });
        } else {
          data.updateLogs = [];
        }
      }
      break;

    case 'weekly_reports':
      // 周报页面需要最新周报（仅具备周报读权限且非单人范围时提供全局周报）
      if (canRead('weekly_report.read') && user?.dataScopeType === 'all') {
        const latestReport = await WeeklyReport.findOne({
          order: [['generated_at', 'DESC']],
          raw: true
        });
        data.latestReport = latestReport;
      } else {
        data.latestReport = null;
      }
      break;
  }

  // 序列化项目数据（处理 Sequelize raw 结果）
  data.projects = data.projects.map(p => ({
    ...p,
    progress_pct: p.management_mode === 'continuous' ? null : (p.progress_pct ?? null),
    target: p.target ? parseFloat(p.target) : 0,
    actual: p.actual ? parseFloat(p.actual) : 0,
  }));

  data.kpis = data.kpis.map(k => ({
    ...k,
    target: parseFloat(k.target) || 0,
    actual: parseFloat(k.actual) || 0,
  }));

  return data;
}

/**
 * 计算衍生信号
 */
async function computeDerivedSignals(pageData, currentObject) {
  const now = moment();
  const month = now.month() + 1;
  const currentQuarter = month <= 3 ? 'Q1' : month <= 6 ? 'Q2' : month <= 9 ? 'Q3' : 'Q4';
  const currentYear = now.year();
  const quarterTimeProgress = getQuarterTimeProgress(currentQuarter, currentYear);

  const signals = {
    projectSignals: [],
    kpiSignals: [],
    closureGaps: [],
    ownerLoads: {},
    quarterTimeProgress
  };

  // 项目信号计算
  const updateLogsMap = {};
  (pageData.updateLogs || []).forEach(log => {
    if (!updateLogsMap[log.project_id]) updateLogsMap[log.project_id] = [];
    updateLogsMap[log.project_id].push(log);
  });

  pageData.projects.forEach(p => {
    // staleDays
    const safeMoment = (v) => {
      if (!v) return null;
      try {
        // 处理带毫秒+时区的格式如 "2026-04-24 03:22:49.625 +00:00"
        const normalized = String(v).replace(/(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})\.(\d+)\s*(\+\d{2}:\d{2})/, '$1T$2.$3$4');
        const m = moment(normalized);
        return m.isValid() ? m : null;
      } catch (e) {
        return null;
      }
    };
    // safeMoment 内含正则替换，构造成本不低；每个字段只构造一次后复用，别在条件和取值里各构造一遍。
    const updatedMoment = p.updated_at ? safeMoment(p.updated_at) : null;
    const lastUpdate = updatedMoment && updatedMoment.isValid() ? updatedMoment : null;
    const staleDays = lastUpdate ? now.diff(lastUpdate, 'days') : 999;

    // dueInDays
    const deadline = p.management_mode === 'continuous' ? p.action_due_date : p.due_date;
    const dueMoment = deadline ? safeMoment(deadline) : null;
    const dueDate = dueMoment && dueMoment.isValid() ? dueMoment : null;
    const dueInDays = dueDate ? dueDate.diff(now, 'days') : null;

    // progressRisk。progress_pct 缺失时不能兜底成 'on_track' —— 那等于替没填进度的项目
    // 断言"进度正常"，而下游规则又会把 on_track 当成"略落后"报出来。用 null 表示无从判断。
    const hasProgress = p.progress_pct !== undefined && p.progress_pct !== null;
    const progressRisk = p.management_mode === 'continuous' ? (p.progress_status ?? null) : (hasProgress ? getProgressStatus(p.progress_pct, quarterTimeProgress) : null);

    // textualRiskSignals
    const textContent = [p.weekly_progress, p.risk_desc, p.next_action, p.next_week_focus].filter(Boolean).join(' ');
    const textualRiskSignals = detectRiskKeywords(textContent);

    // 风险评估
    const derivedData = {
      staleDays, dueInDays, actionDueInDays: p.management_mode === 'continuous' ? dueInDays : null, progressRisk, textualRiskSignals,
      progressPct: p.management_mode === 'continuous' ? null : (hasProgress ? Number(p.progress_pct) : null),
      operatingStatus: p.operating_status,
      operatingStatusReason: p.operating_status_reason,
      timeProgressPct: quarterTimeProgress,
    };
    const { evaluateProjectRisk } = require('../utils/riskRules');
    const riskResult = evaluateProjectRisk(p, derivedData);

    signals.projectSignals.push({
      projectId: p.id,
      name: p.name,
      staleDays,
      dueInDays,
      progressRisk,
      managementMode: p.management_mode,
      operatingStatus: p.operating_status,
      operatingStatusReason: p.operating_status_reason,
      textualRiskSignals,
      riskLevel: riskResult.riskLevel,
      riskSources: riskResult.riskSources
    });

    // 闭环完整性
    const { closureGaps } = checkClosureCompleteness(p);
    if (closureGaps.length > 0) {
      signals.closureGaps.push({
        projectId: p.id,
        project: p.name,
        gaps: closureGaps
      });
    }
  });

  // KPI 信号计算
  pageData.kpis.forEach(k => {
    const completionRate = k.target > 0 ? (k.actual / k.target * 100) : 0;
    const gap = k.target - k.actual;
    signals.kpiSignals.push({
      id: k.id,
      name: k.indicator_name,
      target: k.target,
      actual: k.actual,
      completionRate: parseFloat(completionRate.toFixed(1)),
      gap: parseFloat(gap.toFixed(2)),
      isWarning: completionRate < quarterTimeProgress - 15
    });
  });

  // 负责人负载
  signals.ownerLoads = analyzeOwnerLoad(pageData.projects);

  return signals;
}

module.exports = {
  assembleContext,
  buildScopeWhere,
  fetchPageData,
  computeDerivedSignals
};
