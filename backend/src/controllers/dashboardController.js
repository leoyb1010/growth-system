const { withProjectCycles } = require('../services/projectCycleService');
const { isContinuous } = require('../utils/projectManagement');
const { Kpi, Project, Performance, Department, AuditLog, sequelize } = require('../models');
const { clientErrorMessage } = require('../utils/clientError');
const { success, error } = require('../utils/response');
const { Op } = require('sequelize');
const moment = require('moment');
const projectDue = sequelize.literal("CASE WHEN \"Project\".\"management_mode\" = 'continuous' THEN \"Project\".\"action_due_date\" ELSE \"Project\".\"due_date\" END");
const dueWhere = value => sequelize.where(projectDue, value);
const projectNeedsAttention = p => ['风险', '阻塞中'].includes(p.status) || (isContinuous(p) && p.operating_status === '需关注');
const { getQuarterTimeProgress, getProjectTimeProgress, getYearTimeProgress, getProgressStatus, getProgressColorKey } = require('../utils/timeProgress');
const dashboardForecastService = require('../services/dashboardForecastService');
const dashboardTrendService = require('../services/dashboardTrendService');
const proactivePulseService = require('../services/proactivePulseService');
const { sumExtraGmvIndicators, isDeptInGmvTotal } = require('../utils/gmvComposition');
const { effectiveRate } = require('../utils/indicatorDirection');
const { readableDiffs } = require('../utils/auditDiff');
const { inProjectPeriod } = require('../utils/projectPeriod');
const { resolveReportingPeriod } = require('../utils/reportingPeriod');
const { buildScopeWhere, markScoped, requestScope } = require('../utils/scopeWhere');

// raw:true 的查询拿到的是 SQLite 原样字符串 "2026-08-23 14:07:25.211 +00:00"，
// 既不是 ISO 也不是 RFC2822：moment(串) 会退到 js Date() 并打一整段 deprecation 堆栈，
// 把真实报错埋进噪音。显式声明格式；已经是 Date / moment 对象或 ISO 串的照常走。
const DB_TIME_FORMATS = [
  moment.ISO_8601,
  'YYYY-MM-DD HH:mm:ss.SSS Z',
  'YYYY-MM-DD HH:mm:ss Z',
  'YYYY-MM-DD HH:mm:ss.SSS',
  'YYYY-MM-DD HH:mm:ss',
];
function toMoment(v) {
  if (v == null) return moment.invalid();
  if (v instanceof Date || moment.isMoment(v)) return moment(v);
  const m = moment(String(v), DB_TIME_FORMATS, true);
  // 兜底也不能退回 moment(串)——那条路径就是 deprecation 的来源；交给 Date 解析后再包
  return m.isValid() ? m : moment(new Date(String(v)));
}

async function getForecast(req, res) {
  try {
    const body = req.body || {};
    const data = await dashboardForecastService.getForecast({ year: body.year, factors: body.factors, deptFilter: req.deptFilter || null });
    return success(res, data);
  } catch (err) {
    console.error('dashboard forecast error:', err);
    return error(res, clientErrorMessage(err, '获取经营预测失败'));
  }
}

/**
 * 获取仪表盘综合数据
 * GET /api/dashboard?mode=quarter|year
 */
