const { Op, fn, col, literal } = require('sequelize');
const { AsoProduct, AsoKeyword, AsoDailyKeywordMetric, AsoProductBaselineMetric } = require('../models');
const { todayString, addDays } = require('../utils/businessDate');

function parseIds(value) {
  if (value === null || value === undefined || value === '') return [];
  // Number('abc') = NaN、NaN 是假值会被 filter(Boolean) 丢掉，所以脏参数不会进 where（不会出现 `product_id = NaN`）
  if (Array.isArray(value)) return value.map(Number).filter(Boolean);
  return String(value).split(',').map(Number).filter(Boolean);
}

/**
 * 到榜率一类的比值统一走这里：分母为 0 时返回 null 而不是 0。
 * 「一个词都没优化」和「优化了但一个都没到榜」是两回事，前者前端显示「—」，
 * 后者才该显示 0%；早期实现一律回 0，看板上会读成「本月到榜率 0%」这种假结论。
 */
function ratio(numerator, denominator) {
  if (!(Number(denominator) > 0)) return null;
  return Number((Number(numerator) / Number(denominator)).toFixed(4));
}

function rankDelta(current, compare) {
  if (current == null || compare == null) return null;
  const d = Number(compare) - Number(current);
  return d;
}

async function getKeywordObservations(date, productWhere) {
  if (!date) return new Map();
  const rows = await AsoDailyKeywordMetric.findAll({
    where: { stat_date: date, ...productWhere, deleted_at: null },
    include: [{ model: AsoKeyword, as: 'keyword', attributes: ['id', 'keyword'] }],
    attributes: ['keyword_id', 'current_rank'],
    raw: true,
    nest: true,
  });
  return new Map(rows.map(row => [Number(row.keyword_id), { name: row.keyword?.keyword || `关键词${row.keyword_id}`, rank: row.current_rank == null ? null : Number(row.current_rank) }]));
}

function diffKeywordNames(current, compare, limit = 12) {
  const result = [];
  current.forEach((name, id) => {
    if (!compare.has(id)) result.push(name);
  });
  return result.slice(0, limit);
}

async function getKeywordChanges(startDate, endDate, productWhere) {
  const empty = { new_t1: [], new_t3: [], lost_t1: [], lost_t3: [], has_data: false, partial: false, reason: '关键词排名观测不足，暂不判断到榜或掉榜' };
  if (!startDate || !endDate) return empty;
  const [start, end] = await Promise.all([
    getKeywordObservations(startDate, productWhere),
    getKeywordObservations(endDate, productWhere),
  ]);
  // A missing row/rank is unknown, not rank zero. Only two observed endpoints are comparable.
  const observed = row => row && row.rank !== null && Number.isFinite(row.rank) && row.rank >= 0;
  const common = [...start.keys()].filter(id => observed(start.get(id)) && observed(end.get(id)));
  if (!common.length) return { ...empty, reason: !end.size ? '所选结束日未录入关键词日报，暂不判断到榜或掉榜' : !start.size ? '对比起始日未录入关键词日报，暂不判断到榜或掉榜' : empty.reason };
  const tier = (rows, max) => new Map(common.filter(id => rows.get(id).rank > 0 && rows.get(id).rank <= max).map(id => [id, rows.get(id).name]));
  const startT1 = tier(start, 1), endT1 = tier(end, 1), startT3 = tier(start, 3), endT3 = tier(end, 3);
  const partial = common.length < new Set([...start.keys(), ...end.keys()]).size;
  return {
    has_data: true, partial,
    reason: partial ? '仅比较两端均有排名观测的关键词；缺失记录不计掉榜' : '',
    new_t1: diffKeywordNames(endT1, startT1),
    new_t3: diffKeywordNames(endT3, startT3),
    lost_t1: diffKeywordNames(startT1, endT1),
    lost_t3: diffKeywordNames(startT3, endT3),
  };
}

