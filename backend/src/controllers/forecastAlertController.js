/**
 * 预测告警：规则 CRUD（admin）+ 事件列表/确认 + 手动触发 + 快照查询。
 * 数据范围：admin 全量；部门用户仅本部门 scope（与 dashboard 的 deptFilter 口径一致）。
 */
const { Op } = require('sequelize');
const { ForecastAlertRule, ForecastAlertEvent, ForecastSnapshot } = require('../models');
const { success, error } = require('../utils/response');
const { takeDailySnapshots, comparableVersions, MODEL_VERSION } = require('../services/forecastSnapshotService');
const { evaluateForDate } = require('../services/forecastAlertService');
const { sendWeeklyDigest } = require('../services/forecastDigestService');
const { todayString, addDays } = require('../utils/businessDate');

const VALID_METRICS = ['prob_year', 'prob_quarter', 'p50_year_drop_pct', 'gap_widen_pct', 'cps_renewal_drop_pct', 'data_stale_days'];

function isAdmin(req) { return ['admin', 'super_admin'].includes(req.user?.role); }

// 是否为「全量可见」范围。
// 不能用 role 白名单：督导(supervisor)在 auth.js 的 DATA_SCOPE_MAP 里就是 type:'all'，
// 全站其余地方都按全量给它数据，唯独这里因为不在 ['admin','super_admin'] 里
// 被打成 { id: -1 } —— 预测快照与准确率页对督导恒为空。
// 按 dataScopeType 判定，将来新增的 all-scope 角色能自动跟上。
function hasAllScope(req) {
  return req.access?.dataScopeType === 'all' || isAdmin(req);
}

// 非全量范围只能看本部门 scope 的行；无部门则什么都看不到（失败关闭）
function scopeWhereFor(req) {
  if (hasAllScope(req)) return {};
  if (req.user?.dept_id) return { scope_type: 'dept', scope_id: req.user.dept_id };
  return { id: -1 };
}

/* ---------------- 规则（admin） ---------------- */
async function getRules(req, res) {
  try {
    const rows = await ForecastAlertRule.findAll({ order: [['id', 'ASC']] });
    return success(res, rows);
  } catch (err) { console.error('forecastAlert getRules error:', err); return error(res, '获取预测告警规则失败'); }
}

async function upsertRule(req, res) {
  try {
    const { id, code, name, level, metric, operator, threshold_value, scope_type, cooldown_days, enabled, remark } = req.body || {};
    if (!code || !name || !metric) return error(res, 'code/name/metric 必填', 400, 400);
    if (!VALID_METRICS.includes(metric)) return error(res, `metric 仅支持: ${VALID_METRICS.join(', ')}`, 400, 400);
    const fields = {
      code, name,
      level: level || 'warning',
      metric,
      operator: operator || '<=',
      threshold_value: Number(threshold_value) || 0,
      scope_type: scope_type || 'all',
      cooldown_days: Math.max(1, parseInt(cooldown_days, 10) || 7),
      remark: remark || null,
    };
    let rule;
    if (id) {
      rule = await ForecastAlertRule.findByPk(id);
      if (!rule) return error(res, '规则不存在', 404, 404);
      await rule.update({ ...fields, enabled: enabled !== undefined ? !!enabled : rule.enabled });
    } else {
      rule = await ForecastAlertRule.create({ ...fields, enabled: enabled !== undefined ? !!enabled : true });
    }
    return success(res, rule, id ? '更新成功' : '创建成功');
  } catch (err) { console.error('forecastAlert upsertRule error:', err); return error(res, '保存预测告警规则失败'); }
}

async function deleteRule(req, res) {
  try {
    const rule = await ForecastAlertRule.findByPk(req.params.id);
    if (!rule) return error(res, '规则不存在', 404, 404);
    await rule.destroy();
    return success(res, true, '已删除');
  } catch (err) { console.error('forecastAlert deleteRule error:', err); return error(res, '删除规则失败'); }
}

/* ---------------- 事件 ---------------- */
/** GET /forecast/alerts?status=open&limit=50 */
async function getAlerts(req, res) {
  try {
    const { status, limit } = req.query || {};
    const where = { ...scopeWhereFor(req) };
    if (status && status !== 'all') where.status = String(status);
    const rows = await ForecastAlertEvent.findAll({
      where,
      order: [['created_at', 'DESC']],
      limit: Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200),
    });
    return success(res, rows);
  } catch (err) { console.error('forecastAlert getAlerts error:', err); return error(res, '获取预测告警失败'); }
}