async function getDashboard(req, res) {
  try {
    const now = new Date();
    const month = now.getMonth() + 1;
    const currentQuarter = month <= 3 ? 'Q1' : month <= 6 ? 'Q2' : month <= 9 ? 'Q3' : 'Q4';
    const currentYear = now.getFullYear();

    // 数据范围过滤
    const scopeDeptId = req.deptFilter || null;
    const deptFilter = markScoped(scopeDeptId ? { dept_id: scopeDeptId } : {});

    const period = resolveReportingPeriod(req.query, now);
    const mode = period.mode;
    const effectiveQuarter = period.quarter;
    const effectiveYear = period.year;
    // An empty requested period remains empty; never silently relabel another period.
    const quarterFallback = false;

    // ========== 1. KPI 卡片区数据 ==========
    let kpis;
    if (mode === 'year') {
      kpis = await Kpi.findAll({
        where: { year: effectiveYear, ...deptFilter },
        include: [{ model: Department, attributes: ['id', 'name'] }],
        attributes: [
          'dept_id',
          'indicator_name',
          [sequelize.fn('SUM', sequelize.col('target')), 'target'],
          [sequelize.fn('SUM', sequelize.col('actual')), 'actual']
        ],
        group: ['dept_id', 'indicator_name', 'Department.id', 'Department.name']
      });
      kpis = kpis.map(k => ({
        dept_id: k.dept_id,
        indicator_name: k.indicator_name,
        target: parseFloat(k.get('target')),
        actual: parseFloat(k.get('actual')),
        unit: '万元'
      }));
    } else {
      kpis = await Kpi.findAll({
        where: { quarter: effectiveQuarter, year: effectiveYear, ...deptFilter },
        include: [{ model: Department, attributes: ['id', 'name'] }]
      });
      kpis = kpis.map(k => ({
        dept_id: k.dept_id,
        indicator_name: k.indicator_name,
        target: parseFloat(k.target),
        actual: parseFloat(k.actual),
        unit: k.unit || '万元'
      }));
    }

    // 动态按部门分组 KPI，支持任意数量部门（受 deptFilter 约束）
    // ⚠️ 排除 type='manager' 的管理者部门：管理者不需要在驾驶舱显示独立的 GMV 卡片
    const deptWhere = { type: 'team' };
    if (scopeDeptId) deptWhere.id = scopeDeptId;
    const departments = await Department.findAll({ where: deptWhere, order: [['id', 'ASC']] });
    const deptKpiMap = {};
    departments.forEach(d => { deptKpiMap[d.id] = { name: d.name, gmv: null, profit: null }; });
    
    kpis.forEach(k => {
      if (!deptKpiMap[k.dept_id]) return;
      // 部门级 GMV 卡片只认汇总行「GMV」，排除拆分行(如「私域（语培）GMV」「学习会员GMV」)，
      // 否则 includes('GMV') 会把汇总行与拆分行一起命中(且赋值 last-wins)，导致取错/重复计入部门GMV总计
      if (k.indicator_name === 'GMV') {
        deptKpiMap[k.dept_id].gmv = k;
      } else if (k.indicator_name === '净利润') {
        // 与 GMV 同一条铁律：模糊匹配会在出现「利润率」(%单位) 或「XX利润」独立指标那天
        // 把它们混进利润卡（且 last-wins 取错行）。全库现行唯一规范名就是「净利润」。
        deptKpiMap[k.dept_id].profit = k;
      }
    });

    const calcRate = (actual, target) => target > 0 ? parseFloat(((actual / target) * 100).toFixed(2)) : 0;

    // 指标时间进度跟随所选期间；运营待办在下方独立使用当前期间。
    const quarterTimeProgress = getQuarterTimeProgress(effectiveQuarter, effectiveYear);
    const yearTimeProgress = getYearTimeProgress(effectiveYear);
    const activeTimeProgress = mode === 'year' ? yearTimeProgress : quarterTimeProgress;

    // 按部门生成 KPI 数据
    const deptKpiCards = departments.map(d => {
      const gmv = deptKpiMap[d.id]?.gmv;
      const profit = deptKpiMap[d.id]?.profit;
      const gmvRate = calcRate(gmv?.actual || 0, gmv?.target || 0);
      const profitRate = calcRate(profit?.actual || 0, profit?.target || 0);
      // 没有目标的部门不能判"落后"：0/0 不是 0%，是"未设目标"。
      // 此前广告组没有任何指标行却被算成 error，首页周关注与目标偏差一直在喊它落后。
      const hasGmv = Number(gmv?.target) > 0;
      const hasProfit = Number(profit?.target) > 0;
      return {
        dept_id: d.id,
        dept_name: d.name,
        gmv_in_total: scopeDeptId ? true : isDeptInGmvTotal(d.id),
        has_profit_data: !!profit,
        gmv_rate: gmvRate,
        gmv_target: gmv?.target || 0,
        gmv_actual: gmv?.actual || 0,
        gmv_status: hasGmv ? getProgressColorKey(gmvRate, activeTimeProgress) : 'none',
        profit_rate: profitRate,
        profit_target: profit?.target || 0,
        profit_actual: profit?.actual || 0,
        profit_status: hasProfit ? getProgressColorKey(profitRate, activeTimeProgress) : 'none',
      };
    });

    // 部门 GMV 总计（2026-08-23 业务口径）= 拓展组 GMV + 私域组 GMV。
    // 只认 gmvComposition 的显式白名单；新增团队默认不计入，目标与实际始终保持同口径。
    // kpis 已按当前用户数据范围过滤，部门用户看不到其它部门的行 → 不会越权计入。
    // 公司视角只认白名单部门(拓展组+私域组)；部门视角看本部门独立计算，不被白名单清零
    const extraGmv = scopeDeptId ? { target: 0, actual: 0 } : sumExtraGmvIndicators(kpis);
    const inTotalCards = scopeDeptId
      ? deptKpiCards
      : deptKpiCards.filter(d => isDeptInGmvTotal(d.dept_id));
    const totalGmvTarget = inTotalCards.reduce((s, d) => s + d.gmv_target, 0) + extraGmv.target;
    const totalGmvActual = inTotalCards.reduce((s, d) => s + d.gmv_actual, 0) + extraGmv.actual;
    const totalGmvRate = calcRate(totalGmvActual, totalGmvTarget);

    // 部门利润总计：净利润是公司级单一指标，可能被录在管理部门(如袁博 type=manager)名下——
    // 首页 KPI 卡片刻意排除管理部门(不显示其独立 GMV/利润卡)，若总利润只从 team 部门卡片求和，
    // 某季度利润挂在管理部门时「部门利润完成率」会整条丢失、显示为空(2026 Q3/Q4 净利润即录在袁博)。
    // 故总利润改为汇总本次范围内所有净利润 KPI(dept-scoped 用户的 kpis 已按其部门过滤，不越权)。
    // 精确匹配而非 includes('利润')：同 GMV 铁律——「利润率」是百分比、与万元不同量纲，
    // 混进求和会得到一个没有意义的数；周报头卡也已收敛到同一判据，两边不能各算各的。
    const profitKpis = kpis.filter(k => k.indicator_name === '净利润');
    // 本视角内一行都没有 = 这个部门不承担这项指标，不是"这项指标是 0"。
    // 返回 0 的话，顶栏数据条会在每一页每一秒对运营组/拓展组的每个人显示
    // 「净利润 0 万元 / 利润完成率 0.0%」并标成风险绿——系统不是在说"你看不到"，
    // 是在说"净利润是零"。经营系统里没有比这更严重的读数错误。返回 null，前端已能挡住。
    const hasProfitRows = profitKpis.length > 0;
    const totalProfitTarget = hasProfitRows ? profitKpis.reduce((s, k) => s + (Number(k.target) || 0), 0) : null;
    const totalProfitActual = hasProfitRows ? profitKpis.reduce((s, k) => s + (Number(k.actual) || 0), 0) : null;
    const totalProfitRate = hasProfitRows ? calcRate(totalProfitActual, totalProfitTarget) : null;

    // 总体状态用时间进度判断
    const totalGmvStatus = getProgressColorKey(totalGmvRate, activeTimeProgress);
    const totalProfitStatus = totalProfitRate == null ? 'none' : getProgressColorKey(totalProfitRate, activeTimeProgress);

    // ========== 首页「重点业务指标」卡片（替代原「各组指标」）==========
    // 按业务线(而非部门)展示的关键指标。配置化，改这里即可增删。
    // 数据源 kpis 已按用户权限过滤(dept-scoped 用户只见本部门指标)，不越权；本部门无该指标则不显示该卡。
    const BUSINESS_INDICATORS = [
      { key: 'cps', title: 'CPS', indicator: 'CPS GMV', reference: false },
      { key: 'study_member', title: '学习会员', indicator: '学习会员GMV', reference: true }, // 参考目标(不背目标)
      { key: 'private', title: '私域（语培）', indicator: '私域（语培）GMV', reference: false },
    ];
    const businessCards = BUSINESS_INDICATORS.map(cfg => {
      // 同名指标可能跨部门多行(理论上唯一)，稳妥求和
      const rows = kpis.filter(k => k.indicator_name === cfg.indicator);
      if (!rows.length) return null; // 权限范围内无此指标 → 不显示
      const target = rows.reduce((s, k) => s + (Number(k.target) || 0), 0);
      const actual = rows.reduce((s, k) => s + (Number(k.actual) || 0), 0);
      const rate = calcRate(actual, target);
      return {
        key: cfg.key,
        title: cfg.title,
        indicator: cfg.indicator,
        target,
        actual,
        unit: rows[0].unit || '万元',
        reference: cfg.reference,
        // 参考指标(学习会员)以前直接不给完成率，卡片上只剩一个孤零零的实际值，
        // 用户问「为什么没有完成率」——有目标就该算。只是把它标成「参考目标」，
        // 说明这不是承诺指标，而不是把数字藏起来。
        rate: target > 0 ? rate : null,
        reference_note: cfg.reference ? '参考目标，不作考核' : null,
        status: cfg.reference ? 'default' : getProgressColorKey(rate, activeTimeProgress),
      };
    }).filter(Boolean);

    // ========== 项目相关查询（审计 R4 P1-11：合并查询 + 周期目标一次并集） ==========
    // 原来这里对 projects 发 9 条查询、对 project_cycle_goals 发 5 条（每次 withProjectCycles 一遍）。
    // 现在：本期口径的 6 张卡片共用一次 findAll（内存派生风险数/状态分布/最近更新/重点环廊/本周到期/长期未更新），
    // 甘特与 7 天内到期各自单查；所有周期目标最后只批量查一次。
    const weekEnd = moment().endOf('isoWeek').format('YYYY-MM-DD');

    const periodProjects = await Project.findAll({
      where: inProjectPeriod({ ...deptFilter }, currentQuarter, currentYear),
      include: [{ model: Department, attributes: ['name'] }],
    });

    // ========== 7b. 到期甘特 ==========
    // 设计稿给的是固定 14 日窗口，但本系统的项目按季末集中到期（9-30 / 10-31），
    // 固定窗口在一个季度里的大部分时间是空的，那块版面就白占了。
    // 因此窗口自适应：先取「已逾期 + 未来 14 天」；若为空，退到最近到期的若干项，
    // 并把实际跨度回传给前端如实标注，不假装这就是 14 天。
    const GANTT_NEAR_DAYS = 14;
    const ganttWhere = { status: { [Op.ne]: '完成' }, ...deptFilter };
    const nearFrom = moment().subtract(30, 'days').format('YYYY-MM-DD');
    const nearTo = moment().add(GANTT_NEAR_DAYS, 'days').format('YYYY-MM-DD');

    let ganttWindow = 'near';
    let ganttProjects = await Project.findAll({
      where: { ...ganttWhere, [Op.and]: [dueWhere({ [Op.between]: [nearFrom, nearTo] })] },
      include: [{ model: Department, attributes: ['name'] }],
      order: [[projectDue, 'ASC']],
      limit: 14,
    });
    if (!ganttProjects.length) {
      ganttWindow = 'upcoming';
      ganttProjects = await Project.findAll({
        where: { ...ganttWhere, [Op.and]: [dueWhere({ [Op.ne]: null })] },
        include: [{ model: Department, attributes: ['name'] }],
        order: [[projectDue, 'ASC']],
        limit: 8,
      });
    }

    // ========== 7. 即将到期项目（7天内）==========
    const nextWeek = moment().add(7, 'days').format('YYYY-MM-DD');
    const today = moment().format('YYYY-MM-DD');
    const dueSoonProjects = await Project.findAll({
      where: {
        [Op.and]: [dueWhere({ [Op.between]: [today, nextWeek] })],
        status: { [Op.ne]: '完成' },
        ...deptFilter
      },
      include: [{ model: Department, attributes: ['name'] }],
      order: [[projectDue, 'ASC']],
      limit: 10
    });

    // 周期目标一次批量取（并集）：withProjectCycles 一条 Op.in 查询覆盖三组项目，
    // 装饰口径仍走 projectManagement 单一事实源（与原来分 5 次调用完全一致）。
    const [periodDecorated, ganttDecorated, dueSoonDecorated] = await (async () => {
      const batches = [
        periodProjects.map((p) => (p.toJSON ? p.toJSON() : p)),
        ganttProjects.map((p) => (p.toJSON ? p.toJSON() : p)),
        dueSoonProjects.map((p) => (p.toJSON ? p.toJSON() : p)),
      ];
      const flat = [];
      const offsets = batches.map((arr) => arr.map((item) => { flat.push(item); return flat.length - 1; }));
      const decorated = await withProjectCycles(flat);
      return offsets.map((idxs) => idxs.map((idx) => decorated[idx]));
    })();

    // ========== 2. 风险项目数 ==========
    const riskProjects = periodDecorated
      .filter((p) => p.status !== '完成' && projectNeedsAttention(p)).length;

    // ========== 4. 重点工作状态分布 ==========
    const statusCounts = new Map();
    periodDecorated.forEach((p) => statusCounts.set(p.status, (statusCounts.get(p.status) || 0) + 1));
    // 按状态名码点序输出，与原先 SQL GROUP BY status 的顺序一致（契约快照/前端均按稳定顺序消费）
    const projectStatusStats = [...statusCounts.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([status, count]) => ({ status, count }));

    // ========== 6. 最近更新项目 Top 10 ==========
    const timeMs = (v) => (v instanceof Date ? v.getTime() : (Date.parse(v) || 0));
    const recentProjects = periodDecorated
      .slice()
      .sort((a, b) => timeMs(b.updated_at) - timeMs(a.updated_at))
      .slice(0, 10);

    // ========== 7c. 重点项目档案（驾驶舱环廊，2026-09-05）==========
    // 环廊要的是「值得盯的重点项目」，不是「临期项目」：gantt_projects 只含逾期 + 14 天内到期，
    // 季度中段大多数时候只有一两条。这里单独取：未完成/未启动之外的活跃项目，
    // 风险 → 阻塞 → 其它，同档内高优先级在前，再按到期日近者优先；最多 9 张（设计稿槽位数）。
    // 数据范围沿用本接口的 deptFilter（部门账号只见本部门），不自写过滤。
    const FOCUS_LIMIT = 9;
    const focusStatusRank = (st) => (st === '风险' ? 0 : st === '阻塞中' ? 1 : 2);
    const focusPriorityRank = (pr) => (pr === '高' ? 0 : pr === '中' ? 1 : 2);
    const focusRows = periodDecorated
      .filter((p) => ['风险', '阻塞中', '进行中', '合作中'].includes(p.status))
      .sort((a, b) => (focusStatusRank(a.status) - focusStatusRank(b.status))
        || (focusPriorityRank(a.priority) - focusPriorityRank(b.priority))
        || ((a.due_date == null ? 1 : 0) - (b.due_date == null ? 1 : 0))
        || (String(a.due_date || '') < String(b.due_date || '') ? -1 : String(a.due_date || '') > String(b.due_date || '') ? 1 : 0)
        || (timeMs(b.updated_at) - timeMs(a.updated_at)))
      .slice(0, FOCUS_LIMIT);
    const focusProjects = focusRows.map(p => {
      const due = isContinuous(p) ? p.action_due_date : p.due_date;
      const projectTimeProgress = p.time_progress;
      const progressStatus = p.progress_status;
      return {
        ...p,
        id: p.id,
        name: p.name,
        type: p.type || null,
        dept_name: p.Department?.name || null,
        owner_name: p.owner_name,
        priority: p.priority || '中',
        status: p.status,
        progress_pct: Number(p.progress_pct) || 0,
        // 前端着色的唯一依据（同 projectController / 周报：ahead | on_track | behind）
        progress_status: progressStatus,
        time_progress: projectTimeProgress,
        goal: p.goal || null,
        weekly_progress: p.weekly_progress || null,
        next_action: p.next_action || null,
        due_date: due || null,
        days_until: due ? computeDaysUntil(due) : null,
        days_running: p.created_at ? moment().startOf('day').diff(moment(p.created_at).startOf('day'), 'days') : null,
        days_since_update: p.updated_at ? moment().startOf('day').diff(moment(p.updated_at).startOf('day'), 'days') : null,
        // 乐观锁令牌：右栏「更新进展」直接复用今日更新弹层，弹层按它判冲突
        updated_at: p.updated_at,
      };
    });

    // 数据更新至：五张业务表最近一次写入的留痕时间（全局口径，不按部门收窄——
    // 这是"库最后一次被写"的事实，不含任何业务数字）。取不到就给 null，前端写「暂无留痕」。
    const lastChange = await AuditLog.findOne({
      where: { table_name: { [Op.in]: CHANGE_TABLES } },
      order: [['created_at', 'DESC']],
      attributes: ['created_at'],
    });
    const dataAsOf = lastChange?.created_at ? toMoment(lastChange.created_at).toISOString() : null;

    // 「今日到期」的全量计数（2026-09-02 审计 M-5）。
    // 首页 Hero 此前是从 recent_projects（最近更新 Top10）里数今日到期的条数，
    // 项目超过 10 个之后只要有别的项目被更新过，今天真正到期的就会被挤出那 10 条 → 少报。
    // due_soon_projects 也有 limit 10（7 天窗口），同样不能当计数用。这里单独 count 一次，
    // 数据范围走共享 scopeWhere 的产物 req.dataScope.where（applyDataScope('dashboard') 注入，
    // 全范围为 {}、部门/本人范围为 { dept_id }），与本接口其余部分口径一致且不自写过滤。
    const projectScopeWhere = markScoped({ ...(req.dataScope?.where || deptFilter) });
    const dueTodayCount = await Project.count({
      where: {
        [Op.and]: [dueWhere(today)],
        status: { [Op.ne]: '完成' },
        ...projectScopeWhere,
      },
    });

    // ========== 9. 今日变化（读AuditLog）==========
    // 先按部门过滤再截断（2026-09-04 L3）：此前先 limit:20 再过滤，别的部门当天改得多时
    // 本部门的变更被顶出前 20 条，部门用户看到的就是「今天没人改」。
    const todayStart = moment().startOf('day').toDate();
    const todayEnd = moment().endOf('day').toDate();
    const todayChanges = await AuditLog.findAll({
      where: {
        created_at: { [Op.between]: [todayStart, todayEnd] },
        table_name: { [Op.in]: CHANGE_TABLES }
      },
      order: [['created_at', 'DESC']],
      limit: CHANGE_FETCH_CAP
    });
    const filteredTodayChanges = (await filterChangesByDept(todayChanges, scopeDeptId)).slice(0, 20);

    // ========== 10. 本周关注（规则驱动）==========
    const weekFocus = [];
    // 本周需收口（从本期项目派生：未完成且截止日 <= 本周日；与 dueWhere 同一口径）
    const dueOf = (p) => (isContinuous(p) ? p.action_due_date : p.due_date);
    const dueThisWeek = periodDecorated.filter((p) => p.status !== '完成'
      && dueOf(p) != null && String(dueOf(p)).slice(0, 10) <= weekEnd);
    if (dueThisWeek.length > 0) {
      weekFocus.push({ type: 'due_soon', text: `${dueThisWeek.length}个项目本周到期`, count: dueThisWeek.length });
    }
    // 偏差较大指标（动态按部门检测，基于时间进度）
    (period.isCurrent ? deptKpiCards : []).forEach(d => {
      if (!(Number(d.gmv_target) > 0)) return;   // 未设目标的部门无所谓落后
      const status = getProgressStatus(d.gmv_rate, activeTimeProgress);
      if (status === 'behind') weekFocus.push({ type: 'deviation', text: `${d.dept_name}GMV完成率落后于时间进度`, count: 1 });
    });
    // 长期未更新（>3天）：从本期项目派生（未完成且 updated_at 早于 3 天前）
    const staleBefore = moment().subtract(3, 'days').valueOf();
    const staleProjects = periodDecorated.filter((p) => p.status !== '完成' && timeMs(p.updated_at) < staleBefore).length;
    if (staleProjects > 0) {
      weekFocus.push({ type: 'stale', text: `${staleProjects}项重点工作超过3天未更新`, count: staleProjects });
    }

    success(res, {
      current_quarter: currentQuarter,
      effective_quarter: effectiveQuarter,
      quarter_fallback: quarterFallback,
      current_year: currentYear,
      selected_year: effectiveYear,
      selected_quarter: effectiveQuarter,
      has_period_data: kpis.length > 0,
      is_current_period: period.isCurrent,
      is_historical: period.isHistorical,
      metric_basis: 'latest_recorded_period_values',
      operational_scope: 'current',
      operational_time_progress: getQuarterTimeProgress(currentQuarter, currentYear),
      view_mode: mode,
      time_progress: activeTimeProgress,
      kpi_cards: {
        total_gmv_rate: totalGmvRate,
        total_gmv_target: totalGmvTarget,
        total_gmv_actual: totalGmvActual,
        total_gmv_status: totalGmvStatus,
        total_profit_rate: totalProfitRate,
        total_profit_target: totalProfitTarget,
        total_profit_actual: totalProfitActual,
        total_profit_status: totalProfitStatus,
        business_cards: businessCards, // 首页「重点业务指标」(CPS/学习会员/私域)，替代原「各组指标」
        dept_cards: deptKpiCards,      // 保留返回(其它页/兼容用)，首页不再展示
        risk_project_count: riskProjects,
        due_this_week_count: dueThisWeek.length
      },
      project_status_distribution: projectStatusStats.map(s => ({
        status: s.status,
        count: Number(s.count)
      })),
      recent_projects: recentProjects,
      gantt_window: ganttWindow,          // near = 已逾期+未来14天；upcoming = 无临期项，退为最近到期
      gantt_near_days: GANTT_NEAR_DAYS,
      gantt_projects: ganttDecorated.map(p => ({
        ...p,
        id: p.id,
        name: p.name,
        status: p.status,
        progress_pct: p.progress_pct,
        owner_name: p.owner_name,
        due_date: isContinuous(p) ? p.action_due_date : p.due_date,
        dept_name: p.Department?.name || null,
        days_until: moment(isContinuous(p) ? p.action_due_date : p.due_date).startOf('day').diff(moment().startOf('day'), 'days'),
        // 已进行天数：从建档日算起，用来回答"这项做了多久"，与"还剩多久"分列显示
        days_running: p.created_at ? moment().startOf('day').diff(moment(p.created_at).startOf('day'), 'days') : null,
        days_since_update: p.updated_at ? moment().startOf('day').diff(moment(p.updated_at).startOf('day'), 'days') : null,
      })),
      due_soon_projects: dueSoonDecorated.map(p => ({
        ...p,
        // 与 gantt_projects 同款按自然日算（2026-09-04 L4）：moment().diff 按 24 小时截断，
        // 下午看「明天到期」会显示 0 天
        days_until: computeDaysUntil(isContinuous(p) ? p.action_due_date : p.due_date)
      })),
      // 全量「今日到期」计数：前端 Hero 直接读这个数，不要再去 recent_projects 里数（审计 M-5）
      due_today_count: dueTodayCount,
      // 驾驶舱环廊（2026-09-05）：重点项目档案 ≤ 9 条 + 库最近写入时间
      focus_projects: focusProjects,
      data_as_of: dataAsOf,
      today_changes: filteredTodayChanges.map(c => ({
        id: c.id,
        table_name: c.table_name,
        action: c.action,
        operator_name: c.operator_name,
        created_at: c.created_at
      })),
      week_focus: weekFocus
    });
  } catch (err) {
    console.error('获取仪表盘数据失败:', err);
    error(res, err.status === 400 ? err.message : '获取仪表盘数据失败', 1, err.status || 500);
  }
}

