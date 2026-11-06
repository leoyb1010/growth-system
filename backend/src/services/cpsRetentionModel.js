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
 *   A. 退款口径：月留存 ≈ 1 − (续费退款 + **归属于续费的**售后退款) / 续费单
 *      —— 售后退款必须计入，但**不能整笔挂在续费上**（见下）。
 *   B. 池子实测：新签已停的窗口内，续费单量的实际周环比年化
 *      —— 新签为 0 时池子的自然衰减就是留存率本身，这是最直接的观测。
 *
 * ── 2026-09-03 审计修正：分母偏差 ──
 * 旧实现把 after_sale_refund 整笔除以 renewal_count。但售后退款同时来自新签与续费
 * （cpsCalcService 亲验：actual_count = 新签 + 续费 − 售后退款，分母就是两者之和，
 *  attachRates 里 after_sale_refund_rate 也是按 新签+续费 算的）。后果：
 *   · 新签越多的月份，被误记到续费头上的售后退款越多 → 留存被系统性低估；
 *   · 2026 年 8 月新签归零后，这份"污染"随之消失，留存于是**自动变好** 0.69 → 0.75。
 *     一个会因为生意变差而变好的指标，比没有指标更危险。
 * 修正：按窗口内「新签单 : 续费单」的毛额占比把售后退款拆开，只把续费那一半算作流失。
 * 修正后 5–8 月的估计变成 0.778 / 0.769 / 0.756 / 0.759 —— 跨新签塌方保持稳定，
 * 这正是一个合格的留存估计量该有的样子。
 *
 * 诚实规则：数据不足以判定时返回 null（调用方回退为不衰减，并在输出里标注
 * retention_source='unknown'），绝不拿一个拍脑袋的默认值冒充测量值。
 * 同一条规则也适用于"算出来但不可信"：样本量不足或结果落到合理区间之外，
 * 一律 null —— 旧实现把它夹到 0.5 再返回，等于把"我不知道"包装成"我测到 50%"。
 */

const { Op } = require('sequelize');
const { CpsDailyMetric } = require('../models');

const MIN_DAYS = 28;              // 少于四周不足以判定留存
const MIN_RENEWAL_SAMPLE = 1000;  // 续费单少于 1000 的样本（典型是产品级切片）不足以判定
const NEWSIGN_STOPPED_RATIO = 0.05; // 新签量低于历史均值的 5% 视作"已停"
function parseIds(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map(Number).filter(Boolean);
  return String(value).split(',').map(Number).filter(Boolean);
}

const RETENTION_FLOOR = 0.5;      // 低于此值多半是数据异常 → 返回 null，不再夹到边界冒充测量值
const RETENTION_CEIL = 1.0;       // 不允许 >1（池子不会自己变大）→ 同样返回 null，不夹逼

/**
 * 从退款口径推月留存率。
 *
 * 售后退款按窗口内「新签单 : 续费单」占比分摊：分摊到新签的那部分是首单退货，
 * 与"存量用户下个月还扣不扣得动"无关，不该进流失分子。
 * 行里没有 new_sign_count（老调用方/纯续费切片）时新签占比为 0，退化为旧口径，
 * 但那种情况下旧口径本来就是对的。
 *
 * @returns {number|null} 月留存率，如 0.88 表示每月保留 88%；不可判定时 null
 */
