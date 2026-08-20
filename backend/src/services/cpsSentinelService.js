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
const { Op } = require('sequelize');
const { CpsDailyMetric, CpsChannel, CpsProduct, CpsComplaint } = require('../models');
const redlineService = require('./cpsRedlineService');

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
// 断供判定：连续多少天没有任何回传即点名
const STALE_DAYS = 3;
// 持续偏离检测：长基线天数与「已偏离多久」的判定门槛。
// 为什么必须有这一层：28 日基线会把缓慢崩塌逐渐吸收成「新常态」——
// 实测 2026-08 新签从 2400/日 衰减到 0，哨兵在 8/3、8/10 都报了，到 8/19 却归零，
// 因为此时基线自己也接近 0 了。哨兵不能在情况最糟的时候闭嘴。
const LONG_BASELINE_DAYS = 90;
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
];

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * 稳健 z 分数。MAD=0（基线完全不动，例如常年为 0）时不判定 —— 此时任何非零值
 * z 都是无穷大，会把「第一次有数」误报成异动。
 */
function robustZ(value, baseline) {
  const med = median(baseline);
  const mad = median(baseline.map((v) => Math.abs(v - med)));
  if (mad === 0) return { z: 0, med, mad };
  // 0.6745 = 正态分布下 MAD 与标准差的换算系数
  return { z: (0.6745 * (value - med)) / mad, med, mad };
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
  return CpsDailyMetric.findAll({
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
    const { z, med } = robustZ(value, baseline);
    if (!Number.isFinite(z) || Math.abs(z) < Z_THRESHOLD) continue;
    const pct = med === 0 ? (value === 0 ? 0 : 100) : ((value - med) / Math.abs(med)) * 100;
    if (Math.abs(pct) < MIN_PCT_CHANGE) continue;
    const direction = value > med ? 'up' : 'down';
    found.push({
      scope: scopeLabel,
      metric: m.key,
      metric_label: m.label,
      value,
      baseline: Number(med.toFixed(2)),
      pct_change: Number(pct.toFixed(1)),
      z: Number(z.toFixed(2)),
      direction,
      is_bad: direction === m.worse,
    });
  }
  return found;
}

/**
 * 归因：某个整体异动，主要是谁贡献的。
 * 做法是把「今日与基线的差额」按维度拆开，排出贡献最大的几项。
 * 这一步是哨兵和普通告警的分水岭 —— 推送写「因」而不只写「数」，省掉人工下钻。
 */
function attribute(rowsToday, rowsBaseline, metricKey, dimKey, nameMap) {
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
  const contrib = [];
  const dims = new Set([...todayByDim.keys(), ...baseByDimDates.keys()]);
  for (const d of dims) {
    const t = todayByDim.get(d) || 0;
    const dates = baseByDimDates.get(d);
    const base = dates ? median([...dates.values()]) : 0;
    const delta = t - base;
    if (delta === 0) continue;
    contrib.push({ dim: d, name: nameMap.get(Number(d)) || `#${d}`, today: t, baseline: Number(base.toFixed(1)), delta: Number(delta.toFixed(1)) });
  }
  const totalDelta = contrib.reduce((s, c) => s + c.delta, 0);
  // 只保留与总变化同向的贡献者（反向的是抵消项，列出来反而干扰判断）
  const sameDir = contrib.filter((c) => (totalDelta >= 0 ? c.delta > 0 : c.delta < 0));
  sameDir.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  const denom = sameDir.reduce((s, c) => s + Math.abs(c.delta), 0) || 1;
  return sameDir.slice(0, 3).map((c) => ({ ...c, share_pct: Number(((Math.abs(c.delta) / denom) * 100).toFixed(0)) }));
}

/**
 * 数据断供检测：该来的数没来，本身就是异常。
 * 连包业务里渠道停传往往先于坏消息出现（出事了就不报了），比指标异动更早。
 */
async function detectStale(targetDate, channels) {
  const from = dateMinus(targetDate, STALE_DAYS + 7);
  const rows = await CpsDailyMetric.findAll({
    where: { stat_date: { [Op.between]: [from, targetDate] } },
    attributes: ['channel_id', 'stat_date'],
    raw: true,
  });
  const lastByCh = new Map();
  for (const r of rows) {
    const prev = lastByCh.get(r.channel_id);
    if (!prev || r.stat_date > prev) lastByCh.set(r.channel_id, r.stat_date);
  }
  const stale = [];
  for (const c of channels) {
    if (c.status !== 'active') continue;
    const last = lastByCh.get(c.id);
    if (!last) { stale.push({ channel_id: c.id, channel: c.name, last_date: null, days: null }); continue; }
    const days = Math.round((new Date(`${targetDate}T00:00:00Z`) - new Date(`${last}T00:00:00Z`)) / 86400000);
    if (days >= STALE_DAYS) stale.push({ channel_id: c.id, channel: c.name, last_date: last, days });
  }
  return stale;
}

/**
 * 字段级空白检测：某个关键字段在窗口内「一条非零都没有」，说明这个数根本没进系统。
 * 这不是波动异常，是数据源缺失 —— 对连包最要命的是客诉：它决定通道红线与冲量支出，
 * 却恰恰最容易缺（渠道自报未必知道全量，用户是向支付平台投诉的）。
 */
async function detectBlankFields(targetDate, days = 30) {
  const from = dateMinus(targetDate, days);
  const rows = await CpsDailyMetric.findAll({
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
  const byDate = new Map(series.map((s) => [s.date, s]));
  // 长基线取「更早的一段」，不含近期，否则近期的低位会把基线自己拉低
  const longDates = [];
  for (let i = PERSIST_MIN_DAYS + 1; i <= LONG_BASELINE_DAYS; i++) {
    const d = dateMinus(targetDate, i);
    if (byDate.has(d)) longDates.push(d);
  }
  if (longDates.length < MIN_SAMPLES) return [];

  const found = [];
  for (const m of METRICS) {
    const longMed = median(longDates.map((d) => num(byDate.get(d)[m.key])));
    if (longMed <= 0) continue;   // 长期就是 0 的指标不判持续偏离
    const lowCut = longMed * PERSIST_RATIO;
    const highCut = longMed / PERSIST_RATIO;

    // 从检测日往回数，连续多少天处于偏离状态
    let days = 0, dir = null, recent = [];
    for (let i = 0; i < LONG_BASELINE_DAYS; i++) {
      const d = dateMinus(targetDate, i);
      const row = byDate.get(d);
      // 缺数据 ≠ 恢复正常。若在这里 break，全员停报当天连续计数会被清零，
      // 哨兵反而在最该报的时候闭嘴。跳过缺失日继续往回数，缺数据本身由
      // detectStale / no_data 单独点名。
      if (!row) continue;
      const v = num(row[m.key]);
      const isLow = v < lowCut, isHigh = v > highCut;
      const cur = isLow ? 'down' : isHigh ? 'up' : null;
      if (!cur) break;
      if (dir && cur !== dir) break;
      dir = cur; days++; recent.push(v);
    }
    if (days < PERSIST_MIN_DAYS) continue;
    const curMed = median(recent);
    found.push({
      scope: scopeLabel,
      kind: 'persistent',
      metric: m.key,
      metric_label: m.label,
      value: curMed,
      baseline: Number(longMed.toFixed(1)),
      pct_change: Number((((curMed - longMed) / longMed) * 100).toFixed(1)),
      persist_days: days,
      direction: dir,
      is_bad: dir === m.worse,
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
  const from = dateMinus(targetDate, BASELINE_DAYS);
  // 持续偏离要看更长的历史，单独取一份（同一张表，一次多读几十天，代价可忽略）
  const longFrom = dateMinus(targetDate, LONG_BASELINE_DAYS);
  const [rows90, channels, products] = await Promise.all([
    loadRows(longFrom, targetDate, channelIds),
    CpsChannel.findAll({ attributes: ['id', 'name', 'status'], raw: true }),
    CpsProduct.findAll({ attributes: ['id', 'name'], raw: true }),
  ]);
  const rows = rows90.filter((r) => r.stat_date >= from);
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
    f.by_channel = attribute(rowsToday, rowsBaseline, f.metric, 'channel_id', chName);
    f.by_product = attribute(rowsToday, rowsBaseline, f.metric, 'product_id', prName);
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

  const [stale, blank, redline] = await Promise.all([
    detectStale(targetDate, channels.filter((c) => !channelIds || channelIds.includes(c.id))),
    detectBlankFields(targetDate),
    // 红线是全局经营信息，不随渠道范围收窄；算不出来（没配红线/没客诉数据）就给空
    redlineService.getRedlineStatus(targetDate).catch((e) => {
      console.error('红线计算失败(哨兵已忽略):', e.message); return null;
    }),
  ]);

  // 3) 持续偏离（缓慢崩塌）：与突发异动互补，两者都要
  const persistent = detectPersistent(aggregate(rows90), targetDate, scopedTo);

  // 检测日一行数据都没有：这是最响的警报，不能因为"没数可比"就静默。
  // 区分两种情况：还没到回传时点（正常，昨天的数今天早上才传）vs 真的没人传。
  const noData = rowsToday.length === 0;

  const anomalies = [...overall, ...perChannel, ...persistent];
  // 坏消息优先，其次按偏离幅度
  anomalies.sort((a, b) => (Number(b.is_bad) - Number(a.is_bad)) || (Math.abs(b.z) - Math.abs(a.z)));

  return {
    date: targetDate,
    baseline_days: BASELINE_DAYS,
    no_data: noData,
    last_data_date: rows90.reduce((mx, r) => (r.stat_date > mx ? r.stat_date : mx), ''),
    anomalies,
    stale_channels: stale,
    blank_fields: blank,
    redline,
    summary: {
      total: anomalies.length,
      bad: anomalies.filter((a) => a.is_bad).length,
      stale: stale.length,
      blank: blank.length,
      no_data: noData,
      redline_over: redline?.summary?.over || 0,
      redline_near: redline?.summary?.near || 0,
    },
  };
}

/** 把哨兵结果写成人话，直接可发 POPO。无异常时返回一行，不刷屏。 */
function formatReport(result) {
  const lines = [];
  const { anomalies, stale_channels: stale, blank_fields: blank, date } = result;
  const bad = anomalies.filter((a) => a.is_bad);
  const redlineText = result.redline ? redlineService.formatRedline(result.redline) : '';

  if (result.no_data) {
    return `连包投流哨兵 · ${date}\n⚠ ${date} 全渠道零回传，无任何数据可检测。最后有数据的日期：${result.last_data_date || '无'}。\n（若尚未到当日回传时点属正常；否则请核查上报链路。）`;
  }
  if (!bad.length && !stale.length && !blank.length && !redlineText) {
    return `连包投流哨兵 · ${date}\n今日无异动。`;
  }
  lines.push(`连包投流哨兵 · ${date}`);
  // 红线放最前：它直接对应"要不要花钱对冲"，比指标涨跌更急
  if (redlineText) lines.push(redlineText);

  for (const a of bad.slice(0, 5)) {
    const arrow = a.direction === 'up' ? '↑' : '↓';
    if (a.kind === 'persistent') {
      lines.push(`\n· 持续偏离｜${a.metric_label} ${arrow}${Math.abs(a.pct_change)}% 已 ${a.persist_days} 天（当前 ${a.value}，90 日基线 ${a.baseline}）`);
      continue;
    }
    lines.push(`\n· ${a.scope}｜${a.metric_label} ${arrow}${Math.abs(a.pct_change)}%（${a.value}，基线 ${a.baseline}）`);
    const top = (a.by_channel || []).slice(0, 2);
    if (top.length) {
      lines.push(`  主因：${top.map((t) => `${t.name} ${t.delta > 0 ? '+' : ''}${t.delta}（占 ${t.share_pct}%）`).join('；')}`);
    }
    const tp = (a.by_product || []).slice(0, 2);
    if (tp.length) lines.push(`  产品：${tp.map((t) => `${t.name} ${t.delta > 0 ? '+' : ''}${t.delta}`).join('；')}`);
  }

  if (stale.length) {
    lines.push(`\n· 数据断供：${stale.map((s) => `${s.channel}（最后回传 ${s.last_date || '从未'}${s.days != null ? `，已 ${s.days} 天` : ''}）`).join('；')}`);
  }
  if (blank.length) {
    lines.push(`\n· 字段空白（近 ${blank[0].days} 天一条非零都没有）：${blank.map((b) => b.metric_label).join('、')}`);
    if (blank.some((b) => b.metric === 'complaint_ledger')) {
      lines.push('  客诉台账没有数据 → 红线距离与冲量成本都算不出来。请在 CPS「投流研究 · 客诉台账」录入。');
    }
  }
  return lines.join('\n');
}

module.exports = {
  runSentinel,
  formatReport,
  _internal: { robustZ, median, detectOn, detectPersistent, attribute, aggregate, dateMinus, METRICS, Z_THRESHOLD, MIN_PCT_CHANGE, PERSIST_MIN_DAYS, PERSIST_RATIO },
};