/**
 * 主控台指标带走势（只读）
 * GET /api/dashboard/trend?weeks=8&mode=quarter
 * ------------------------------------------------------------------
 * 历史值由 audit_logs 回放得出，与经营预测同源；聚合口径与 getDashboard 完全一致，
 * 因此走势末点必然等于卡片上的当前值。数据范围沿用 applyDataScope('dashboard')。
 */
async function getTrend(req, res) {
  try {
    const now = new Date();
    const period = resolveReportingPeriod(req.query, now);
    const mode = period.mode;
    const weeks = Math.max(4, Math.min(16, parseInt(req.query.weeks, 10) || 8));

    const data = await dashboardTrendService.getDashboardTrend({
      weeks,
      year: period.year,
      quarter: period.quarter,
      mode,
      deptId: req.deptFilter || null,
    });
    success(res, data);
  } catch (err) {
    console.error('获取主控台走势失败:', err);
    error(res, err.status === 400 ? err.message : '获取主控台走势失败', 1, err.status || 500);
  }
}

/**
 * 获取今日数据变更
 * GET /api/dashboard/today-changes
 */
async function getTodayChanges(req, res) {
  try {
    // 可选 ?date=YYYY-MM-DD：本周管理的周节奏条点选某天时按那天筛（默认今天）
    const base = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? moment(req.query.date) : moment();
    const todayStart = base.clone().startOf('day').toDate();
    const todayEnd = base.clone().endOf('day').toDate();
    const deptFilter = req.deptFilter || null;

    let changesWhere = {
      created_at: { [Op.between]: [todayStart, todayEnd] },
      table_name: { [Op.in]: CHANGE_TABLES }
    };

    // 时间轴只展示最近 50 条。待更新队列另按项目去重，不受时间轴或混合流水上限影响。
    const [fetched, projectChanges] = await Promise.all([
      AuditLog.findAll({ where: changesWhere, order: [['created_at', 'DESC']], limit: CHANGE_FETCH_CAP }),
      AuditLog.findAll({
        where: { created_at: changesWhere.created_at, table_name: 'projects' },
        attributes: ['record_id'], group: ['record_id'], raw: true,
      }),
    ]);
    const ids = projectChanges.map(row => row.record_id);
    const scope = req.dataScope?.type ? buildScopeWhere('project', requestScope(req)) : {};
    const [scopedChanges, updatedProjects] = await Promise.all([
      filterChangesByDept(fetched, deptFilter),
      ids.length ? Project.findAll({
        where: markScoped({ [Op.and]: [scope, deptFilter ? { dept_id: deptFilter } : {}, { id: { [Op.in]: ids } }] }),
        attributes: ['id'], raw: true,
      }) : [],
    ]);
    const changes = scopedChanges.slice(0, 50);

    // 记录名：时间轴上要说清"改的是哪个项目/哪条指标"，不能只给 id
    const nameModels = {
      projects: Project, kpis: Kpi, performances: Performance,
      monthly_tasks: require('../models').MonthlyTask,
      achievements: require('../models').Achievement,
    };
    // 列名必须与 models/index.js 逐字一致（2026-09-02 审计 M-3）：
    // 这里原本写的是 performances.business_line / monthly_tasks.content / achievements.content，
    // 三个列在库里都不存在 → SELECT 直接 SQLITE_ERROR，被下面的 catch 吞掉，
    // 于是这三张表的 record_name 从上线起恒为 null，时间轴只显示表名。
    // 对照：Performance.business_type、MonthlyTask.task、Achievement.project_name。
    const nameFields = {
      projects: 'name', kpis: 'indicator_name', performances: 'business_type',
      monthly_tasks: 'task', achievements: 'project_name',
    };
    const idsByTable = {};
    changes.forEach((c) => {
      if (!nameModels[c.table_name]) return;
      (idsByTable[c.table_name] = idsByTable[c.table_name] || []).push(c.record_id);
    });
    const nameMap = {};
    for (const [table, ids] of Object.entries(idsByTable)) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const rows = await nameModels[table].findAll({
          where: markScoped({ id: { [Op.in]: ids }, ...(deptFilter ? { dept_id: deptFilter } : {}) }),
          attributes: ['id', nameFields[table]],
          raw: true,
        });
        rows.forEach((r) => { nameMap[`${table}_${r.id}`] = r[nameFields[table]]; });
      } catch (e) {
        // 不再静默：这个 catch 曾把「列名写错」这类必现 bug 藏了整整一版（审计 M-3）。
        // 行为仍是降级（record_name 留空、前端显示表名），但必须在日志里留下痕迹。
        console.error(`今日变更取记录名失败（表 ${table}，列 ${nameFields[table]}）:`, e.message);
      }
    }

    const data = changes.map(c => ({
      id: c.id,
      table_name: c.table_name,
      record_id: c.record_id,
      record_name: nameMap[`${c.table_name}_${c.record_id}`] || null,
      action: c.action,
      operator_name: c.operator_name,
      changed_fields: c.changed_fields,
      // 可读的「旧值 → 新值」，白名单字段、最多 3 条；长文本只报"已更新"
      diffs: readableDiffs(c.changed_fields),
      created_at: c.created_at
    }));
    // 保持 data 为数组，兼容本周管理、驾驶舱和侧栏现有调用方。
    res.json({ code: 0, message: '操作成功', data, updated_project_ids: updatedProjects.map(p => p.id) });
  } catch (err) {
    console.error('获取今日变更失败:', err);
    error(res, '获取今日变更失败', 1, 500);
  }
}