/** POST /forecast/alerts/:id/ack */
async function ackAlert(req, res) {
  try {
    const row = await ForecastAlertEvent.findOne({ where: { id: Number(req.params.id), ...scopeWhereFor(req) } });
    if (!row) return error(res, '告警不存在或无权操作', 404, 404);
    if (row.status === 'open') {
      await row.update({ status: 'ack', ack_by: req.user.id, ack_by_name: req.user.name || req.user.username, ack_at: new Date() });
    }
    return success(res, row, '已确认');
  } catch (err) { console.error('forecastAlert ackAlert error:', err); return error(res, '确认告警失败'); }
}

/** POST /forecast/alerts/check-now（admin，验证/补跑用）：快照+评估一步到位 */
async function checkNow(req, res) {
  try {
    const day = todayString();
    const snap = await takeDailySnapshots(day);
    const events = await evaluateForDate(day);
    return success(res, { date: day, snapshots_saved: snap.saved, snapshot_errors: snap.errors, new_alerts: events.length });
  } catch (err) { console.error('forecastAlert checkNow error:', err); return error(res, '手动检测失败'); }
}

/**
 * POST /forecast/digest/send-now（admin，验证邮件/飞书链路用）
 * 同一期已发过默认跳过（{skipped:true, reason:'already_sent'}）；body.force=true 才重发（2026-09-04 M9）。
 */
async function sendDigestNow(req, res) {
  try {
    await takeDailySnapshots(todayString());
    const r = await sendWeeklyDigest(todayString(), { force: req.body?.force === true });
    return success(res, r);
  } catch (err) { console.error('forecastAlert sendDigestNow error:', err); return error(res, '发送周报失败'); }
}

/** GET /forecast/accuracy?indicator=&scope_type=&scope_id=&year= 预测准确率回测(MAPE) */
async function getAccuracy(req, res) {
  try {
    const { indicator, scope_type, scope_id, year } = req.query || {};
    if (!indicator) return error(res, 'indicator 必填', 400, 400);
    const params = { indicator: String(indicator), year: Number(year) || new Date().getFullYear() };
    if (hasAllScope(req)) {
      params.scope_type = scope_type ? String(scope_type) : 'company';
      params.scope_id = Number(scope_id) || 0;
    } else if (req.user?.dept_id) {
      // 部门用户固定收窄到本部门(防越权探测公司级回测)
      params.scope_type = 'dept';
      params.scope_id = req.user.dept_id;
    } else {
      return success(res, { quarters: [], overall_mape_pct: null, samples: 0 });
    }
    const { getAccuracy: run } = require('../services/forecastAccuracyService');
    return success(res, await run(params));
  } catch (err) { console.error('forecastAlert getAccuracy error:', err); return error(res, '获取预测准确率失败'); }
}

/**
 * GET /forecast/backtest  离线回放回测结果（v10）。
 * 全量范围：全部序列 + 全体汇总 + 先验权重灵敏度；部门用户：只给本部门序列（scope 前缀 dept|<id>|），
 * 公司级与他部门一律不下发（失败关闭：无部门的非全量账号拿到空结果）。
 */
function filterBacktestForScope(run, req) {
  const all = hasAllScope(req);
  const prefix = !all && req.user?.dept_id ? `dept|${req.user.dept_id}|` : null;
  const keep = (key) => all || (prefix && String(key).startsWith(prefix));
  const series = Object.fromEntries(Object.entries(run?.summary?.series || {}).filter(([k]) => keep(k)));
  return {
    run_date: run?.run_date || null,
    model_version: run?.model_version || null,
    computed_at: run?.computed_at || null,
    window: run?.window || null,
    eligible_quarters: run?.eligible_quarters || [],
    prior_target_weight: run?.prior_target_weight ?? null,
    prior_weight_sweep: all ? (run?.prior_weight_sweep || null) : null,
    summary: { series, pooled: all ? (run?.summary?.pooled || null) : null, by_bucket: all ? (run?.summary?.by_bucket || []) : [] },
    switch_jumps: (run?.switch_jumps || []).filter((j) => keep(j.key)),
  };
}