async function getDateMetrics(date, productWhere) {
  const metricWhere = { stat_date: date, ...productWhere, deleted_at: null };

  const agg = await AsoDailyKeywordMetric.findAll({
    where: metricWhere,
    attributes: [
      [fn('COUNT', fn('DISTINCT', col('keyword_id'))), 'optimized_keywords'],
      [fn('SUM', literal("CASE WHEN is_t1 THEN 1 ELSE 0 END")), 't1_keywords'],
      [fn('SUM', literal("CASE WHEN is_t3 THEN 1 ELSE 0 END")), 't3_keywords'],
      [fn('COALESCE', fn('SUM', col('today_volume')), 0), 'total_volume'],
      [fn('COALESCE', fn('SUM', col('cost_amount')), 0), 'total_cost'],
    ],
    raw: true,
  });

  const a = agg[0] || {};

  const baseline = await AsoProductBaselineMetric.findOne({
    where: { stat_date: date, ...productWhere },
    order: [['stat_date', 'DESC']],
    raw: true,
  });

  const optimizedKeywords = Number(a.optimized_keywords) || 0;
  const t1Keywords = Number(a.t1_keywords) || 0;
  const t3Keywords = Number(a.t3_keywords) || 0;

  return {
    optimized_keywords: optimizedKeywords,
    t1_keywords: t1Keywords,
    t3_keywords: t3Keywords,
    // 到榜率口径：到榜词数 / 当天优化关键词数（同一天同一个词只有一行，所以行数即词数）
    t1_rate: ratio(t1Keywords, optimizedKeywords),
    t3_rate: ratio(t3Keywords, optimizedKeywords),
    total_volume: Number(a.total_volume) || 0,
    total_cost: Number(a.total_cost) || 0,
    overall_rank: baseline?.overall_rank ?? null,
    category_rank: baseline?.category_rank ?? null,
    has_data: Number(a.optimized_keywords) > 0 || !!baseline,
    has_keyword_data: Number(a.optimized_keywords) > 0,
  };
}


/**
 * 排名档位分布：某一天每个关键词一票，按当前排名落到六档。
 * 用单日而不是窗口累计，否则同一个词会被数多次。
 */
async function getRankBuckets(statDate, productWhere) {
  if (!statDate) return null;
  const rows = await AsoDailyKeywordMetric.findAll({
    where: { ...productWhere, stat_date: statDate },
    attributes: ['keyword_id', 'current_rank'],
    raw: true,
  });
  if (!rows.length) return null;
  const b = { t1: 0, t2_3: 0, t4_10: 0, t11_30: 0, t31_100: 0, unranked: 0 };
  const seen = new Set();
  rows.forEach((r) => {
    if (seen.has(r.keyword_id)) return;
    seen.add(r.keyword_id);
    const rk = r.current_rank == null ? null : Number(r.current_rank);
    if (rk == null || !(rk > 0) || rk > 100) b.unranked += 1;
    else if (rk === 1) b.t1 += 1;
    else if (rk <= 3) b.t2_3 += 1;
    else if (rk <= 10) b.t4_10 += 1;
    else if (rk <= 30) b.t11_30 += 1;
    else b.t31_100 += 1;
  });
  return { date: statDate, total: seen.size, ...b };
}

/**
 * 当前自然月的首尾日（按业务时区）。
 * 必须走 businessDate 的 todayString()/addDays()，不能用裸 new Date()：
 * 生产机时区若是 UTC，北京时间每月 1 号 00:00~08:00 之间 new Date().getMonth() 还停在上个月，
 * 月度块会整整 8 小时展示上个月的数字。
 */
function currentMonthRange() {
  const today = todayString();                       // 'YYYY-MM-DD'（业务时区）
  const [year, month] = today.split('-').map(Number);
  const monthStart = `${year}-${String(month).padStart(2, '0')}-01`;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  // 下个月 1 号往前退一天 = 本月最后一天（不用手写大小月/闰年表）
  const monthEnd = addDays(`${nextYear}-${String(nextMonth).padStart(2, '0')}-01`, -1);
  return { month: monthStart.slice(0, 7), monthStart, monthEnd };
}