/**
 * 获取本周关注点
 * GET /api/dashboard/week-focus
 */
async function getWeekFocus(req, res) {
  try {
    const now = new Date();
    const month = now.getMonth() + 1;
    const currentQuarter = month <= 3 ? 'Q1' : month <= 6 ? 'Q2' : month <= 9 ? 'Q3' : 'Q4';
    const currentYear = now.getFullYear();
    const weekEnd = moment().endOf('isoWeek').format('YYYY-MM-DD');
    const staleDate = moment().subtract(3, 'days').toDate();
    const deptFilter = markScoped(req.deptFilter ? { dept_id: req.deptFilter } : {});

    const focus = [];

    // 本周需收口
    const dueThisWeek = await Project.findAll({
      where: inProjectPeriod({ [Op.and]: [dueWhere({ [Op.lte]: weekEnd })], status: { [Op.ne]: '完成' }, ...deptFilter }, currentQuarter, currentYear),
      include: [{ model: Department, attributes: ['name'] }],
      order: [[projectDue, 'ASC']]
    });
    if (dueThisWeek.length > 0) {
      focus.push({
        type: 'due_soon',
        title: '本周需收口',
        count: dueThisWeek.length,
        items: dueThisWeek.map(p => ({ id: p.id, name: p.name, dept: p.Department?.name, due_date: isContinuous(p) ? p.action_due_date : p.due_date }))
      });
    }

    // 风险项目
    const riskProjects = (await withProjectCycles(await Project.findAll({
      where: inProjectPeriod({ status: { [Op.ne]: '完成' }, ...deptFilter }, currentQuarter, currentYear),
      include: [{ model: Department, attributes: ['name'] }]
    }))).filter(projectNeedsAttention);
    if (riskProjects.length > 0) {
      focus.push({
        type: 'risk',
        title: '风险项目',
        count: riskProjects.length,
        items: riskProjects.map(p => ({ id: p.id, name: p.name, dept: p.Department?.name, owner: p.owner_name }))
      });
    }

    // 长期未更新
    const staleProjects = await Project.findAll({
      where: inProjectPeriod({ updated_at: { [Op.lt]: staleDate }, status: { [Op.ne]: '完成' }, ...deptFilter }, currentQuarter, currentYear),
      include: [{ model: Department, attributes: ['name'] }],
      order: [['updated_at', 'ASC']]
    });
    if (staleProjects.length > 0) {
      focus.push({
        type: 'stale',
        title: '长期未更新',
        count: staleProjects.length,
        items: staleProjects.map(p => ({ id: p.id, name: p.name, dept: p.Department?.name, updated_at: p.updated_at }))
      });
    }

    // 偏差较大指标（基于时间进度）
    const kpis = await Kpi.findAll({
      where: { quarter: currentQuarter, year: currentYear, ...deptFilter },
      include: [{ model: Department, attributes: ['name'] }]
    });
    const qTimeProgress = getQuarterTimeProgress(currentQuarter, currentYear);
    const deviations = [];
    kpis.forEach(k => {
      const rate = k.target > 0 ? (k.actual / k.target) * 100 : 0;
      // 反向指标（客诉率等）判定先过方向折算，展示仍用原始完成率（DT-N4）
      const status = getProgressStatus(effectiveRate(k.indicator_name, k.actual, k.target, rate), qTimeProgress);
      if (status === 'behind') {
        deviations.push({
          dept: k.Department?.name,
          indicator: k.indicator_name,
          rate: parseFloat(rate.toFixed(2)),
          target: k.target,
          actual: k.actual,
          time_progress: qTimeProgress,
        });
      }
    });
    if (deviations.length > 0) {
      focus.push({ type: 'deviation', title: '指标偏差', count: deviations.length, items: deviations });
    }

    success(res, focus);
  } catch (err) {
    console.error('获取本周关注失败:', err);
    error(res, '获取本周关注失败', 1, 500);
  }
}

