/**
 * 客诉红线 · 只读接口
 * 红线是全局经营信息（哪条通道快触线、要不要提前干预），不按渠道收窄；
 * 但渠道账号不该看到别家贡献了多少客诉，所以贡献者列表对其抹除。
 */
const redline = require('../services/cpsRedlineService');
const { success, error } = require('../utils/response');
const { yesterdayString } = require('../utils/businessDate');

/** 只校格式不校合法性会放过 '2026-13-45'，后续 toISOString() 抛 RangeError → 500 而非 400 */
function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

async function getRedline(req, res) {
  // 红线阈值与对冲处置是内部经营信息，渠道账号一律不可见（同研究台）
  const a = req.access || {};
  if (a.cpsDataScopeType === 'cps_channel' || a.dataScopeType === 'cps_channel' || a.cpsCountOnly === true) {
    return error(res, '红线为内部经营数据，渠道账号无权访问', 403, 403);
  }
  if (req.query.date && !validDate(req.query.date)) {
    return error(res, '日期格式应为 YYYY-MM-DD 且必须是有效日期', 400, 400);
  }
  try {
    const date = validDate(req.query.date) ? req.query.date : yesterdayString();
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);
    const result = await redline.getRedlineStatus(date, days);
    return success(res, result);
  } catch (err) {
    console.error('客诉红线计算失败:', err);
    return error(res, '红线计算失败', 1, 500);
  }
}

module.exports = { getRedline };
