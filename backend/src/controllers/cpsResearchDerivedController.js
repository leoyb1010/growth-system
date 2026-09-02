/**
 * 研究台派生视图 · 只读接口
 * 数据全部来自现有 cps_daily_metrics，不需要任何新表。渠道账号不可访问（同研究台）。
 */
const derived = require('../services/cpsResearchDerivedService');
const { success, error } = require('../utils/response');
const { _internal: researchInternal } = require('./cpsResearchController');
const { canSeeCpsSensitive, maskMetricSensitive } = require('../utils/cpsAccess');
// 业务时区（默认 Asia/Shanghai）。原本用 new Date().toISOString() 取默认日期，
// 那是 UTC：早 8 点前打开研究台会默认查到「昨天」，用户以为今天的数据丢了（2026-09-02 审计，低危）。
const { todayString } = require('../utils/businessDate');

function denyChannel(req, res) {
  const a = req.access || {};
  if (a.cpsDataScopeType === 'cps_channel' || a.dataScopeType === 'cps_channel' || a.cpsCountOnly === true) {
    error(res, '研究台为内部分析数据，渠道账号无权访问', 403, 403);
    return true;
  }
  return false;
}

function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * 默认窗口：近 30 天。
 * 「今天」必须按业务时区算（todayString），不能用 UTC —— UTC 在东八区早 8 点前是昨天。
 * 起点仍用 UTC 日期做纯天数加减：入参已是 YYYY-MM-DD 字面量，不含时刻，不存在时区偏移。
 */
function range(req) {
  const to = validDate(req.query.to) ? req.query.to : todayString();
  if (validDate(req.query.from)) return { from: req.query.from, to };
  const d = new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 29);
  return { from: d.toISOString().slice(0, 10), to };
}

async function flowDaily(req, res) {
  if (denyChannel(req, res)) return;
  try {
    const { from, to } = range(req);
    // NaN 守卫（审计 M-6）：channel_id='abc' 时 Number 得 NaN，进 where 后
    // SQLite 报 `no such column: NaN` → 500。传了就必须是正整数，否则明确 400。
    let channelId = null;
    if (req.query.channel_id !== undefined && req.query.channel_id !== '') {
      channelId = researchInternal.toPositiveInt(req.query.channel_id);
      if (channelId === null) return error(res, 'channel_id 必须是正整数', 400, 400);
    }
    const data = await derived.getFlowDailyMerged({
      from, to, channelId,
      // 负数 / 非数字的 pageSize 同样不能原样进 limit
      limit: researchInternal.clampPageSize(req.query.pageSize, 500, 2000),
    });
    return success(res, maskMetricSensitive(data, canSeeCpsSensitive(req)));
  } catch (err) { console.error('派生投流日表失败:', err); return error(res, '加载失败', 1, 500); }
}

async function scorecard(req, res) {
  if (denyChannel(req, res)) return;
  try {
    const { from, to } = range(req);
    return success(res, maskMetricSensitive(await derived.getProviderScorecard({ from, to }), canSeeCpsSensitive(req)));
  } catch (err) { console.error('渠道记分卡失败:', err); return error(res, '加载失败', 1, 500); }
}

async function renewalOverview(req, res) {
  if (denyChannel(req, res)) return;
  try {
    // 默认「今天」按业务时区取（同 range()），UTC 会在早 8 点前把窗口整体往前挪一天
    const to = validDate(req.query.to) ? req.query.to : todayString();
    const d = new Date(`${to}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 11);
    const from = validDate(req.query.from) ? req.query.from : d.toISOString().slice(0, 10);
    return success(res, await derived.getRenewalOverview({ from, to }));
  } catch (err) { console.error('续费概览失败:', err); return error(res, '加载失败', 1, 500); }
}

/**
 * GET /api/cps/research-view/economics
 * 留成经济学。留成比例与冲量成本属成本类敏感数据，只对管理员与指定负责人开放。
 */
async function economics(req, res) {
  if (denyChannel(req, res)) return;
  if (!researchInternal.canSeeSensitive(req)) {
    return error(res, '留成与成本数据仅管理员与指定负责人可见', 403, 403);
  }
  try {
    // 同上：默认「今天」按业务时区，不用 UTC
    const to = validDate(req.query.to) ? req.query.to : todayString();
    let from = req.query.from;
    if (!validDate(from)) {
      const d = new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 89);
      from = d.toISOString().slice(0, 10);
    }
    return success(res, await derived.getShareEconomics({
      from, to, defaultShare: researchInternal.DEFAULT_OUR_SHARE,
    }));
  } catch (err) { console.error('留成经济学失败:', err); return error(res, '加载失败', 1, 500); }
}

module.exports = {
  economics, flowDaily, scorecard, renewalOverview };
