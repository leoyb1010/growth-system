/**
 * CPS 异动哨兵 · 只读接口
 * 数据范围沿用既有 cps 收窄：渠道账号只看得到自己渠道的异动，与 cpsController 同一套机制。
 */
const sentinel = require('../services/cpsSentinelService');
const { success, error } = require('../utils/response');
const { yesterdayString } = require('../utils/businessDate');

/** 从 req.dataScope 推出允许的渠道 id 列表；null 表示不限（管理员/运营）。 */
function channelIdsOf(req) {
  const w = req.dataScope?.where;
  if (!w) return null;
  const v = w.channel_id;
  if (v == null) return null;
  if (Array.isArray(v)) return v.map(Number).filter(Boolean);
  if (typeof v === 'object') {
    // Sequelize 的 { [Op.in]: [...] } 形态：取其值数组
    const vals = Object.getOwnPropertySymbols(v).map((s) => v[s]).find(Array.isArray);
    if (vals) return vals.map(Number).filter(Boolean);
    return null;
  }
  return [Number(v)].filter(Boolean);
}

/** GET /api/cps/sentinel?date=YYYY-MM-DD */
async function getSentinel(req, res) {
  try {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? req.query.date : yesterdayString();
    const result = await sentinel.runSentinel(date, channelIdsOf(req));
    return success(res, { ...result, report_text: sentinel.formatReport(result) });
  } catch (err) {
    console.error('CPS 哨兵查询失败:', err);
    return error(res, '哨兵检测失败', 1, 500);
  }
}

module.exports = { getSentinel };