/**
 * 获取本周摘要统计
 * GET /api/dashboard/week-summary
 */
async function getWeekSummary(req, res) {
  try {
    const now = new Date();
    const month = now.getMonth() + 1;
    const currentQuarter = month <= 3 ? 'Q1' : month <= 6 ? 'Q2' : month <= 9 ? 'Q3' : 'Q4';
    // 只按 quarter 不按 year 会在跨年时把去年同季的行混进来（Q3 2025 与 Q3 2026 同名）
    const currentYear = now.getFullYear();
    const weekStart = moment().startOf('isoWeek').toDate();
    const weekEnd = moment().endOf('isoWeek').toDate();
    const deptFilter = markScoped(req.deptFilter ? { dept_id: req.deptFilter } : {});

    // 本周新增/更新项目数
    const updatedThisWeek = await Project.count({
      where: inProjectPeriod({ updated_at: { [Op.between]: [weekStart, weekEnd] }, ...deptFilter }, currentQuarter, currentYear)
    });

    // 本周完成项目数
    const completedThisWeek = await Project.count({
      where: inProjectPeriod({ status: '完成', updated_at: { [Op.between]: [weekStart, weekEnd] }, ...deptFilter }, currentQuarter, currentYear)
    });

    // 本周新增风险数
    const riskThisWeek = await Project.count({
      where: inProjectPeriod({ status: '风险', updated_at: { [Op.between]: [weekStart, weekEnd] }, ...deptFilter }, currentQuarter, currentYear)
    });

    // 周节奏条：本周每天的业务写入次数。
    // 取自 audit_logs 而不是 projects.updated_at —— 后者只保留最后一次修改时刻，
    // 同一天改三次也只算一次，画不出"哪天在推、哪天停摆"。
    const BIZ_TABLES = ['projects', 'kpis', 'performances', 'monthly_tasks', 'achievements'];
    const weekLogs = await AuditLog.findAll({
      where: {
        created_at: { [Op.between]: [weekStart, weekEnd] },
        table_name: { [Op.in]: BIZ_TABLES },
      },
      attributes: ['id', 'table_name', 'record_id', 'created_at'],
      raw: true,
    });
    // 部门范围收窄：与 today-changes 同一套做法，按记录归属过滤
    let scopedLogs = weekLogs;
    if (req.deptFilter) {
      const models = {
        projects: Project, kpis: Kpi, performances: Performance,
        monthly_tasks: require('../models').MonthlyTask,
        achievements: require('../models').Achievement,
      };
      const grouped = {};
      weekLogs.forEach((l) => {
        if (!models[l.table_name]) return;
        (grouped[l.table_name] = grouped[l.table_name] || []).push(l.record_id);
      });
      const deptMap = {};
      for (const [table, ids] of Object.entries(grouped)) {
        try {
          // eslint-disable-next-line no-await-in-loop
          // paranoid:false 同上：周节奏条不能把「删除」那天的计数吞掉（DT-N3）
          const rows = await models[table].findAll({ where: markScoped({ id: { [Op.in]: ids }, dept_id: req.deptFilter }), attributes: ['id', 'dept_id'], raw: true, paranoid: false });
          rows.forEach((r) => { deptMap[`${table}_${r.id}`] = r.dept_id; });
        } catch (e) { /* 该表无 dept_id 时跳过 */ }
      }
      scopedLogs = weekLogs.filter((l) => deptMap[`${l.table_name}_${l.record_id}`] === req.deptFilter);
    }
    const byDay = {};
    scopedLogs.forEach((l) => {
      const k = toMoment(l.created_at).format('YYYY-MM-DD');
      byDay[k] = (byDay[k] || 0) + 1;
    });
    const todayKey = moment().format('YYYY-MM-DD');
    const dailyUpdates = Array.from({ length: 7 }, (_, i) => {
      const d = moment(weekStart).add(i, 'days');
      const key = d.format('YYYY-MM-DD');
      return {
        date: key,
        weekday: ['一', '二', '三', '四', '五', '六', '日'][i],
        count: byDay[key] || 0,
        is_today: key === todayKey,
        is_future: d.isAfter(moment(), 'day'),
      };
    });

    success(res, {
      updated_count: updatedThisWeek,
      completed_count: completedThisWeek,
      risk_count: riskThisWeek,
      daily_updates: dailyUpdates,
      week_start: moment(weekStart).format('YYYY-MM-DD'),
      week_end: moment(weekEnd).format('YYYY-MM-DD')
    });
  } catch (err) {
    console.error('获取本周摘要失败:', err);
    error(res, '获取本周摘要失败', 1, 500);
  }
}