function retentionFromRefunds(rows) {
  let renewal = 0, newSign = 0, renewalRefund = 0, afterSale = 0;
  for (const r of rows) {
    renewal += Number(r.renewal_count) || 0;
    newSign += Number(r.new_sign_count) || 0;
    renewalRefund += Number(r.renewal_refund_count) || 0;
    afterSale += Number(r.after_sale_refund_count) || 0;
  }
  if (renewal <= 0) return null;
  // 样本量守卫：产品级切片常常只有几十单续费，churn 抖到 >1 后被旧代码夹成 0.5，
  // 再被当成"实测留存"喂进预测。样本不足就说不知道。
  if (renewal < MIN_RENEWAL_SAMPLE) return null;
  const base = newSign + renewal;
  const renewalShare = base > 0 ? renewal / base : 1;
  const lost = renewalRefund + afterSale * renewalShare;
  const monthlyChurn = lost / renewal;   // 每期扣费中流失的比例 ≈ 月流失
  if (!Number.isFinite(monthlyChurn)) return null;
  const value = 1 - monthlyChurn;
  // 落到合理区间之外 = 口径异常（负流失 / 流失 >50%），返回 null 交给上层标 unknown
  if (!(value > RETENTION_FLOOR) || value > RETENTION_CEIL) {
    return null;   // >1 = 负流失（退款为负数/口径错），和 <FLOOR 一样不可信，交给上层标 unknown
  }
  return value;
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
  // 与退款口径同一条诚实规则：低于合理下界说明观测被别的东西污染了（多半是补录或口径变更），
  // 返回 null 让上层标 unknown，而不是夹到 0.5 冒充测量值。
  if (monthly <= RETENTION_FLOOR) return null;
  // >1 同样是 null（2026-09-04）：池子不会自己变大，续费单在「新签已停」的窗口里还在涨，
  // 只能是补录 / 口径变更 / 窗口没选对。旧代码把它夹到 1.0，等于把「我不知道」包装成
  // 「测到零流失」——退款口径那边 >1 早就返回 null 了，两路规则要一致。
  if (monthly > RETENTION_CEIL) return null;
  return monthly;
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
  // 调用方有两种：队列模型传已解析的数组，日预测服务把前端拼的逗号字符串（'1,2'）原样传下来。
  // 字符串也有 .length，此前直接塞进 Op.in → Sequelize 拿它当数组 `value.map` 炸掉，
  // CPS 预测页一选渠道就 400（生产错误日志 11 次，2026-09-03 热修）。统一在这里归一成数组。
  const ch = parseIds(filters.channel_ids);
  const pr = parseIds(filters.product_ids);
  if (ch.length) where.channel_id = { [Op.in]: ch };
  if (pr.length) where.product_id = { [Op.in]: pr };

  const raw = await CpsDailyMetric.findAll({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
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

  // 口径透明化：把分摊比例摆出来，任何人都能一眼看出售后退款被怎么拆的
  const totals = rows.reduce((acc, r) => {
    acc.new_sign += Number(r.new_sign_count) || 0;
    acc.renewal += Number(r.renewal_count) || 0;
    acc.after_sale += Number(r.after_sale_refund_count) || 0;
    return acc;
  }, { new_sign: 0, renewal: 0, after_sale: 0 });
  const base = totals.new_sign + totals.renewal;

  return {
    monthly_retention: monthly == null ? null : Number(monthly.toFixed(4)),
    source,
    detail: {
      by_refund: byRefund == null ? null : Number(byRefund.toFixed(4)),
      by_pool_decay: byPool == null ? null : Number(byPool.toFixed(4)),
      days: rows.length,
      renewal_sample: totals.renewal,
      // 售后退款的归属拆分（2026-09-03 修正）：分母偏差就出在这里
      after_sale_split: {
        basis: 'gross_order_count',
        total: totals.after_sale,
        to_renewal: base > 0 ? Math.round(totals.after_sale * (totals.renewal / base)) : totals.after_sale,
        to_new_sign: base > 0 ? Math.round(totals.after_sale * (totals.new_sign / base)) : 0,
        renewal_share: base > 0 ? Number((totals.renewal / base).toFixed(4)) : 1,
      },
    },
  };
}

module.exports = {
  estimateRetention,
  _internal: {
    retentionFromRefunds, retentionFromPoolDecay,
    RETENTION_FLOOR, RETENTION_CEIL, MIN_RENEWAL_SAMPLE, MIN_DAYS,
  },
};
