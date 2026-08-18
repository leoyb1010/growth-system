/**
 * CPS 续费池留存模型（预测的续费地板从「恒定」改为「存量池 × 数据推得的留存率」）
 * ------------------------------------------------------------------
 * 背景：连包投流的续费是「存量用户按月自动扣费」，它是一个有进有出的池子：
 *     池_t = 池_{t-1} × 月留存率 + 新签_{t-滞后}
 * 旧模型把续费当成恒定日均（衰减系数写死 1.0、只有一个手动旋钮），于是
 * 「新签停止」几乎不影响全年预测（实测 -0.2%）——因为新签当日实收只占 0.9%。
 * 但真实机制是：新签停止 → 池子不再补水 → 续费按留存率逐月萎缩。
 *
 * 本模块只做一件事：从历史数据推出【月留存率】，供投影时逐日衰减续费基准。
 *
 * 留存率怎么推（两路取更保守者，都失败则回退到"不衰减"并明确标注）：
 *   A. 退款口径：月留存 ≈ 1 − (续费退款 + 售后退款) / 续费单
 *      —— 售后退款必须计入。旧的 refund_rate 只算了新签退款+续费退款，
 *         把体量最大的售后退款（本周 13650 单）漏掉，低估近 8 倍。
 *   B. 池子实测：新签已停的窗口内，续费单量的实际周环比年化
 *      —— 新签为 0 时池子的自然衰减就是留存率本身，这是最直接的观测。
 *
 * 诚实规则：数据不足以判定时返回 null（调用方回退为不衰减，并在输出里标注
 * retention_source='unknown'），绝不拿一个拍脑袋的默认值冒充测量值。
 */

const { Op } = require('sequelize');
const { CpsDailyMetric } = require('../models');

const MIN_DAYS = 28;              // 少于四周不足以判定留存
const NEWSIGN_STOPPED_RATIO = 0.05; // 新签量低于历史均值的 5% 视作"已停"
const RETENTION_FLOOR = 0.5;      // 月留存不低于 50%（低于此值多半是数据异常）
const RETENTION_CEIL = 1.0;       // 不允许 >1（池子不会自己变大）

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/**
 * 从退款口径推月留存率。
 * @returns {number|null} 月留存率，如 0.88 表示每月保留 88%
 */
function retentionFromRefunds(rows) {
  let renewal = 0, lost = 0;
  for (const r of rows) {
    renewal += Number(r.renewal_count) || 0;
    lost += (Number(r.renewal_refund_count) || 0) + (Number(r.after_sale_refund_count) || 0);
  }
  if (renewal <= 0) return null;
  const monthlyChurn = lost / renewal;   // 每期扣费中流失的比例 ≈ 月流失
  if (!Number.isFinite(monthlyChurn)) return null;
  return clamp(1 - monthlyChurn, RETENTION_FLOOR, RETENTION_CEIL);
}

/**
 * 从"新签已停"的窗口里直接观测池子衰减。
 * 只有当窗口内新签确实接近 0 时才有效——有新签补水时观测到的是净变化，不是留存。
 * @returns {number|null}
 */
function retentionFromPoolDecay(rows) {
  if (rows.length < MIN_DAYS) return null;
  const avgNew = rows.reduce((s, r) => s + (Number(r.new_sign_count) || 0), 0) / rows.length;
  const histAvgNew = Math.max(avgNew, 1);
  // 取尾部窗口判断是否"已停"
  const tail = rows.slice(-14);
  const tailNew = tail.reduce((s, r) => s + (Number(r.new_sign_count) || 0), 0) / tail.length;
  if (tailNew > histAvgNew * NEWSIGN_STOPPED_RATIO) return null;  // 仍在补水，观测不到纯留存

  // 尾部窗口内续费单的首尾对比 → 日衰减 → 月留存
  const half = Math.floor(tail.length / 2);
  const first = tail.slice(0, half).reduce((s, r) => s + (Number(r.renewal_count) || 0), 0) / Math.max(half, 1);
  const last = tail.slice(half).reduce((s, r) => s + (Number(r.renewal_count) || 0), 0) / Math.max(tail.length - half, 1);
  if (!(first > 0) || !(last > 0)) return null;
  const days = tail.length / 2;
  const dailyRatio = Math.pow(last / first, 1 / days);
  const monthly = Math.pow(dailyRatio, 30);
  if (!Number.isFinite(monthly)) return null;
  return clamp(monthly, RETENTION_FLOOR, RETENTION_CEIL);
}

/**
 * 估算月留存率。
 * @param {object} filters  与 cpsForecastService 一致的渠道/产品过滤
 * @param {string} windowStart 'YYYY-MM-DD'
 * @param {string} asOf 'YYYY-MM-DD'
 * @returns {Promise<{monthly_retention:number|null, source:string, detail:object}>}
 */
async function estimateRetention(filters = {}, windowStart, asOf) {
  const where = { deleted_at: null, stat_date: { [Op.between]: [windowStart, asOf] } };
  if (filters.channel_ids?.length) where.channel_id = { [Op.in]: filters.channel_ids };
  if (filters.product_ids?.length) where.product_id = { [Op.in]: filters.product_ids };

  const raw = await CpsDailyMetric.findAll({
    where,
    attributes: ['stat_date', 'new_sign_count', 'renewal_count', 'renewal_refund_count', 'after_sale_refund_count'],
    raw: true,
  });
  if (!raw.length) return { monthly_retention: null, source: 'unknown', detail: { reason: '窗口内无数据' } };

  // 按日聚合（同日多渠道多产品）
  const byDay = new Map();
  for (const r of raw) {
    const d = String(r.stat_date);
    const acc = byDay.get(d) || { stat_date: d, new_sign_count: 0, renewal_count: 0, renewal_refund_count: 0, after_sale_refund_count: 0 };
    acc.new_sign_count += Number(r.new_sign_count) || 0;
    acc.renewal_count += Number(r.renewal_count) || 0;
    acc.renewal_refund_count += Number(r.renewal_refund_count) || 0;
    acc.after_sale_refund_count += Number(r.after_sale_refund_count) || 0;
    byDay.set(d, acc);
  }
  const rows = Array.from(byDay.values()).sort((a, b) => a.stat_date.localeCompare(b.stat_date));
  if (rows.length < MIN_DAYS) {
    return { monthly_retention: null, source: 'unknown', detail: { reason: `连续日数据不足 ${MIN_DAYS} 天`, days: rows.length } };
  }

  const byRefund = retentionFromRefunds(rows);
  const byPool = retentionFromPoolDecay(rows);

  // 两路都有则取更保守（更低）的；只有一路则用那一路
  let monthly = null, source = 'unknown';
  if (byRefund != null && byPool != null) {
    monthly = Math.min(byRefund, byPool);
    source = byRefund <= byPool ? 'refund' : 'pool_decay';
  } else if (byRefund != null) { monthly = byRefund; source = 'refund'; }
  else if (byPool != null) { monthly = byPool; source = 'pool_decay'; }

  return {
    monthly_retention: monthly == null ? null : Number(monthly.toFixed(4)),
    source,
    detail: {
      by_refund: byRefund == null ? null : Number(byRefund.toFixed(4)),
      by_pool_decay: byPool == null ? null : Number(byPool.toFixed(4)),
      days: rows.length,
    },
  };
}

module.exports = { estimateRetention, _internal: { retentionFromRefunds, retentionFromPoolDecay, RETENTION_FLOOR, RETENTION_CEIL } };