// ===== 今日变更的部门归属过滤（getDashboard / getTodayChanges 共用，2026-09-04 L3）=====
const CHANGE_TABLES = ['projects', 'kpis', 'performances', 'monthly_tasks', 'achievements'];
// 取数上限：一天的审计流水远到不了这个数，只是防止极端情况下把整表拉进内存；截断在过滤之后做。
const CHANGE_FETCH_CAP = 500;

async function getProactivePulse(req, res) {
  try {
    const refresh = req.query?.refresh === '1' || req.query?.refresh === 'true';
    const data = await proactivePulseService.getProactivePulse(req, { refresh });
    return success(res, data);
  } catch (err) {
    console.error('proactive pulse error:', err);
    return error(res, clientErrorMessage(err, '获取今日经营脉冲失败'));
  }
}

module.exports = {
  getProactivePulse,
  getDashboard, getForecast, getTodayChanges, getWeekFocus, getWeekSummary, getTop3Priorities, getTrend,
  __private: { filterChangesByDept, computeDaysUntil, CHANGE_FETCH_CAP },
};

/**
 * 按部门归属过滤审计变更（不截断，截断由调用方在过滤之后做）。
 * 无部门范围时原样返回。归属查不到的记录失败关闭（不展示），但留日志。
 */
async function filterChangesByDept(changes, scopeDeptId) {
  if (!scopeDeptId) return changes;
  const modelMap = { projects: Project, kpis: Kpi, performances: Performance, monthly_tasks: require('../models').MonthlyTask, achievements: require('../models').Achievement };
  // 按表名分组，批量查询避免 N+1
  const grouped = {};
  for (const c of changes) {
    if (modelMap[c.table_name]) {
      if (!grouped[c.table_name]) grouped[c.table_name] = [];
      grouped[c.table_name].push(c.record_id);
    }
  }
  const deptMap = {};
  for (const [table, ids] of Object.entries(grouped)) {
    try {
      // paranoid:false：删除类审计对应的行已软删，不带它查不到 dept_id，
      // 「今日删除」会被静默过滤——同一个数两个出口两个值（DT-N3）
      const records = await modelMap[table].findAll({
        where: markScoped({ id: { [Op.in]: ids }, dept_id: scopeDeptId }),
        attributes: ['id', 'dept_id'],
        paranoid: false,
      });
      records.forEach(r => { deptMap[`${table}_${r.id}`] = r.dept_id; });
    } catch (e) {
      // 同 M-3：静默 catch 会让「归属查不出来 → 整段被过滤掉」看起来像「今天没人改过东西」。
      // 行为保持失败关闭（查不到归属就不展示），但必须留日志。
      console.error(`今日变更部门归属查询失败（表 ${table}）:`, e.message);
    }
  }
  return changes.filter(c => deptMap[`${c.table_name}_${c.record_id}`] === scopeDeptId);
}

