/**
 * 首页主动经营脉冲（GET /api/dashboard/proactive-pulse）
 * ------------------------------------------------------------------
 * 纯只读聚合，不调用 LLM、不改写任何已读/状态字段、不改表结构。
 * 设计约束（2026-11 第一轮审计）：
 *   1. 每个区块独立返回 status: 'ok' | 'empty' | 'error' | 'forbidden'，单块失败绝不降级成 0 或「无风险」；
 *   2. 个人摘要（ai_user_digests）强制 user_id = 当前用户，管理员也不跨人读取；
 *   3. 所有项目/CPS 计数均在数据范围收窄后计算，不泄露范围外存在性；
 *   4. 所有日期差按业务时区（Asia/Shanghai，utils/businessDate）计算，缺失日期一律 lag_days = null；
 *   5. 数据新鲜度约束可信度：CPS/ASO 滞后时 overall_state 不得为 'clear'；
 *   6. 动作队列从源事实推导、按 (source_type, source_id) 去重、按优先级排序封顶 6 条。
 */
const fs = require('node:fs');
const path = require('node:path');
const { Op, fn, col } = require('sequelize');
const {
  Project,
  Department,
  AuditLog,
  ForecastAlertEvent,
  CpsDailyBrief,
  CpsInsight,
  CpsDailyMetric,
  AsoDailyKeywordMetric,
  WeeklyInsight,
  AiUserDigest,
  AiUserDigestItem,
  ScheduledRun,
  AiCallLog,
} = require('../models');
const { withProjectCycles } = require('./projectCycleService');
const { isContinuous } = require('../utils/projectManagement');
const { inProjectPeriod, periodAt } = require('../utils/projectPeriod');
const { buildScopeWhere, markScoped } = require('../utils/scopeWhere');
const { todayString, yesterdayString } = require('../utils/businessDate');

const CACHE_TTL_MS = 30 * 1000;
const MAX_ITEMS = 6;
const CHANGE_TABLES = ['kpis', 'projects', 'performances', 'monthly_tasks', 'achievements'];
const PRIORITY_WEIGHT = { critical: 0, P0: 0, high: 1, P1: 1, medium: 2, warning: 2, P2: 3, low: 3, info: 4 };

const cache = new Map();
let pulseSequence = 0;