/**
 * 看板「月度维度」（2026-09-02 需求）。
 *
 * 口径固定为**当前自然月**，不跟随 query 里的 date / start_date：
 * 顶部日期选择器回答的是「选中那天怎么样」，月度块回答的是「这个月到现在累计怎么样」，
 * 两者混在一起会让用户以为选了 8 月就看到 8 月的月度数（那是另一个需求，届时再加参数）。
 * 返回体里带 month 字段就是为了让前端把「2026-09」写在标题上，避免歧义。
 *
 * new_keywords（本月新增词）口径：
 *   以「该 keyword_id 在 aso_daily_keyword_metrics 里最早的 stat_date」作为该词的首次出现日，
 *   首次出现日落在本月的才算本月新增。
 *   - 不用「本月出现过且上月没出现过」：词经常中断几天再回来，那是复投不是新增，会虚增；
 *   - 不用 aso_keywords.created_at：关键词字典常常提前批量建档，建档日和真正开始跑量的日子对不上。
 *   一条分组查询同时取 MIN(stat_date) 与「本月内是否曾经 T1/T3」，避免先查出词表再逐词查排名（N+1），
 *   也避免把几百上千个 id 塞进 IN 触发 SQLite 变量上限。
 *
 * new_kw_t3_count / new_kw_t1_count 用 MAX(CASE ...) 实现「本月内**曾经**到过榜」：
 *   词在月中冲到 T3 又掉出去，这个月的优化动作依然是有效的，按末日快照统计会把它算成没到榜。
 */
async function getMonthlySummary(productWhere = {}) {
  const { month, monthStart, monthEnd } = currentMonthRange();

  // monthStart / monthEnd 由服务端时钟推导，不含用户输入，字面量拼接无注入面
  const inMonth = `stat_date >= '${monthStart}' AND stat_date <= '${monthEnd}'`;

  const [newKeywordRows, aggRows] = await Promise.all([
    AsoDailyKeywordMetric.findAll({
      where: { ...productWhere },                     // 注意：不能按月份过滤，否则 MIN(stat_date) 只会是本月最早的一天
      attributes: [
        'keyword_id',
        [fn('MIN', col('stat_date')), 'first_date'],
        [fn('MAX', literal(`CASE WHEN ${inMonth} AND is_t3 THEN 1 ELSE 0 END`)), 'ever_t3'],
        [fn('MAX', literal(`CASE WHEN ${inMonth} AND is_t1 THEN 1 ELSE 0 END`)), 'ever_t1'],
      ],
      group: ['keyword_id'],
      // HAVING 里必须重写 MIN(stat_date)：Postgres 不允许在 HAVING 引用 SELECT 别名
      having: literal(`MIN(stat_date) >= '${monthStart}' AND MIN(stat_date) <= '${monthEnd}'`),
      raw: true,
    }),
    AsoDailyKeywordMetric.findAll({
      where: { ...productWhere, stat_date: { [Op.between]: [monthStart, monthEnd] } },
      attributes: [
        // 优化天数 = 本月内「有数据」的自然天数，没导日报的日子不占分母
        [fn('COUNT', fn('DISTINCT', col('stat_date'))), 'opt_days'],
        [fn('COALESCE', fn('SUM', col('today_volume')), 0), 'total_volume'],
      ],
      raw: true,
    }),
  ]);

  const newKeywords = newKeywordRows.length;
  const newKwT3 = newKeywordRows.filter(row => Number(row.ever_t3) > 0).length;
  const newKwT1 = newKeywordRows.filter(row => Number(row.ever_t1) > 0).length;

  const agg = aggRows[0] || {};
  const optDays = Number(agg.opt_days) || 0;
  const totalVolume = Number(agg.total_volume) || 0;

  return {
    month,
    month_start: monthStart,
    month_end: monthEnd,
    new_keywords: newKeywords,
    new_kw_t3_count: newKwT3,
    new_kw_t3_rate: ratio(newKwT3, newKeywords),
    new_kw_t1_count: newKwT1,
    new_kw_t1_rate: ratio(newKwT1, newKeywords),
    opt_days: optDays,
    total_volume: totalVolume,
    // 平均量级 = 总量级 / 优化天数；没有优化天数时是「无从平均」，回 null 让前端显示「—」
    avg_volume: optDays > 0 ? Number((totalVolume / optDays).toFixed(1)) : null,
  };
}

