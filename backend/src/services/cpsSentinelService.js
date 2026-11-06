/**
 * CPS 连包投流 · 异动哨兵
 * ------------------------------------------------------------------
 * 与既有 cpsAlertService 的分工（两者并存，互不干扰）：
 *   · cpsAlertService：按管理员配置的「阈值规则」判定，回答「越线了吗」。
 *   · 本服务：无需配规则，用近 28 日自身基线判定「今天不对劲吗」，并自动下钻归因。
 *     连包投流的坏消息往往不是某天越线，而是连续多日的缓坡下滑 —— 人盯日报会漏，
 *     基线检测不会。（实例：2026-08 新签从 ~2400/日 单调衰减到 0，历时 19 天。）
 *
 * 判定方法：中位数 + MAD（绝对中位差）稳健 z 分数。
 *   不用均值/标准差：连包日数据尖峰厚尾（月初扣费日、活动日），均值会被少数极值拖走，
 *   标准差被撑大后再大的异动也测不出来。中位数与 MAD 对极值不敏感。
 *
 * 全程只读 cps_daily_metrics，不写任何业务表；哨兵结果不落库（每次实时算），
 * 因此可随时下线，删除本文件不影响任何既有能力。
 */
const { Op, fn, col } = require('sequelize');
const { CpsDailyMetric, CpsChannel, CpsProduct, CpsComplaint, CpsIntelFeed } = require('../models');
const redlineService = require('./cpsRedlineService');
const alertMemory = require('./alertMemoryService');

// 基线窗口：28 天覆盖 4 个完整周，抵消「周中高、周末低」的星期效应
const BASELINE_DAYS = 28;
// 稳健 z 分数触发线。3.5 是 MAD 法的常用阈值（对应正态下约 3 个标准差），
// 低于它会被日常波动淹没，高于它则连真异动也报不出来。
const Z_THRESHOLD = 3.5;
// 变化率下限：小基数上 z 分数容易虚高（基线 2 变成 6 也能是大 z），
// 叠加一个「至少变了 30%」的绝对条件，把噪音挡在外面。
const MIN_PCT_CHANGE = 30;
// 基线样本下限：不足这些天数不做判定，避免新渠道/新产品刚上线就被报异常
const MIN_SAMPLES = 10;
// 零离散基线（历史每天都是同一个数）下的绝对量级门槛：
// 变化小于它就不报，否则「常年 0 的指标出现 1」这种噪音会淹没真信号。
const ZERO_VAR_MIN_DELTA = 5;
// 断供判定：连续多少天没有任何回传即点名
const STALE_DAYS = 3;
// 持续偏离检测：长基线天数与「已偏离多久」的判定门槛。
// 为什么必须有这一层：28 日基线会把缓慢崩塌逐渐吸收成「新常态」——
// 实测 2026-08 新签从 2400/日 衰减到 0，哨兵在 8/3、8/10 都报了，到 8/19 却归零，
// 因为此时基线自己也接近 0 了。哨兵不能在情况最糟的时候闭嘴。
const LONG_BASELINE_DAYS = 90;
// 找「常态参照」时的回溯上限。必须比 LONG_BASELINE_DAYS 长得多：
// 事故拖过 90 天后，90 天窗口里全是崩塌值，中位数也好分位数也罢都救不回来，
// 只能往更早的历史里找那个"正常的样子"。180 天够覆盖任何该被处理掉的事故。
const REF_LOOKBACK_DAYS = 180;
const PERSIST_MIN_DAYS = 5;      // 连续偏离达到这么多天才报，避开短期波动
const PERSIST_RATIO = 0.4;       // 跌破长基线的 40%（或涨破 2.5 倍）即算偏离

/** 监测的指标：方向决定「变差」是哪一边 —— 签约续费掉了是坏事，退款投诉涨了是坏事。 */
const METRICS = [
  { key: 'new_sign_count', label: '新签', worse: 'down' },
  { key: 'renewal_count', label: '续费', worse: 'down' },
  { key: 'new_refund_count', label: '新签退款', worse: 'up' },
  { key: 'renewal_refund_count', label: '续费退款', worse: 'up' },
  { key: 'after_sale_refund_count', label: '售后退款', worse: 'up' },
  { key: 'new_terminate_count', label: '解约', worse: 'up' },
  { key: 'complaint_count', label: '客诉', worse: 'up' },
  // 金额级：只盯笔数会漏掉一整类事故 —— 笔数没动而单价被改、大单丢失、
  // 退款金额飙升（笔数相同但每笔更贵），账面上一点异常都看不出来。
  { key: 'new_sign_amount', label: '新签金额', worse: 'down', money: true },
  { key: 'renewal_amount', label: '续费金额', worse: 'down', money: true },
  { key: 'effective_amount', label: '有效 GMV', worse: 'down', money: true },
  { key: 'new_refund_amount', label: '新签退款金额', worse: 'up', money: true },
];

/** 金额按万元讲，笔数按原样讲 —— 推送里出现 292276.46 这种数字没人读得下去 */
const MONEY_KEYS = new Set(METRICS.filter((m) => m.money).map((m) => m.key));
function fmtMetric(key, v) {
  if (v == null) return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  if (!MONEY_KEYS.has(key)) return String(Math.round(n * 100) / 100);
  // 不满一万就按元讲：把 853 元写成「0.1 万」等于把这条告警的信息量抹平了
  if (Math.abs(n) < 10000) return `${Math.round(n).toLocaleString('zh-CN')} 元`;
  return `${(n / 10000).toFixed(1)} 万`;
}

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/** 分位数（线性插值）。找「常态参照」用 p75 而非中位数：
 *  崩塌一旦占满窗口的一半，中位数就被拖到崩塌水平，参照系跟着塌、检测器随即闭嘴。
 *  p75 只要还有四分之一的历史是正常的就站得住。 */