async function getBacktest(req, res) {
  try {
    if (!hasAllScope(req) && !req.user?.dept_id) return success(res, filterBacktestForScope(null, req));
    const run = await require('../services/forecastBacktestService').getLatestRun();
    return success(res, filterBacktestForScope(run, req));
  } catch (err) { console.error('forecastAlert getBacktest error:', err); return error(res, '获取预测回测失败'); }
}

/** POST /forecast/backtest/run（admin）立即重跑回放并落库 */
async function runBacktestNow(req, res) {
  try {
    const svc = require('../services/forecastBacktestService');
    svc.resetCache();
    await svc.runAndPersist();
    const run = await svc.getLatestRun();
    return success(res, filterBacktestForScope(run, req));
  } catch (err) { console.error('forecastAlert runBacktestNow error:', err); return error(res, '重跑预测回测失败'); }
}

/* ---------------- 快照 ---------------- */
/** GET /forecast/snapshots?indicator=&scope_type=&scope_id=&days=30 历史快照（趋势/较上周） */
async function getSnapshots(req, res) {
  try {
    const { indicator, scope_type, scope_id, days } = req.query || {};
    const range = Math.min(Math.max(parseInt(days, 10) || 30, 1), 180);
    // 起始日必须按业务时区算（2026-09-02 审计，低危）：原写法是
    // `new Date(Date.now() - range*86400000).toISOString()` —— toISOString 是 UTC，
    // 东八区早 8 点前会整体前移一天，「近 30 天」实际取到 31 天，
    // 而 snapshot_date 是按业务时区写入的日期字符串，两边口径不同即错位。
    const since = addDays(todayString(), -range);
    const where = { snapshot_date: { [Op.gte]: since } };

    if (hasAllScope(req)) {
      if (scope_type) where.scope_type = String(scope_type);
      if (scope_id !== undefined && scope_id !== '') where.scope_id = Number(scope_id) || 0;
    } else if (req.user?.dept_id) {
      // 部门用户固定收窄到本部门，忽略传参（防越权探测公司级/他部门快照）
      where.scope_type = 'dept';
      where.scope_id = req.user.dept_id;
    } else {
      return success(res, []);
    }
    if (indicator) where.indicator = String(indicator);

    const rows = await ForecastSnapshot.findAll({
      where,
      // model_version 必须下发：前端拿这份数据自己算「较上周」，跨口径的两份快照直接相减
      // 会印出一个纯属口径切换的假跌（实测 v3 比 v1 会显示 −21.4%）。
      // 服务端的 digest 出口已有 versionMismatch 护栏，前端出口不能没有判据。
      // actual_completed_sum / current_target 是「数据修订」的判据（迁移 012）：
      // 前端算「较上周」时，两份快照之间已完成季度实际或目标发生变化，说明变的是
      // 历史数据本身而不是预测——8/26 那次改了 Q1/Q2 实际，全年 P50 跳 +20.4%，
      // 其中 19.7 个点纯属修订。缺了这两列前端只能把它当业务改善印出去。
      attributes: ['snapshot_date', 'scope_type', 'scope_id', 'indicator', 'unit', 'p50_quarter', 'p50_year', 'prob_quarter', 'prob_year', 'gap_year', 'confidence', 'model_version', 'actual_completed_sum', 'current_target'],
      order: [['snapshot_date', 'ASC']],
      raw: true,
    });
    // 同代可比的版本清单随行下发：前端算「较上周」时也要按世代判，不能严格相等——
    // v7→v8 只改公式不改口径，严格比较会让前端整整 7 天印「不可比」，
    // 而同一天服务端的告警与周报（comparableVersions 护栏）却照常对比。两个出口不能各说各话。
    const gen = comparableVersions(MODEL_VERSION);
    return success(res, rows.map((r) => ({ ...r, comparable_versions: gen })));
  } catch (err) { console.error('forecastAlert getSnapshots error:', err); return error(res, '获取预测快照失败'); }
}

module.exports = { getRules, upsertRule, deleteRule, getAlerts, ackAlert, checkNow, sendDigestNow, getSnapshots, getAccuracy, getBacktest, runBacktestNow, _internal: { filterBacktestForScope } };