async function getDashboard(query = {}) {
  const { date, compare_date, start_date, end_date, product_ids, product_id } = query;
  // summary_only（审计 R4 P1-13）：周报只需要区间 summary / trend / keyword_changes，
  // 不需要「当前自然月」月度块、基线表与排名分布。跳过这些附带查询，返回结构保持兼容（跳过项为 null）。
  const summaryOnly = query.summary_only === true;

  const productWhere = {};
  // 兼容两种写法：历史前端传 product_ids（逗号分隔），新板块可能只传单个 product_id
  const prodIds = parseIds(product_ids !== undefined && product_ids !== null && product_ids !== '' ? product_ids : product_id);
  if (prodIds.length) productWhere.product_id = { [Op.in]: prodIds };

  // 月度块与上面的日期参数无关，两种模式都要返回（summary_only 除外）
  const monthly = summaryOnly ? null : await getMonthlySummary(productWhere);

  // 单日对比模式：今天 vs 昨天
  if (date && compare_date) {
    const selectedDate = String(date).slice(0, 10);
    const compareDate = String(compare_date).slice(0, 10);

    const [current, compare] = await Promise.all([
      getDateMetrics(selectedDate, productWhere),
      getDateMetrics(compareDate, productWhere),
    ]);

    const comparable = current.has_keyword_data && compare.has_keyword_data;
    const delta = {
      optimized_keywords: comparable ? current.optimized_keywords - compare.optimized_keywords : null,
      t1_keywords: comparable ? current.t1_keywords - compare.t1_keywords : null,
      t3_keywords: comparable ? current.t3_keywords - compare.t3_keywords : null,
      overall_rank: rankDelta(current.overall_rank, compare.overall_rank),
      category_rank: rankDelta(current.category_rank, compare.category_rank),
      total_volume: comparable ? current.total_volume - compare.total_volume : null,
      total_cost: comparable ? current.total_cost - compare.total_cost : null,
      // 率的差值：任一天分母为 0（无数据）时无从比较，回 null 而不是把 null 当 0 算出一个假涨幅
      t1_rate: current.t1_rate == null || compare.t1_rate == null ? null : Number((current.t1_rate - compare.t1_rate).toFixed(4)),
      t3_rate: current.t3_rate == null || compare.t3_rate == null ? null : Number((current.t3_rate - compare.t3_rate).toFixed(4)),
    };

    const rankBuckets = await getRankBuckets(selectedDate, productWhere);
    return {
      mode: 'compare',
      selected_date: selectedDate,
      compare_date: compareDate,
      current,
      compare,
      delta,
      monthly,                     // 月度维度（当前自然月），与 selected_date 无关
      rank_buckets: rankBuckets,   // 新增字段，纯增量
    };
  }

  // 兼容旧版区间聚合模式
  const dateWhere = {};
  if (start_date && end_date) {
    dateWhere.stat_date = { [Op.between]: [start_date, end_date] };
  }

  const metricWhere = { ...dateWhere, ...productWhere, deleted_at: null };

  const keywordAgg = await AsoDailyKeywordMetric.findAll({
    where: metricWhere,
    attributes: [
      [fn('COUNT', fn('DISTINCT', col('keyword_id'))), 'optimized_keywords'],
      [fn('COUNT', literal("DISTINCT CASE WHEN is_t3 THEN keyword_id END")), 't3_keywords'],
      [fn('COUNT', literal("DISTINCT CASE WHEN is_t1 THEN keyword_id END")), 't1_keywords'],
      [fn('COUNT', literal("DISTINCT CASE WHEN current_rank >= 1 AND current_rank <= 2 THEN keyword_id END")), 't1_2_keywords'],
      [fn('SUM', literal("CASE WHEN is_t3 THEN 1 ELSE 0 END")), 't3_rows'],
      [fn('SUM', literal("CASE WHEN is_t1 THEN 1 ELSE 0 END")), 't1_rows'],
      [fn('COALESCE', fn('SUM', col('today_volume')), 0), 'total_volume'],
      [fn('COALESCE', fn('SUM', col('cost_amount')), 0), 'total_cost'],
    ],
    raw: true,
  });

  const agg = keywordAgg[0] || {};
  const optimizedKeywords = Number(agg.optimized_keywords) || 0;
  const t3Rows = Number(agg.t3_rows) || 0;
  const t1Rows = Number(agg.t1_rows) || 0;
  const t3KeywordCount = Number(agg.t3_keywords) || 0;
  const t1KeywordCount = Number(agg.t1_keywords) || 0;
  const t1_2KeywordCount = Number(agg.t1_2_keywords) || 0;

  const summary = {
    optimized_keywords: optimizedKeywords,
    t3_keywords: t3KeywordCount,
    t3_rate: ratio(t3KeywordCount, optimizedKeywords),
    t1_keywords: t1KeywordCount,
    t1_rate: ratio(t1KeywordCount, optimizedKeywords),
    // t1_2_* 是历史字段（排名 1~2 档），与 T1 不同口径，保留不动免得旧页面读空
    t1_2_keywords: t1_2KeywordCount,
    t1_2_rate: ratio(t1_2KeywordCount, optimizedKeywords),
    total_volume: Number(agg.total_volume) || 0,
    total_cost: Number(agg.total_cost) || 0,
  };

  const baselineWhere = { ...productWhere };
  if (start_date && end_date) {
    baselineWhere.stat_date = { [Op.between]: [start_date, end_date] };
  }
  const baselines = summaryOnly ? [] : await AsoProductBaselineMetric.findAll({
    where: baselineWhere,
    order: [['stat_date', 'ASC']],
    raw: true,
  });

  const trendRows = await AsoDailyKeywordMetric.findAll({
    where: metricWhere,
    attributes: [
      'stat_date',
      [fn('COUNT', fn('DISTINCT', col('keyword_id'))), 'keyword_count'],
      [fn('SUM', literal("CASE WHEN is_t3 THEN 1 ELSE 0 END")), 't3_count'],
      [fn('SUM', literal("CASE WHEN is_t1 THEN 1 ELSE 0 END")), 't1_count'],
      [fn('COALESCE', fn('SUM', col('today_volume')), 0), 'volume'],
      [fn('AVG', col('current_rank')), 'avg_rank'],
    ],
    group: ['stat_date'],
    order: [['stat_date', 'ASC']],
    raw: true,
  });

  // 逐日到榜率同样按「当天的到榜词数 / 当天的优化词数」算，与顶部卡片同源，
  // 卡片上的迷你走势线直接读这几列（没有的日子回 null，前端整列缺数就留白不画平线）
  const trend = trendRows.map((row) => {
    const dayKeywords = Number(row.keyword_count) || 0;
    const t1Count = Number(row.t1_count) || 0;
    const t3Count = Number(row.t3_count) || 0;
    return {
      date: row.stat_date,
      has_keyword_data: dayKeywords > 0,
      optimized_keywords: dayKeywords,
      t3_keywords: t3Count,
      t3_rate: ratio(t3Count, dayKeywords),
      t1_keywords: t1Count,
      t1_rate: ratio(t1Count, dayKeywords),
      total_volume: Number(row.volume) || 0,
      avg_rank: row.avg_rank ? Number(Number(row.avg_rank).toFixed(1)) : null,
    };
  });

  const keywordChanges = await getKeywordChanges(start_date, end_date, productWhere);

  const lastDay = trendRows.length ? trendRows[trendRows.length - 1].stat_date : null;
  const rankBuckets = summaryOnly ? null : await getRankBuckets(lastDay, metricWhere);

  return {
    mode: 'range',
    start_date: start_date || null,
    end_date: end_date || null,
    summary,
    baseline: baselines,
    trend,
    keyword_changes: keywordChanges,
    monthly,                     // 月度维度（当前自然月），与 start_date/end_date 无关
    rank_buckets: rankBuckets,   // 新增字段，纯增量
  };
}

module.exports = { getDashboard, _internal: { ratio, currentMonthRange, getMonthlySummary, parseIds } };