function quantile(arr, q) {
  if (!arr.length) return 0;
  const a = [...arr].sort((x, y) => x - y);
  const pos = (a.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return lo === hi ? a[lo] : a[lo] + (a[hi] - a[lo]) * (pos - lo);
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * 稳健 z 分数（Iglewicz-Hoaglin 修正 z）。
 *
 * MAD=0 不能直接判"无异常"：非负计数里只要**过半**天数取同一个值，MAD 就是 0，
 * 这在本业务里是常态而非例外 —— 实测杭州普推 112 天里 111 天新签为 0（med=0 → MAD=0），
 * 按老写法这个渠道的新签/退款/解约永远不会报警；固定包量结算的渠道
 * "过半天数数值完全相同"同样会踩到（构造 28 天里 15 天恰好 2000、今天 0 → 一声不吭）。
 * 所以 MAD=0 时退到平均绝对离差；再为 0（基线是常数）说明历史零离散，
 * 此时任何偏离在统计上都是前所未见的，交由调用方按绝对量级与变化率门槛决定报不报。
 */
function robustZ(value, baseline) {
  const med = median(baseline);
  const mad = median(baseline.map((v) => Math.abs(v - med)));
  if (mad > 0) return { z: (0.6745 * (value - med)) / mad, med, sigma: mad / 0.6745, degenerate: false };
  // 0.7979 = 半正态下平均绝对离差与标准差的换算系数
  const meanAD = baseline.length ? baseline.reduce((t, v) => t + Math.abs(v - med), 0) / baseline.length : 0;
  if (meanAD > 0) return { z: (value - med) / (meanAD / 0.7979), med, sigma: meanAD / 0.7979, degenerate: false };
  return { z: value === med ? 0 : Infinity * Math.sign(value - med), med, sigma: 0, degenerate: true };
}

function daysBetweenStr(a, b) {
  return Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);
}

function dateMinus(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/**
 * 取一段日期内的日指标行（含渠道/产品维度），按需过滤渠道。
 * @param {string} from YYYY-MM-DD 含
 * @param {string} to   YYYY-MM-DD 含
 */
async function loadRows(from, to, channelIds = null) {
  const where = { stat_date: { [Op.between]: [from, to] } };
  if (Array.isArray(channelIds) && channelIds.length) where.channel_id = { [Op.in]: channelIds };
  return CpsDailyMetric.findAll({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
    where,
    attributes: [
      'stat_date', 'channel_id', 'product_id',
      ...METRICS.map((m) => m.key),
    ],
    raw: true,
  });
}

/** 把行按 日期 聚合成 { date: {metric: sum} }，可选按维度分组 */
function aggregate(rows, dimKey = null) {
  const out = new Map();
  for (const r of rows) {
    const dim = dimKey ? String(r[dimKey] ?? '0') : '_all';
    const k = `${dim}|${r.stat_date}`;
    let bucket = out.get(k);
    if (!bucket) { bucket = { dim, date: r.stat_date }; METRICS.forEach((m) => { bucket[m.key] = 0; }); out.set(k, bucket); }
    for (const m of METRICS) bucket[m.key] += num(r[m.key]);
  }
  return [...out.values()];
}

/**
 * 对某一维度（整体 / 单渠道 / 单产品）跑一遍全部指标的基线检测。
 * @returns {Array} 该维度上的异动列表
 */
function detectOn(series, targetDate, scopeLabel) {
  const byDate = new Map(series.map((s) => [s.date, s]));
  const today = byDate.get(targetDate);
  if (!today) return [];
  const baselineDates = [];
  for (let i = 1; i <= BASELINE_DAYS; i++) {
    const d = dateMinus(targetDate, i);
    if (byDate.has(d)) baselineDates.push(d);
  }
  if (baselineDates.length < MIN_SAMPLES) return [];

  const found = [];
  for (const m of METRICS) {
    const value = num(today[m.key]);
    const baseline = baselineDates.map((d) => num(byDate.get(d)[m.key]));
    const { z, med, degenerate } = robustZ(value, baseline);
    if (degenerate) {
      // 基线零离散：统计量失效，改用绝对量级门槛，避免 0→1 这种噪音也报
      if (value === med || Math.abs(value - med) < ZERO_VAR_MIN_DELTA) continue;
    } else if (!Number.isFinite(z) || Math.abs(z) < Z_THRESHOLD) continue;
    const pct = med === 0 ? (value === 0 ? 0 : 100) : ((value - med) / Math.abs(med)) * 100;
    // 基线为 0 时 pct 恒为 100，不再叠加变化率门槛（否则等于没门槛）；
    // 基线非 0 时才用变化率过滤小基数上的虚高 z。
    if (med !== 0 && Math.abs(pct) < MIN_PCT_CHANGE) continue;
    const direction = value > med ? 'up' : 'down';
    found.push({
      scope: scopeLabel,
      metric: m.key,
      metric_label: m.label,
      value,
      baseline: Number(med.toFixed(2)),
      pct_change: Number(pct.toFixed(1)),
      // 零离散基线下 z 是 Infinity，落库/排序都不能用，折算成一个足够大的有限值
      z: Number.isFinite(z) ? Number(z.toFixed(2)) : (z > 0 ? 999 : -999),
      direction,
      is_bad: direction === m.worse,
    });
  }
  return found;
}

/** 情报生效日提前多少天开始提醒 */
const INTEL_LEAD_DAYS = 14;

/**
 * 情报生效倒计时 —— 这个业务里唯一能**提前**知道的硬时间点
 * ------------------------------------------------------------------
 * 通道政策、费率调整、准入变更都带一个生效日。生效那天再看已经晚了：
 * 换通道、改配比、提前备量都需要几天。所以生效日进入 14 天窗口就开始每天报，
 * 直到生效日当天为止（生效之后就不是「要准备」而是「已发生」，交给指标异动去抓）。
 *
 * 只报高/中影响：低影响的情报进倒计时会让这一栏很快变成背景噪音。
 */
async function detectUpcomingIntel(targetDate) {
  if (!CpsIntelFeed) return [];
  // 倒计时必须从**真实今天**起算，不是从数据日（targetDate 通常是昨天）。
  // 按数据日算会整体差一天：今天生效的说成「1 天后」、昨天已生效的还报「今日生效」，
  // 而这一段的意义恰恰是「还来得及准备几天」——差一天就是差一天的准备时间。
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
    .toISOString().slice(0, 10);
  const until = dateMinus(today, -INTEL_LEAD_DAYS);
  const rows = await CpsIntelFeed.findAll({
    where: {
      effective_date: { [Op.between]: [today, until] },
      impact_level: { [Op.in]: ['high', 'medium'] },
    },
    attributes: ['id', 'intel_type', 'title', 'effective_date', 'impact_level', 'pay_channel_id', 'channel_id'],
    order: [['effective_date', 'ASC']],
    raw: true,
  }).catch(() => []);
  const TYPE = { pay_policy: '通道政策', provider_news: '渠道舆情', industry: '行业动态', postmortem: '事件复盘' };
  return rows.map((r) => ({
    id: r.id,
    kind: 'intel_countdown',
    title: r.title,
    type_label: TYPE[r.intel_type] || r.intel_type,
    effective_date: r.effective_date,
    days_left: daysBetweenStr(today, r.effective_date),
    impact_level: r.impact_level,
    pay_channel_id: r.pay_channel_id,
    channel_id: r.channel_id,
  }));
}

/** 集中度漂移的报警门槛：份额变化达到这么多个百分点才算异常 */
const CONC_SHIFT_PP = 8;
const CONC_WINDOW_DAYS = 7;
const CONC_BASE_DAYS = 28;

/**
 * 集中度漂移 —— 「别家在塌」和「押注变重」的早期信号
 * ------------------------------------------------------------------
 * 为什么不做固定阈值：现在只有三个活跃渠道，top-1 天然就有 50%+ 的份额，
 * 设 60% 这类门槛不是长期不响就是长期常响，两种都等于没有。
 * 有信息量的是**变化**：某家的份额相对 28 天常态涨了 8 个百分点，
 * 要么是它真的在长，要么是别家在塌 —— 无论哪种都值得当天知道。
 *
 * 用有效金额（effective_amount）而不是笔数：份额是钱的份额，
 * 单价差三倍的两个渠道按笔数算出来的集中度是错的。
 */
function detectConcentration(rows, targetDate, nameMap) {
  const sumBy = (from, to) => {
    const m = new Map();
    let total = 0;
    for (const r of rows) {
      if (r.stat_date < from || r.stat_date > to) continue;
      const v = num(r.effective_amount);
      m.set(r.channel_id, (m.get(r.channel_id) || 0) + v);
      total += v;
    }
    return { m, total };
  };
  const cur = sumBy(dateMinus(targetDate, CONC_WINDOW_DAYS - 1), targetDate);
  const base = sumBy(dateMinus(targetDate, CONC_BASE_DAYS), dateMinus(targetDate, CONC_WINDOW_DAYS));
  // 两个窗口都要有钱才能比份额；否则份额是 0/0，报出来的百分点毫无意义
  if (cur.total <= 0 || base.total <= 0) return [];

  const out = [];
  for (const [id, v] of cur.m) {
    const curPct = (v / cur.total) * 100;
    const basePct = ((base.m.get(id) || 0) / base.total) * 100;
    const shift = curPct - basePct;
    if (Math.abs(shift) < CONC_SHIFT_PP) continue;
    out.push({
      kind: 'concentration',
      scope: nameMap.get(Number(id)) || `渠道#${id}`,
      channel_id: Number(id),
      metric: 'channel_share',
      metric_label: '渠道份额',
      value: Number(curPct.toFixed(1)),
      baseline: Number(basePct.toFixed(1)),
      shift_pp: Number(shift.toFixed(1)),
      direction: shift > 0 ? 'up' : 'down',
      // 份额上升不一定是好事（可能是别家塌了），下降也不一定是坏事。
      // 一律标为需要看一眼，但不预判好坏 —— 预判错了比不判更糟。
      is_bad: shift < 0,
      window_days: CONC_WINDOW_DAYS,
    });
  }
  return out.sort((a, b) => Math.abs(b.shift_pp) - Math.abs(a.shift_pp));
}

/**
 * 归因：某个整体异动，主要是谁贡献的。
 * 做法是把「今日与基线的差额」按维度拆开，排出贡献最大的几项。
 * 这一步是哨兵和普通告警的分水岭 —— 推送写「因」而不只写「数」，省掉人工下钻。
 */
function attribute(rowsToday, rowsBaseline, metricKey, dimKey, nameMap, direction = null) {
  const todayByDim = new Map();
  for (const r of rowsToday) {
    const d = String(r[dimKey] ?? '0');
    todayByDim.set(d, (todayByDim.get(d) || 0) + num(r[metricKey]));
  }
  // 基线：每个维度取其历史日均（用中位数更稳，但这里做贡献拆解用均值即可，且要与总差额自洽）
  const baseByDimDates = new Map();
  for (const r of rowsBaseline) {
    const d = String(r[dimKey] ?? '0');
    if (!baseByDimDates.has(d)) baseByDimDates.set(d, new Map());
    const dm = baseByDimDates.get(d);
    dm.set(r.stat_date, (dm.get(r.stat_date) || 0) + num(r[metricKey]));
  }
  // 基线窗口里所有出现过的日期。某维度在某天没有行 = 那天贡献 0，
  // 必须按 0 计入中位数；只在"它有上报的日子"上取中位数会让稀疏维度基线暴涨 ——
  // 实测某产品 29 天里只有 1 行（恰是尖峰日 3945），却被算成日均基线 1980
  // 并列为头号主因，占比 46%，纯噪音。
  const allBaseDates = new Set();
  for (const r of rowsBaseline) allBaseDates.add(r.stat_date);
  const baseDayCount = allBaseDates.size;

  const contrib = [];
  const dims = new Set([...todayByDim.keys(), ...baseByDimDates.keys()]);
  for (const d of dims) {
    const t = todayByDim.get(d) || 0;
    const dates = baseByDimDates.get(d);
    let base = 0;
    if (dates && baseDayCount) {
      const vals = [...allBaseDates].map((dt) => dates.get(dt) || 0);   // 缺行按 0
      base = median(vals);
    }
    const delta = t - base;
    if (delta === 0) continue;
    contrib.push({ dim: d, name: nameMap.get(Number(d)) || `#${d}`, today: t, baseline: Number(base.toFixed(1)), delta: Number(delta.toFixed(1)) });
  }
  // 同向判定要跟随异动本身的方向：detectOn 的方向来自"聚合序列的中位数"，
  // 而这里的 totalDelta 来自"各维度各自中位数之和"，维度上报稀疏时两者可以反号 ——
  // 结果就是简报写「新签 ↑199%」却把下跌的渠道列成主因。
  const totalDelta = contrib.reduce((s, c) => s + c.delta, 0);
  const wantUp = direction ? direction === 'up' : totalDelta > 0;
  const sameDir = contrib.filter((c) => (wantUp ? c.delta > 0 : c.delta < 0));
  sameDir.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  const denom = sameDir.reduce((s, c) => s + Math.abs(c.delta), 0) || 1;
  return sameDir.slice(0, 3).map((c) => ({ ...c, share_pct: Number(((Math.abs(c.delta) / denom) * 100).toFixed(0)) }));
}

/**
 * 数据断供检测：该来的数没来，本身就是异常。
 * 连包业务里渠道停传往往先于坏消息出现（出事了就不报了），比指标异动更早。
 */
async function detectStale(targetDate, channels) {
  // 不能只查最近十天：超过窗口的渠道会被当成"从未回传"，既丢了天数，
  // 也把「11 天没传」和「从来没开张」混为一谈。直接取各渠道的真实最后回传日。
  const rows = await CpsDailyMetric.findAll({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
    attributes: ['channel_id', [fn('MAX', col('stat_date')), 'last_date']],
    where: { stat_date: { [Op.lte]: targetDate } },
    group: ['channel_id'],
    raw: true,
  });
  const lastByCh = new Map(rows.map((r) => [r.channel_id, r.last_date]));

  const stale = [];      // 有过数据但停了 —— 运营异常，要报
  const neverActive = []; // 从来没有过数据 —— 配置问题，另算，且不参与"今日无异动"的判定
  for (const c of channels) {
    if (c.status !== 'active') continue;
    const last = lastByCh.get(c.id);
    if (!last) { neverActive.push({ channel_id: c.id, channel: c.name }); continue; }
    const days = Math.round((new Date(`${targetDate}T00:00:00Z`) - new Date(`${last}T00:00:00Z`)) / 86400000);
    if (days >= STALE_DAYS) stale.push({ channel_id: c.id, channel: c.name, last_date: last, days });
  }
  return { stale, neverActive };
}

/**
 * 字段级空白检测：某个关键字段在窗口内「一条非零都没有」，说明这个数根本没进系统。
 * 这不是波动异常，是数据源缺失 —— 对连包最要命的是客诉：它决定通道红线与冲量支出，
 * 却恰恰最容易缺（渠道自报未必知道全量，用户是向支付平台投诉的）。
 */
async function detectBlankFields(targetDate, days = 30) {
  const from = dateMinus(targetDate, days);
  const rows = await CpsDailyMetric.findAll({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
    where: { stat_date: { [Op.between]: [from, targetDate] } },
    attributes: METRICS.map((m) => m.key),
    raw: true,
  });
  if (!rows.length) return [];
  const blank = [];
  for (const m of METRICS) {
    // 客诉自 2026-08 起走独立的 cps_complaints 台账（红线按支付通道算，日指标表没有那个维度），
    // 不能再拿日指标表的 complaint_count 判空白，否则台账填得再全这里也一直报缺失。
    if (m.key === 'complaint_count') continue;
    const anyNonZero = rows.some((r) => num(r[m.key]) > 0);
    if (!anyNonZero) blank.push({ metric: m.key, metric_label: m.label, days, rows: rows.length });
  }
  // 客诉台账本身是否有数：没有则红线与冲量成本都算不出来，这是要点名的
  const cFrom = dateMinus(targetDate, days);
  const cCount = await CpsComplaint.count({ where: { stat_date: { [Op.between]: [cFrom, targetDate] } } });
  if (cCount === 0) blank.push({ metric: 'complaint_ledger', metric_label: '客诉台账', days, rows: 0 });
  return blank;
}

/**
 * 持续偏离检测：当前水平相对「长基线」已经连续偏离多少天。
 * 与 detectOn 的分工：detectOn 抓「今天突然不对」，本函数抓「已经不对很久了」。
 * 缓慢崩塌只有后者抓得住 —— 而连包投流最典型的坏消息恰恰是缓坡下滑。
 */
function detectPersistent(series, targetDate, scopeLabel = '整体') {
  const byDate = new Map(series.map((x) => [x.date, x]));
  const found = [];

  for (const m of METRICS) {
    // ① 先用"排除近期"的窗口拿一个临时基线，用它圈出偏离段
    const provisional = [];
    for (let i = PERSIST_MIN_DAYS + 1; i <= REF_LOOKBACK_DAYS; i++) {
      const d = dateMinus(targetDate, i);
      if (byDate.has(d)) provisional.push(num(byDate.get(d)[m.key]));
    }
    if (provisional.length < MIN_SAMPLES) continue;
    let refMed = quantile(provisional, 0.75);
    if (refMed <= 0) continue;

    // ② 从检测日往回数偏离段（缺数据的日子跳过，不算恢复正常）
    const streak = (medRef) => {
      const lowCut = medRef * PERSIST_RATIO;
      const highCut = medRef / PERSIST_RATIO;
      let dir = null, first = null, last = null, dataDays = 0;
      const vals = [];
      for (let i = 0; i < LONG_BASELINE_DAYS; i++) {
        const d = dateMinus(targetDate, i);
        const row = byDate.get(d);
        if (!row) continue;
        const v = num(row[m.key]);
        const cur = v < lowCut ? 'down' : v > highCut ? 'up' : null;
        if (!cur || (dir && cur !== dir)) break;
        dir = cur; dataDays++; vals.push(v);
        if (last === null) last = d;
        first = d;
      }
      return { dir, first, last, dataDays, vals };
    };

    let st = streak(refMed);
    if (!st.dir || st.dataDays < PERSIST_MIN_DAYS) continue;

    // ③ 关键一步：把偏离段本身从基线里剔掉再算一次。
    // 不这么做的话，事故拖久了偏离段会占满长窗口的一半以上，中位数被拖到偏离水平，
    // 检测器就此永久闭嘴 —— 实测本次事故最后一次报警在 2026-10-03，10-04 起静默，
    // 而新签仍是 0。这正是 28 日基线那个 bug 在 90 天尺度上的复现。
    const clean = [];
    for (let i = 1; i <= REF_LOOKBACK_DAYS; i++) {
      const d = dateMinus(targetDate, i);
      if (st.first && d >= st.first) continue;      // 跳过偏离段
      if (!byDate.has(d)) continue;
      clean.push(num(byDate.get(d)[m.key]));
      if (clean.length >= LONG_BASELINE_DAYS) break;
    }
    if (clean.length >= MIN_SAMPLES) {
      const cleanMed = median(clean);
      if (cleanMed > 0) { refMed = cleanMed; st = streak(refMed); }
    }
    if (!st.dir || st.dataDays < PERSIST_MIN_DAYS) continue;

    // ④ 天数按日历算：缺失日被跳过，只数"有数天"会把隔日上报的 20 天说成 10 天
    const calendarDays = st.first && st.last ? daysBetweenStr(st.first, st.last) + 1 : st.dataDays;
    // ⑤ "当前"必须是最近一个有数据的值，不是整段的中位数 ——
    //    单调衰减时中位数≈中点，实测简报写"当前 24"而当天实际是 0。
    const current = st.vals.length ? st.vals[0] : null;
    const streakMed = median(st.vals);

    found.push({
      scope: scopeLabel,
      kind: 'persistent',
      metric: m.key,
      metric_label: m.label,
      value: current,
      window_median: streakMed,
      baseline: Number(refMed.toFixed(1)),
      pct_change: Number((((current - refMed) / refMed) * 100).toFixed(1)),
      persist_days: calendarDays,
      persist_data_days: st.dataDays,
      since: st.first,
      direction: st.dir,
      is_bad: st.dir === m.worse,
    });
  }
  return found;
}

/**
 * 跑一次哨兵。纯只读、可重复执行、无副作用。
 * @param {string} targetDate 检测日 YYYY-MM-DD
 * @param {Array<number>|null} channelIds 数据范围收窄（渠道账号只看自己的）
 */
async function runSentinel(targetDate, channelIds = null) {
  // 传错形状（对象/字符串）不能静默当成「全部渠道」——那是把收窄条件丢掉
  if (channelIds != null && !Array.isArray(channelIds)) throw new TypeError('channelIds 需为数组或 null');
  const from = dateMinus(targetDate, BASELINE_DAYS);
  // 持续偏离要看更长的历史，单独取一份（同一张表，一次多读几十天，代价可忽略）。
  // 窗口必须取 REF_LOOKBACK_DAYS 而非 LONG_BASELINE_DAYS：detectPersistent 的
  // 「往 180 天前找常态参照」依赖这批数据，只取 90 天会让参照循环永远 miss，
  // 超过 90 天的持续偏离在被异常侵蚀的窗口里算不出常态、天天报「无异动」。
  const longFrom = dateMinus(targetDate, REF_LOOKBACK_DAYS);
  const [rowsLong, channels, products] = await Promise.all([
    loadRows(longFrom, targetDate, channelIds),
    CpsChannel.findAll({ attributes: ['id', 'name', 'status'], raw: true }),
    CpsProduct.findAll({ attributes: ['id', 'name'], raw: true }),
  ]);
  const rows = rowsLong.filter((r) => r.stat_date >= from);
  const chName = new Map(channels.map((c) => [c.id, c.name]));
  const prName = new Map(products.map((p) => [p.id, p.name]));

  // 范围标签：渠道账号看到的"整体"其实只是它自己的数据，标成"整体"会让人
  // 误以为是全公司口径。按实际数据范围命名。
  const scopedTo = Array.isArray(channelIds) && channelIds.length === 1
    ? (chName.get(channelIds[0]) || `渠道#${channelIds[0]}`)
    : (Array.isArray(channelIds) && channelIds.length ? '本范围合计' : '整体');

  const rowsToday = rows.filter((r) => r.stat_date === targetDate);
  const rowsBaseline = rows.filter((r) => r.stat_date !== targetDate);

  // 1) 整体异动 + 归因
  const overall = detectOn(aggregate(rows), targetDate, scopedTo);
  for (const f of overall) {
    f.by_channel = attribute(rowsToday, rowsBaseline, f.metric, 'channel_id', chName, f.direction);
    f.by_product = attribute(rowsToday, rowsBaseline, f.metric, 'product_id', prName, f.direction);
  }

  // 2) 单渠道异动（整体没动但个别渠道大动的情况，整体检测看不出来）
  // 范围内只有一个渠道时，逐渠道检测与上面的合计完全重复，跳过以免同一条异动报两遍
  const perChannel = [];
  const chSeries = (Array.isArray(channelIds) && channelIds.length === 1) ? [] : aggregate(rows, 'channel_id');
  const chIds = [...new Set(chSeries.map((s) => s.dim))];
  for (const id of chIds) {
    const series = chSeries.filter((s) => s.dim === id);
    const label = chName.get(Number(id)) || `渠道#${id}`;
    for (const f of detectOn(series, targetDate, label)) {
      f.channel_id = Number(id);
      perChannel.push(f);
    }
  }

  const [staleResult, blank, redline, upcomingIntel] = await Promise.all([
    detectStale(targetDate, channels.filter((c) => !channelIds || channelIds.includes(c.id))),
    detectBlankFields(targetDate),
    // 红线是全局经营信息，不随渠道范围收窄；算不出来（没配红线/没客诉数据）就给空
    redlineService.getRedlineStatus(targetDate).catch((e) => {
      console.error('红线计算失败(哨兵已忽略):', e.message); return null;
    }),
    detectUpcomingIntel(targetDate),
  ]);

  // 3) 持续偏离（缓慢崩塌）：与突发异动互补，两者都要
  const persistent = detectPersistent(aggregate(rowsLong), targetDate, scopedTo);
  // 逐渠道也要跑：单个渠道缓慢崩塌、别家在涨时，整体看不出来，
  // detectOn 又因基线漂移看不出来 —— 两个检测器会同时失明。
  if (!(Array.isArray(channelIds) && channelIds.length === 1)) {
    const chSeries90 = aggregate(rowsLong, 'channel_id');
    for (const id of [...new Set(chSeries90.map((x) => x.dim))]) {
      const one = chSeries90.filter((x) => x.dim === id);
      const label = chName.get(Number(id)) || `渠道#${id}`;
      for (const f of detectPersistent(one, targetDate, label)) {
        f.channel_id = Number(id);
        persistent.push(f);
      }
    }
  }

  // 4) 逐产品持续偏离：单个产品塌了、别的产品在跑时，整体与渠道级同时看不见。
  // 实测「新号-Echo学习会员-实用英语篇49.87」此前日均 4,219 元、近 7 天只剩 249 元，
  // 现有两级检测器一条都没报 —— 这就是加这一级的理由。
  // 但产品有二十几个，逐个报会把简报淹掉：**只报整体没报过的指标**，
  // 整体已经在报的（比如全线新签归零），产品级再报一遍纯属复读。
  const overallMetrics = new Set(persistent.filter((x) => x.scope === scopedTo).map((x) => x.metric));
  const prSeries90 = aggregate(rowsLong, 'product_id');
  for (const id of [...new Set(prSeries90.map((x) => x.dim))]) {
    const one = prSeries90.filter((x) => x.dim === id);
    const label = prName.get(Number(id)) || `产品#${id}`;
    for (const f of detectPersistent(one, targetDate, label)) {
      if (overallMetrics.has(f.metric)) continue;
      f.product_id = Number(id);
      f.dim_level = 'product';
      persistent.push(f);
    }
  }

  // 5) 集中度漂移：份额变了说明格局在动，与单指标异动是两回事
  const concentration = (Array.isArray(channelIds) && channelIds.length === 1)
    ? []
    : detectConcentration(rows, targetDate, chName);

  // 检测日一行数据都没有：这是最响的警报，不能因为"没数可比"就静默。
  // 区分两种情况：还没到回传时点（正常，昨天的数今天早上才传）vs 真的没人传。
  const { stale, neverActive } = staleResult;
  const noData = rowsToday.length === 0;

  const anomalies = [...overall, ...perChannel, ...persistent, ...concentration];
  // 坏消息优先，其次按偏离幅度
  // 排序键必须对两类异动都有定义：持续偏离没有 z，直接比 Math.abs(b.z) 会得 NaN，
  // V8 视 NaN 为"相等"→ 持续偏离原地留在数组末尾，而简报只发前 5 条
  // → 当天坏消息一多，19 天缓坡崩塌这条必然被挤掉，恰恰是最该报的那条。
  // 统一用「严重度」排序：持续偏离按偏离幅度折算，与 z 同量纲比较无意义，
  // 因此先按类型分层（持续偏离视同高严重度），再按幅度。
  const severity = (a) => {
    // 集中度是格局变化，与单指标异动不同量纲；放在突发之上、持续偏离之下，
    // 因为它通常是「别家塌了」的果而不是因，真正的因会以持续偏离的形式同时报出来。
    if (a.kind === 'concentration') return 500 + Math.abs(Number(a.shift_pp) || 0);
    if (a.kind === 'persistent') {
      // 排序不能被相对变化率主导。实测「echo49.7 续费退款 2 笔→43 笔」算出 +2050%，
      // 直接把「整体新签从 2194 归零」压到了后面 —— 小基数上的百分比会爆炸，
      // 而爆炸出来的数字和「影响有多大」几乎无关。所以三项合成：
      //   ① 相对变化封顶 200，掐掉小基数爆炸；
      //   ② 持续天数封顶 60，塌得久的更该看，但陈年旧账不能永远霸榜；
      //   ③ 绝对影响取对数，让「日均 2.8 万归零」压过「2 笔变 43 笔」，
      //      取对数是为了让笔数与金额两种量纲能放在同一把尺子上粗比。
      //   ④ 维度层级加成：整体 > 渠道 > 产品，影响面越大越优先。
      const rel = Math.min(200, Math.abs(Number(a.pct_change) || 0));
      const days = Math.min(60, Number(a.persist_days) || 0);
      const delta = Math.abs((Number(a.value) || 0) - (Number(a.baseline) || 0));
      const mag = delta > 1 ? Math.log10(delta) * 20 : 0;
      const level = a.dim_level === 'product' ? 0 : (a.channel_id ? 60 : 120);
      return 1000 + rel + days + mag + level;
    }
    return Math.abs(Number(a.z) || 0);
  };
  anomalies.sort((a, b) => (Number(b.is_bad) - Number(a.is_bad)) || (severity(b) - severity(a)));

  return {
    date: targetDate,
    baseline_days: BASELINE_DAYS,
    no_data: noData,
    last_data_date: rowsLong.reduce((mx, r) => (r.stat_date > mx ? r.stat_date : mx), ''),
    anomalies,
    stale_channels: stale,
    never_active_channels: neverActive,
    blank_fields: blank,
    redline,
    upcoming_intel: upcomingIntel,
    summary: {
      total: anomalies.length,
      bad: anomalies.filter((a) => a.is_bad).length,
      stale: stale.length,
      never_active: neverActive.length,
      blank: blank.length,
      no_data: noData,
      upcoming_intel: upcomingIntel.length,
      redline_over: redline?.summary?.over || 0,
      redline_near: redline?.summary?.near || 0,
    },
  };
}

/** 把哨兵结果写成人话，直接可发 POPO。无异常时返回一行，不刷屏。 */
/** 笔数与金额是同一件事的两个切片，推送里不该占两行 */
const METRIC_FAMILY = {
  new_sign_count: 'new_sign', new_sign_amount: 'new_sign',
  renewal_count: 'renewal', renewal_amount: 'renewal',
  new_refund_count: 'new_refund', new_refund_amount: 'new_refund',
};
const FAMILY_LABEL = { new_sign: '新签', renewal: '续费', new_refund: '新签退款' };

/**
 * 简报折叠 —— 让哨兵报「根因」而不是「切片」
 * ------------------------------------------------------------------
 * 检测器加到五级之后，同一件事会被切成很多条：新签归零这一件事，
 * 实测同时报出「整体笔数」「整体金额」「山东谷本金额」「深圳指尖金额」
 * 「杭州普推金额」「山东谷本笔数」「深圳指尖笔数」七条，把前八名占满，
 * 反而把「某个产品单独塌了 21 天」这条唯一的新发现挤出了简报。
 *
 * 两条折叠规则：
 *   ① 同一 scope 内，笔数与金额合成一行（金额更有信息量，笔数并进同一句）；
 *   ② 整体已经报了某个 family，各渠道就不再单独成行，折叠成整体那行的「涉及」——
 *      渠道明细在页面上随时可查，简报要的是「出了什么事」不是「谁都出了事」。
 * 产品级不折叠：它恰恰是另外几级检测器看不见的那一类，压掉就白做了。
 */
function foldAnomalies(list) {
  const keyOf = (a) => `${a.scope}|${METRIC_FAMILY[a.metric] || a.metric}`;
  const merged = new Map();
  for (const a of list) {
    const k = keyOf(a);
    const cur = merged.get(k);
    if (!cur) { merged.set(k, { ...a, _peers: [] }); continue; }
    // 同一 scope 同一 family：金额那条当主，笔数并进去
    if (MONEY_KEYS.has(a.metric) && !MONEY_KEYS.has(cur.metric)) {
      merged.set(k, { ...a, _peers: [...cur._peers, cur] });
    } else {
      cur._peers.push(a);
    }
  }

  const out = [...merged.values()];
  // 整体已报的 family，渠道级折叠进去
  const overallFams = new Set(out.filter((a) => !a.channel_id && a.dim_level !== 'product')
    .map((a) => METRIC_FAMILY[a.metric] || a.metric));
  const kept = [];
  const rolled = new Map();
  for (const a of out) {
    const fam = METRIC_FAMILY[a.metric] || a.metric;
    if (a.channel_id && a.dim_level !== 'product' && overallFams.has(fam)) {
      if (!rolled.has(fam)) rolled.set(fam, []);
      rolled.get(fam).push(a.scope);
      continue;
    }
    kept.push(a);
  }
  for (const a of kept) {
    const fam = METRIC_FAMILY[a.metric] || a.metric;
    if (!a.channel_id && a.dim_level !== 'product' && rolled.has(fam)) a._rolled = rolled.get(fam);
  }
  return kept;
}

/**
 * 按告警记忆拆分：近 7 个工作日以「新增」身份提醒过（或被静音）的条目只计入「持续中」。
 * 不传 known 时全部视为新增，行为与拆分前一致。
 */
function splitReport(result, known) {
  const folded = foldAnomalies(result.anomalies.filter((a) => a.is_bad));
  const stale = result.stale_channels || [];
  const blank = result.blank_fields || [];
  if (!known) return { folded, stale, blank, ongoing: [] };
  const a = alertMemory.splitByMemory(folded, alertMemory.sentinelFingerprint, known);
  const s = alertMemory.splitByMemory(stale, alertMemory.staleFingerprint, known);
  const b = alertMemory.splitByMemory(blank, alertMemory.blankFingerprint, known);
  const ongoing = [
    ...a.ongoing.map((x) => `${x.scope}${x.metric_label}`),
    ...s.ongoing.map((x) => `${x.channel}断供`),
    ...b.ongoing.map((x) => `${x.metric_label}空白`),
  ];
  return { folded: a.fresh, stale: s.fresh, blank: b.fresh, ongoing };
}

/** 本次结果的全部指纹与其中的新增指纹（写进站内通知，作为下次判定「已提醒」的依据）。 */
function reportFingerprints(result, known) {
  const all = [
    ...foldAnomalies(result.anomalies.filter((a) => a.is_bad)).map(alertMemory.sentinelFingerprint),
    ...(result.stale_channels || []).map(alertMemory.staleFingerprint),
    ...(result.blank_fields || []).map(alertMemory.blankFingerprint),
  ];
  return { fingerprints: all, new_fingerprints: known ? all.filter((fp) => !known.has(fp)) : all };
}

function ongoingLine(ongoing) {
  if (!ongoing.length) return '';
  const names = ongoing.slice(0, 4).join('、') + (ongoing.length > 4 ? ` 等` : '');
  return `持续中 ${ongoing.length} 项（近 ${alertMemory.RESURFACE_DAYS} 个工作日已提醒过）：${names}`;
}

function formatReport(result, { known = null } = {}) {
  const lines = [];
  const { date } = result;
  const redlineText = result.redline ? redlineService.formatRedline(result.redline) : '';

  if (result.no_data) {
    return `连包投流哨兵 · ${date}\n⚠ ${date} 全渠道零回传，无任何数据可检测。最后有数据的日期：${result.last_data_date || '无'}。\n（若尚未到当日回传时点属正常；否则请核查上报链路。）`;
  }
  const { folded, stale, blank, ongoing } = splitReport(result, known);
  // 「从未回传」的渠道是配置遗留（建了没启用），不该每天刷进推送 ——
  // 生产上「中文测试渠道」就是 active 且零数据，老写法让每一天的简报都带一行，
  // 且因为 stale 恒非空，「今日无异动」这条早退分支永远不可能触发。
  if (!folded.length && !stale.length && !blank.length && !redlineText && !(result.upcoming_intel || []).length) {
    return ongoing.length
      ? `连包投流哨兵 · ${date}\n今日无新增异动。${ongoingLine(ongoing)}`
      : `连包投流哨兵 · ${date}\n今日无异动。`;
  }
  lines.push(`连包投流哨兵 · ${date}`);
  // 红线放最前：它直接对应"要不要花钱对冲"，比指标涨跌更急
  if (redlineText) lines.push(redlineText);

  // 检测器从 2 个涨到 5 个后，只发前 5 条会把「逐产品塌陷」这类新发现整批挤掉 ——
  // 而它恰恰是另外几级检测器都看不见的那一类。放宽到 8 条，超出部分给个总数交代。
  const SHOW = 8;
  for (const a of folded.slice(0, SHOW)) {
    const arrow = a.direction === 'up' ? '↑' : '↓';
    const V = (v) => fmtMetric(a.metric, v);
    if (a.kind === 'concentration') {
      lines.push(`\n· ${a.scope}｜渠道份额 ${a.value}%（28 天常态 ${a.baseline}%，`
        + `${a.shift_pp > 0 ? '+' : ''}${a.shift_pp}pp）—— 份额变动通常是别家涨跌的镜像，请连同下方指标一起看`);
      continue;
    }
    if (a.kind === 'persistent') {
      const peer = (a._peers || []).find((x) => !MONEY_KEYS.has(x.metric));
      lines.push(`\n· ${a.scope}｜${a.metric_label} 持续${a.direction === 'down' ? '低于' : '高于'}常态 ${a.persist_days} 天`
        + `（自 ${a.since} 起；最新 ${V(a.value)}，常态基线 ${V(a.baseline)}，${arrow}${Math.abs(a.pct_change)}%）`
        + (peer ? `\n  同期${peer.metric_label} ${fmtMetric(peer.metric, peer.value)}，常态 ${fmtMetric(peer.metric, peer.baseline)}` : '')
        + (a._rolled ? `\n  涉及渠道：${a._rolled.join('、')}` : ''));
      continue;
    }
    lines.push(`\n· ${a.scope}｜${a.metric_label} ${arrow}${Math.abs(a.pct_change)}%（${V(a.value)}，基线 ${V(a.baseline)}）`);
    const top = (a.by_channel || []).slice(0, 2);
    if (top.length) {
      lines.push(`  主因：${top.map((t) => `${t.name} ${t.delta > 0 ? '+' : ''}${t.delta}（占 ${t.share_pct}%）`).join('；')}`);
    }
    const tp = (a.by_product || []).slice(0, 2);
    if (tp.length) lines.push(`  产品：${tp.map((t) => `${t.name} ${t.delta > 0 ? '+' : ''}${t.delta}`).join('；')}`);
  }

  if (folded.length > SHOW) {
    lines.push(`\n（另有 ${folded.length - SHOW} 条需关注的异动未列出，请到 CPS「投流研究 · 异动哨兵」查看全部）`);
  }

  const intel = result.upcoming_intel || [];
  if (intel.length) {
    lines.push('\n· 生效倒计时：');
    for (const it of intel.slice(0, 4)) {
      const d = it.days_left;
      const when = d <= 0 ? '今日生效' : `${d} 天后生效`;
      lines.push(`  [${it.type_label}${it.impact_level === 'high' ? '·高影响' : ''}] ${it.title} —— ${when}（${it.effective_date}）`);
    }
    if (intel.length > 4) lines.push(`  …另有 ${intel.length - 4} 条`);
  }

  if (stale.length) {
    lines.push(`\n· 数据断供：${stale.map((s) => `${s.channel}（最后回传 ${s.last_date}，已 ${s.days} 天）`).join('；')}`);
  }
  if (blank.length) {
    lines.push(`\n· 字段空白（近 ${blank[0].days} 天一条非零都没有）：${blank.map((b) => b.metric_label).join('、')}`);
    if (blank.some((b) => b.metric === 'complaint_ledger')) {
      lines.push('  客诉台账没有数据 → 红线距离与冲量成本都算不出来。请在 CPS「投流研究 · 客诉台账」录入。');
    }
  }
  if (ongoing.length) lines.push(`\n· ${ongoingLine(ongoing)}`);
  return lines.join('\n');
}

module.exports = {
  runSentinel,
  formatReport,
  splitReport,
  reportFingerprints,
  ongoingLine,
  _internal: { robustZ, median, quantile, detectOn, detectPersistent, detectConcentration, foldAnomalies, fmtMetric, attribute, aggregate, dateMinus, METRICS, Z_THRESHOLD, MIN_PCT_CHANGE, PERSIST_MIN_DAYS, PERSIST_RATIO },
};