function dayDiff(laterYmd, earlierYmd) {
  if (!laterYmd || !earlierYmd) return null;
  const a = Date.parse(`${String(laterYmd).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(earlierYmd).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((a - b) / 86400000);
}

function daysSinceIso(ts, todayYmd) {
  if (!ts) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  // 按业务时区 YYYY-MM-DD 比较自然日差
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: process.env.APP_TIMEZONE || process.env.BUSINESS_TIMEZONE || 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d);
  const by = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return dayDiff(todayYmd, `${by.year}-${by.month}-${by.day}`);
}

function hasPerm(req, perm) {
  const perms = req?.access?.permissions;
  return Array.isArray(perms) && perms.includes(perm);
}

function isChannelSide(req) {
  const a = req?.access || {};
  return a.dataScopeType === 'cps_channel' || a.cpsDataScopeType === 'cps_channel' || a.cpsCountOnly === true;
}

function isAdminUser(req) {
  const role = req?.user?.role || req?.access?.role || '';
  return role === 'admin' || role === 'super_admin' || req?.access?.isAdmin === true;
}

function cacheKeyOf(req) {
  const uid = req?.user?.id || req?.access?.userId || 'anon';
  const role = req?.user?.role || '';
  const ds = req?.dataScope || {};
  const a = req?.access || {};
  const perms = Array.isArray(a.permissions) ? [...a.permissions].sort().join(',') : '';
  return `${uid}|${role}|${ds.type || ''}|${ds.deptId || ''}|${ds.value || ''}|${a.cpsDataScopeType || ''}|${a.cpsDataScopeValue || ''}|${(a.cpsProductIds || []).join('.')}|${perms}`;
}

function readLatestBackupInfo(deps = {}) {
  const fsMod = deps.fs || fs;
  const dir = deps.backupDir || process.env.BACKUP_LOCAL_DIR || path.resolve(__dirname, '../../backups');
  // 外部挂载卷绝不在 Node 主进程 libuv 线程池里直接 readdir/stat（外置盘挂起会耗尽 4 个 libuv 线程并卡死 sqlite3）。
  // 改为读取内置盘上的状态文件 .last-backup-info.json，并在读取时实时重算 age_hours。
  if (!deps.fs && !deps.backupDir && dir.startsWith('/Volumes/')) {
    try {
      const stampPath = path.resolve(__dirname, '../../backups/.last-backup-info.json');
      if (!fsMod.existsSync(stampPath)) return { status: 'unknown', latest_at: null, age_hours: null };
      const data = JSON.parse(fsMod.readFileSync(stampPath, 'utf8'));
      const ts = data?.latest_at ? Date.parse(data.latest_at) : NaN;
      if (!Number.isFinite(ts)) return { status: 'unknown', latest_at: null, age_hours: null };
      const ageHours = Math.max(0, Math.round(((Date.now() - ts) / 3600000) * 10) / 10);
      return { status: 'ok', latest_at: new Date(ts).toISOString(), age_hours: ageHours };
    } catch (_) {
      return { status: 'unknown', latest_at: null, age_hours: null };
    }
  }
  try {
    if (!fsMod.existsSync(dir)) return { status: 'empty', latest_at: null, age_hours: null };
    const entries = fsMod.readdirSync(dir)
      .filter((name) => /^growth_system_.*\.sqlite$/.test(name))
      .map((name) => {
        try {
          const st = fsMod.statSync(path.join(dir, name));
          return st.isFile() ? { name, mtimeMs: st.mtimeMs } : null;
        } catch (e) { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (!entries.length) return { status: 'empty', latest_at: null, age_hours: null };
    const top = entries[0];
    const ageHours = Math.max(0, Math.round(((Date.now() - top.mtimeMs) / 3600000) * 10) / 10);
    return { status: 'ok', latest_at: new Date(top.mtimeMs).toISOString(), age_hours: ageHours };
  } catch (e) {
    return { status: 'error', latest_at: null, age_hours: null };
  }
}

async function loadProjectsSection(req, { today, models }) {
  if (!hasPerm(req, 'project.read')) {
    return { status: 'forbidden', risk_count: null, stale_count: null, due_count: null, total_active: null, candidates: [] };
  }
  try {
    const ds = req.dataScope || { type: req.deptFilter ? 'department' : 'all', deptId: req.deptFilter || null, userId: req.user?.id };
    const scope = {
      type: ds.type || 'all',
      value: ds.value,
      deptId: ds.deptId ?? req.deptFilter ?? req.user?.dept_id ?? null,
      userId: ds.userId ?? req.user?.id ?? null,
      userName: req.user?.name || req.user?.username || undefined,
    };
    const scopeWhere = markScoped(buildScopeWhere('project', scope));
    const cur = periodAt(new Date(`${today}T04:00:00Z`));
    const rawRows = await models.Project.findAll({
      where: inProjectPeriod({ ...scopeWhere, status: { [Op.ne]: '完成' } }, cur.quarter, cur.year),
      include: [{ model: models.Department, attributes: ['id', 'name'] }],
      order: [['updated_at', 'ASC']],
    });
    const rows = await withProjectCycles(rawRows, { quarter: cur.quarter, year: cur.year });

    let riskCount = 0;
    let staleCount = 0;
    let dueCount = 0;
    const candidates = [];

    for (const p of rows) {
      const continuous = isContinuous(p);
      const isRisk = ['风险', '阻塞中'].includes(p.status) || (continuous && p.operating_status === '需关注');
      const staleDays = daysSinceIso(p.updated_at, today);
      const isStale = staleDays !== null && staleDays >= 3;
      const dueDate = continuous ? p.action_due_date : p.due_date;
      const daysUntil = dueDate ? dayDiff(dueDate, today) : null;
      const isDue = daysUntil !== null && daysUntil <= 0;

      if (isRisk) riskCount += 1;
      if (isStale) staleCount += 1;
      if (isDue) dueCount += 1;

      if (!isRisk && !isStale && !isDue) continue;
      let priority = 'medium';
      const reasons = [];
      if (['风险', '阻塞中'].includes(p.status)) {
        priority = 'critical';
        reasons.push(p.status);
      } else if (continuous && p.operating_status === '需关注') {
        priority = 'high';
        reasons.push('持续运营需关注');
      }
      if (isDue) {
        if (priority !== 'critical') priority = 'high';
        reasons.push(daysUntil < 0 ? `已逾期 ${Math.abs(daysUntil)} 天` : '今日到期');
      }
      if (isStale) {
        if (staleDays >= 7 && priority === 'medium') priority = 'high';
        reasons.push(`${staleDays} 天未更新`);
      }

      const linkPeriod = continuous ? (p.goal_period || cur) : p;
      candidates.push({
        id: `project:${p.id}`,
        source_type: 'project',
        source_id: p.id,
        category: 'project',
        priority,
        title: p.name,
        summary: reasons.join(' · ') + (p.risk_desc ? `：${String(p.risk_desc).slice(0, 60)}` : p.next_action ? ` · 下一步：${String(p.next_action).slice(0, 50)}` : ''),
        owner_name: p.owner_name || null,
        dept_name: p.Department?.name || null,
        stale_days: staleDays,
        due_date: dueDate || null,
        can_quick_update: hasPerm(req, 'project.quick_update'),
        action_label: '更新进展',
        action_url: `/projects?focus=${p.id}&year=${linkPeriod.year || cur.year}&quarter=${linkPeriod.quarter || cur.quarter}`,
      });
    }

    return {
      status: rows.length === 0 ? 'empty' : 'ok',
      risk_count: riskCount,
      stale_count: staleCount,
      due_count: dueCount,
      total_active: rows.length,
      candidates,
    };
  } catch (e) {
    return { status: 'error', risk_count: null, stale_count: null, due_count: null, total_active: null, candidates: [] };
  }
}

async function loadForecastAlertsSection(req, { models }) {
  try {
    const ds = req.dataScope || {};
    const where = { status: 'open' };
    if (ds.type === 'department' || ds.type === 'self') {
      const deptId = ds.deptId ?? req.deptFilter ?? req.user?.dept_id;
      if (!deptId) return { status: 'empty', open_count: 0, candidates: [] };
      where.scope_type = 'dept';
      where.scope_id = deptId;
    } else if (ds.type === 'cps_channel') {
      return { status: 'forbidden', open_count: null, candidates: [] };
    }
    const rows = await models.ForecastAlertEvent.findAll({
      where,
      order: [['created_at', 'DESC']],
      limit: 10,
      raw: true,
    });
    const candidates = rows.slice(0, 3).map((r) => ({
      id: `forecast_alert:${r.id}`,
      source_type: 'forecast_alert',
      source_id: r.id,
      category: 'forecast',
      priority: r.level === 'critical' ? 'critical' : 'high',
      title: r.title || `${r.indicator || '指标'}预测预警`,
      summary: r.suggestion || r.message || '全年目标达成存在偏差风险',
      action_label: '查看预测',
      action_url: '/forecast',
    }));
    return { status: rows.length ? 'ok' : 'empty', open_count: rows.length, candidates };
  } catch (e) {
    return { status: 'error', open_count: null, candidates: [] };
  }
}

async function loadCpsWarRoomSection(req, { models, cpsFreshness }) {
  if (isChannelSide(req) || !hasPerm(req, 'cps.write')) {
    return { status: 'forbidden', brief_date: null, headline: null, p0_count: null, p1_count: null, trust_warning: null, candidates: [] };
  }
  try {
    const brief = await models.CpsDailyBrief.findOne({ order: [['brief_date', 'DESC']], raw: true });
    if (!brief) {
      return {
        status: 'empty',
        brief_date: null,
        headline: null,
        p0_count: 0,
        p1_count: 0,
        trust_warning: cpsFreshness?.stale ? `CPS 数据滞后 ${cpsFreshness.lag_days ?? '?'} 天，暂缺今日作战简报` : null,
        candidates: [],
      };
    }
    const insights = await models.CpsInsight.findAll({
      where: {
        last_seen_date: brief.brief_date,
        status: { [Op.ne]: 'dismissed' },
        priority: { [Op.in]: ['P0', 'P1'] },
      },
      order: [['id', 'DESC']],
      limit: 10,
      raw: true,
    });
    const p0Count = insights.filter((i) => i.priority === 'P0').length;
    const p1Count = insights.filter((i) => i.priority === 'P1').length;
    const candidates = insights.slice(0, 3).map((i) => ({
      id: `cps_insight:${i.id}`,
      source_type: 'cps_insight',
      source_id: i.id,
      category: 'cps',
      priority: i.priority === 'P0' ? 'critical' : 'high',
      title: `[CPS ${i.priority}] ${i.title}`,
      summary: i.suggested_action || i.evidence || '',
      impact_amount: i.impact_amount != null ? Number(i.impact_amount) : null,
      action_label: '进入作战室',
      action_url: '/cps?tab=warroom',
    }));
    const trustWarning = cpsFreshness?.stale
      ? (cpsFreshness.lag_days != null ? `CPS 数据滞后 ${cpsFreshness.lag_days} 天，无预警不代表无异常` : 'CPS 尚无已录入数据，结论不可信')
      : null;
    return {
      status: 'ok',
      brief_date: brief.brief_date,
      headline: brief.headline || null,
      p0_count: p0Count,
      p1_count: p1Count,
      trust_warning: trustWarning,
      candidates,
    };
  } catch (e) {
    return { status: 'error', brief_date: null, headline: null, p0_count: null, p1_count: null, trust_warning: null, candidates: [] };
  }
}

async function loadWeeklyInsightsSection(req, { models }) {
  const ds = req.dataScope || {};
  // 周度洞察是全公司口径，只给管理员（督导是全范围但不是管理员）
  if (!isAdminUser(req)) {
    return { status: 'forbidden', draft_count: null, latest_week: null, candidates: [] };
  }
  try {
    const drafts = await models.WeeklyInsight.findAll({
      where: { status: 'pending' }, // 与 weeklyInsightService.generate 写入的状态一致
      order: [['week_start', 'DESC']],
      limit: 5,
      raw: true,
    });
    const candidates = drafts.slice(0, 1).map((d) => ({
      id: `weekly_insight:${d.id}`,
      source_type: 'weekly_insight',
      source_id: d.id,
      category: 'insight',
      priority: 'medium',
      title: `周度经营洞察待确认（${d.week_start} ~ ${d.week_end}）`,
      summary: '本周自动生成的经营洞察草稿等待审阅与确认分发',
      action_label: '去确认',
      action_url: '/insights',
    }));
    return {
      status: drafts.length ? 'ok' : 'empty',
      draft_count: drafts.length,
      latest_week: drafts[0] ? `${drafts[0].week_start} ~ ${drafts[0].week_end}` : null,
      candidates,
    };
  } catch (e) {
    return { status: 'error', draft_count: null, latest_week: null, candidates: [] };
  }
}

async function loadPersonalDigestSection(req, { today, models }) {
  const userId = req?.user?.id;
  if (!userId) return { status: 'forbidden', digest_date: null, summary: null, unread_count: null, candidates: [] };
  try {
    // 强制按当前登录 user_id 隔离，管理员也不能读取他人摘要
    const digest = await models.AiUserDigest.findOne({
      where: { user_id: userId, digest_date: today },
      order: [['id', 'DESC']],
      raw: true,
    });
    if (!digest) {
      return { status: 'empty', digest_date: today, summary: null, unread_count: 0, candidates: [] };
    }
    const items = await models.AiUserDigestItem.findAll({
      where: { digest_id: digest.id, user_id: userId },
      order: [['id', 'ASC']],
      limit: 12,
      raw: true,
    });
    const unread = items.filter((i) => !i.is_read);
    const candidates = unread.slice(0, 4).map((i) => ({
      id: i.source_type && i.source_id ? `${i.source_type}:${i.source_id}` : `digest_item:${i.id}`,
      source_type: i.source_type || 'digest_item',
      source_id: i.source_id || i.id,
      category: 'digest',
      priority: i.priority === 'high' ? 'high' : 'medium',
      title: i.title,
      summary: i.suggested_action || i.description || '',
      action_label: i.source_type === 'project' ? '查看项目' : '去处理',
      action_url: i.source_type === 'project' && i.source_id ? `/projects?focus=${i.source_id}` : '/today',
    }));
    return {
      status: 'ok',
      digest_date: digest.digest_date,
      summary: digest.summary || null,
      unread_count: unread.length,
      generated_by: digest.generated_by || null,
      candidates,
    };
  } catch (e) {
    return { status: 'error', digest_date: null, summary: null, unread_count: null, candidates: [] };
  }
}

async function loadLastChange(models) {
  try {
    const lastChange = await models.AuditLog.findOne({
      where: { table_name: { [Op.in]: CHANGE_TABLES } },
      order: [['created_at', 'DESC']],
      attributes: ['created_at'],
      raw: true,
    });
    return lastChange?.created_at ? new Date(lastChange.created_at).toISOString() : null;
  } catch (e) { return null; }
}

async function loadFreshness(req, { yesterday, models }, source) {
  const missing = { latest_date: null, lag_days: null, stale: null };
  if (!hasPerm(req, `${source}.read`)) return { status: 'forbidden', ...missing };
  try {
    const cps = source === 'cps';
    const model = cps ? models.CpsDailyMetric : models.AsoDailyKeywordMetric;
    const ds = req.dataScope || {};
    const a = req.access || {};
    const where = { deleted_at: null };
    // 渠道侧用 CPS 专用范围（渠道 id 与产品白名单），不用主业务范围的值（部门 id / 用户 id）
    if (cps && isChannelSide(req)) {
      const channelId = a.cpsDataScopeType === 'cps_channel' ? a.cpsDataScopeValue : ds.value;
      const productIds = a.cpsDataScopeType === 'cps_channel' ? a.cpsProductIds : ds.productIds;
      if (channelId) where.channel_id = channelId;
      if (Array.isArray(productIds) && productIds.length) where.product_id = { [Op.in]: productIds };
    }
    const row = await model.findOne({
      where: cps ? markScoped(where) : where,
      attributes: [[fn('MAX', col('stat_date')), 'latest']],
      raw: true,
    });
    const latest = row?.latest ? String(row.latest).slice(0, 10) : null;
    const lag = latest ? Math.max(0, dayDiff(yesterday, latest)) : null;
    return { status: latest ? 'ok' : 'empty', latest_date: latest, lag_days: lag, stale: latest ? lag > 0 : true };
  } catch (e) {
    return { status: 'error', ...missing };
  }
}

async function loadSystemHealth(req, { models, deps }) {
  let systemHealth = { status: 'forbidden', scheduled_runs: null, llm_7d: null, backup: null };
  if (isAdminUser(req)) {
    try {
      const sevenDaysAgo = new Date(Date.now() - 7 * 86400000);
      const [latestRun, failedRuns7d, aiRows] = await Promise.all([
        models.ScheduledRun.findOne({ order: [['updated_at', 'DESC']], raw: true }),
        models.ScheduledRun.count({ where: { status: { [Op.in]: ['failed', 'dead'] }, updated_at: { [Op.gte]: sevenDaysAgo } } }),
        models.AiCallLog.findAll({
          where: { created_at: { [Op.gte]: sevenDaysAgo } },
          attributes: ['provider', 'success'],
          raw: true,
        }),
      ]);
      const aiTotal = aiRows.length;
      const aiFailed = aiRows.filter((r) => !r.success).length;
      const aiFallback = aiRows.filter((r) => String(r.provider || '').startsWith('fb:')).length;
      systemHealth = {
        status: 'ok',
        scheduled_runs: {
          failed_7d: failedRuns7d,
          last_run_key: latestRun?.key || null,
          last_run_status: latestRun?.status || null,
          last_run_at: latestRun?.updated_at ? new Date(latestRun.updated_at).toISOString() : null,
        },
        llm_7d: {
          total: aiTotal,
          failed: aiFailed,
          fallback_count: aiFallback,
        },
        backup: readLatestBackupInfo(deps),
      };
    } catch (e) {
      systemHealth = { status: 'error', scheduled_runs: null, llm_7d: null, backup: null };
    }
  }

  return systemHealth;
}

function mergeAndDedupeCandidates(lists) {
  const byKey = new Map();
  for (const list of lists) {
    for (const item of list || []) {
      const key = `${item.source_type}:${item.source_id}`;
      const existing = byKey.get(key);
      const w = PRIORITY_WEIGHT[item.priority] ?? 9;
      if (!existing || w < (PRIORITY_WEIGHT[existing.priority] ?? 9)) {
        byKey.set(key, item);
      }
    }
  }
  return Array.from(byKey.values())
    .sort((a, b) => (PRIORITY_WEIGHT[a.priority] ?? 9) - (PRIORITY_WEIGHT[b.priority] ?? 9))
    .slice(0, MAX_ITEMS);
}

async function getProactivePulse(req, opts = {}) {
  const models = opts.models || {
    Project,
    Department,
    AuditLog,
    ForecastAlertEvent,
    CpsDailyBrief,
    CpsInsight,
    CpsDailyMetric,
    AsoDailyKeywordMetric,
    WeeklyInsight,
    AiUserDigest,
    AiUserDigestItem,
    ScheduledRun,
    AiCallLog,
  };
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const forceRefresh = Boolean(opts.refresh);
  const key = cacheKeyOf(req);
  if (!forceRefresh && !opts.bypassCache) {
    const hit = cache.get(key);
    if (hit && now - hit.at < CACHE_TTL_MS) {
      return { ...hit.value, cached: true };
    }
  }

  const today = opts.today || todayString();
  const yesterday = opts.yesterday || yesterdayString();

  // 作战室只依赖 CPS 新鲜度，其他区块无需等待审计流水、ASO 或系统自检。
  const sequence = ++pulseSequence;
  const cpsRead = loadFreshness(req, { yesterday, models }, 'cps');
  const [projects, forecastAlerts, cpsWarRoom, weeklyInsights, personalDigest, dataAsOf, cps, aso, systemHealth] = await Promise.all([
    loadProjectsSection(req, { today, models }),
    loadForecastAlertsSection(req, { models }),
    cpsRead.then(cpsFreshness => loadCpsWarRoomSection(req, { models, cpsFreshness })),
    loadWeeklyInsightsSection(req, { models }),
    loadPersonalDigestSection(req, { today, models }),
    loadLastChange(models),
    cpsRead,
    loadFreshness(req, { yesterday, models }, 'aso'),
    loadSystemHealth(req, { models, deps: opts }),
  ]);
  const freshness = { data_as_of: dataAsOf, cps, aso, system_health: systemHealth };

  const items = mergeAndDedupeCandidates([
    projects.candidates,
    cpsWarRoom.candidates,
    forecastAlerts.candidates,
    weeklyInsights.candidates,
    personalDigest.candidates,
  ]);

  const authorizedSections = [projects, forecastAlerts, cpsWarRoom, weeklyInsights, personalDigest, freshness.cps, freshness.aso]
    .filter((s) => s && s.status !== 'forbidden');
  const hasError = authorizedSections.some((s) => s.status === 'error');
  const staleReasons = [];
  if (freshness.cps.status !== 'forbidden' && freshness.cps.stale) {
    staleReasons.push(freshness.cps.lag_days != null ? `CPS 数据滞后 ${freshness.cps.lag_days} 天` : 'CPS 尚无已录入数据');
  }
  if (freshness.aso.status !== 'forbidden' && freshness.aso.stale) {
    staleReasons.push(freshness.aso.lag_days != null ? `ASO 数据滞后 ${freshness.aso.lag_days} 天` : 'ASO 尚无已录入数据');
  }

  let overallState = 'clear';
  if (hasError) overallState = 'degraded';
  else if (items.length > 0) overallState = 'attention';
  else if (staleReasons.length > 0) overallState = 'stale';

  const result = {
    generated_at: new Date(now).toISOString(),
    today,
    yesterday,
    cached: false,
    overall_state: overallState,
    stale_warnings: staleReasons,
    items,
    sections: {
      projects: {
        status: projects.status,
        risk_count: projects.risk_count,
        stale_count: projects.stale_count,
        due_count: projects.due_count,
        total_active: projects.total_active,
      },
      forecast_alerts: {
        status: forecastAlerts.status,
        open_count: forecastAlerts.open_count,
      },
      cps_war_room: {
        status: cpsWarRoom.status,
        brief_date: cpsWarRoom.brief_date,
        headline: cpsWarRoom.headline,
        p0_count: cpsWarRoom.p0_count,
        p1_count: cpsWarRoom.p1_count,
        trust_warning: cpsWarRoom.trust_warning,
      },
      weekly_insights: {
        status: weeklyInsights.status,
        draft_count: weeklyInsights.draft_count,
        latest_week: weeklyInsights.latest_week,
      },
      personal_digest: {
        status: personalDigest.status,
        digest_date: personalDigest.digest_date,
        summary: personalDigest.summary,
        unread_count: personalDigest.unread_count,
        generated_by: personalDigest.generated_by || null,
      },
    },
    freshness,
  };

  if (!opts.bypassCache && !(cache.get(key)?.sequence > sequence)) {
    cache.set(key, { at: now, sequence, value: result });
    if (cache.size > 100) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
    }
  }
  return result;
}

function clearCache() {
  cache.clear();
}

module.exports = {
  getProactivePulse,
  clearCache,
  _internal: { dayDiff, daysSinceIso, mergeAndDedupeCandidates, readLatestBackupInfo, CACHE_TTL_MS, MAX_ITEMS },
};
