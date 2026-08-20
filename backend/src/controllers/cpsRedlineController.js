/**
 * 客诉红线 · 只读接口
 * 红线是全局经营信息（哪条通道快触线、要不要提前干预），不按渠道收窄；
 * 但渠道账号不该看到别家贡献了多少客诉，所以贡献者列表对其抹除。
 */
const redline = require('../services/cpsRedlineService');
const { success, error } = require('../utils/response');
const { yesterdayString } = require('../utils/businessDate');

async function getRedline(req, res) {
  try {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? req.query.date : yesterdayString();
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 90);
    const result = await redline.getRedlineStatus(date, days);
    const isChannel = req.access?.dataScopeType === 'cps_channel';
    if (isChannel) {
      result.channels = result.channels.map((c) => ({
        ...c,
        top_contributors: [],
        daily: (c.daily || []).map((d) => ({ ...d, by_channel: [] })),
      }));
    }
    return success(res, result);
  } catch (err) {
    console.error('客诉红线计算失败:', err);
    return error(res, '红线计算失败', 1, 500);
  }
}

module.exports = { getRedline };