/** 距到期的自然日数：明天到期 = 1，今天 = 0，已过期为负（不按 24 小时截断，2026-09-04 L4） */
function computeDaysUntil(dueDate, now = moment()) {
  return moment(dueDate).startOf('day').diff(moment(now).startOf('day'), 'days');
}

/**
 * 今日三件事
 * GET /api/dashboard/top3
 */
async function getTop3Priorities(req, res) {
  try {
    const now = new Date();
    const month = now.getMonth() + 1;
    const currentQuarter = month <= 3 ? 'Q1' : month <= 6 ? 'Q2' : month <= 9 ? 'Q3' : 'Q4';
    const currentYear = now.getFullYear();   // 同 getWeekSummary：季度名跨年重复，必须带年份
    const deptFilter = markScoped(req.deptFilter ? { dept_id: req.deptFilter } : {});
    const today = moment().format('YYYY-MM-DD');
    const staleDate = moment().subtract(3, 'days').toDate();

    const top3 = [];

    // 1. 临期项目（截止日今天或已过期，未完成）
    const overdueProjects = await Project.findAll({
      where: inProjectPeriod({ [Op.and]: [dueWhere({ [Op.lte]: today })], status: { [Op.notIn]: ['完成'] }, ...deptFilter }, currentQuarter, currentYear),
      include: [{ model: Department, attributes: ['name'] }],
      order: [[projectDue, 'ASC']],
      limit: 5
    });
    (await withProjectCycles(overdueProjects)).forEach(p => {
      top3.push({
        type: 'overdue',
        label: '临期/逾期',
        title: p.name,
        description: `${isContinuous(p) ? '动作截止日' : '截止日'}: ${(isContinuous(p) ? p.action_due_date : p.due_date) || '未设'} | ${p.project_progress_text}`,
        project_id: p.id,
        dept: p.Department?.name,
        priority: 'high'
      });
    });

    // 2. 风险项目
    const risks = (await withProjectCycles(await Project.findAll({
      where: inProjectPeriod({ status: { [Op.ne]: '完成' }, ...deptFilter }, currentQuarter, currentYear),
      include: [{ model: Department, attributes: ['name'] }],
      order: [['updated_at', 'DESC']],
    }))).filter(projectNeedsAttention).slice(0, 5);
    risks.forEach(p => {
      top3.push({
        type: 'risk',
        label: '风险',
        title: p.name,
        description: String(p.risk_desc || p.block_reason || p.operating_status_reason || '需关注').slice(0, 60),
        project_id: p.id,
        dept: p.Department?.name,
        priority: 'high'
      });
    });

    // 3. 长期未更新（>3天）
    const stale = await Project.findAll({
      where: inProjectPeriod({ updated_at: { [Op.lt]: staleDate }, status: { [Op.notIn]: ['完成'] }, ...deptFilter }, currentQuarter, currentYear),
      include: [{ model: Department, attributes: ['name'] }],
      order: [['updated_at', 'ASC']],
      limit: 5
    });
    (await withProjectCycles(stale)).forEach(p => {
      const days = Math.floor((now - new Date(p.updated_at)) / (1000 * 60 * 60 * 24));
      top3.push({
        type: 'stale',
        label: `${days}天未更新`,
        title: p.name,
        description: `最后更新: ${moment(p.updated_at).format('MM-DD')} | ${p.project_progress_text}`,
        project_id: p.id,
        dept: p.Department?.name,
        priority: days > 7 ? 'high' : 'medium'
      });
    });

    // 合并后按优先级排序，取前6条
    top3.sort((a, b) => {
      const order = { high: 0, medium: 1, low: 2 };
      return (order[a.priority] || 2) - (order[b.priority] || 2);
    });

    success(res, top3.slice(0, 6));
  } catch (err) {
    console.error('获取今日三件事失败:', err);
    error(res, '获取今日三件事失败', 1, 500);
  }
}
