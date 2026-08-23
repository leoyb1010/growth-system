/**
 * 研究台派生视图 · 只读接口
 * 数据全部来自现有 cps_daily_metrics，不需要任何新表。渠道账号不可访问（同研究台）。
 */
const derived = require('../services/cpsResearchDerivedService');
const { success, error } = require('../utils/response');
const { _internal: researchInternal } = require('./cpsResearchController');
const { canSeeCpsSensitive, maskMetricSensitive } = require('../utils/cpsAccess');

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

/** 默认窗口：近 30 天 */
function range(req) {
  const to = validDate(req.query.to) ? req.query.to : new Date().toISOString().slice(0, 10);
  if (validDate(req.query.from)) return { from: req.query.from, to };
  const d = new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 29);
  return { from: d.toISOString().slice(0, 10), to };
}

async function flowDaily(req, res) {
  if (denyChannel(req, res)) return;
  try {
    const { from, to } = range(req);
    const data = await derived.getFlowDailyMerged({
      from, to, channelId: req.query.channel_id || null,
      limit: Math.min(Number(req.query.pageSize) || 500, 2000),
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
    const to = validDate(req.query.to) ? req.query.to : new Date().toISOString().slice(0, 10);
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
    const to = validDate(req.query.to) ? req.query.to : new Date().toISOString().slice(0, 10);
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
