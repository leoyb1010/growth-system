const { Op, fn, col, literal } = require('sequelize');
const { AsoProduct, AsoKeyword, AsoDailyKeywordMetric, AsoProductBaselineMetric } = require('../models');
const { todayString } = require('../utils/businessDate');

function parseIds(value) {
  if (value === null || value === undefined || value === '') return [];
  if (Array.isArray(value)) return value.map(Number).filter(Boolean);
  return String(value).split(',').map(Number).filter(Boolean);
}

function rankDelta(current, compare) {
  if (current == null || compare == null) return null;
  const d = Number(compare) - Number(current);
  return d;
}

async function getKeywordSet(date, productWhere, flag) {
  if (!date) return new Map();
  const rows = await AsoDailyKeywordMetric.findAll({
    where: { stat_date: date, ...productWhere, [flag]: true, deleted_at: null },
    include: [{ model: AsoKeyword, as: 'keyword', attributes: ['id', 'keyword'] }],
    attributes: ['keyword_id'],
    raw: true,
    nest: true,
  });
  return new Map(rows.map(row => [Number(row.keyword_id), row.keyword?.keyword || `关键词${row.keyword_id}`]));
}

function diffKeywordNames(current, compare, limit = 12) {
  const result = [];
  current.forEach((name, id) => {
    if (!compare.has(id)) result.push(name);
  });
  return result.slice(0, limit);
}

async function getKeywordChanges(startDate, endDate, productWhere) {
  if (!startDate || !endDate) return { new_t1: [], new_t3: [], lost_t1: [], lost_t3: [] };
  const [startT1, endT1, startT3, endT3] = await Promise.all([
    getKeywordSet(startDate, productWhere, 'is_t1'),
    getKeywordSet(endDate, productWhere, 'is_t1'),
    getKeywordSet(startDate, productWhere, 'is_t3'),
    getKeywordSet(endDate, productWhere, 'is_t3'),
  ]);
  return {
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

  return {
    optimized_keywords: Number(a.optimized_keywords) || 0,
    t1_keywords: Number(a.t1_keywords) || 0,
    t3_keywords: Number(a.t3_keywords) || 0,
    total_volume: Number(a.total_volume) || 0,
    total_cost: Number(a.total_cost) || 0,
    overall_rank: baseline?.overall_rank ?? null,
    category_rank: baseline?.category_rank ?? null,
    has_data: Number(a.optimized_keywords) > 0 || !!baseline,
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

async function getDashboard(query = {}) {
  const { date, compare_date, start_date, end_date, product_ids } = query;

  const productWhere = {};
  const prodIds = parseIds(product_ids);
  if (prodIds.length) productWhere.product_id = { [Op.in]: prodIds };

  // 单日对比模式：今天 vs 昨天
  if (date && compare_date) {
    const selectedDate = String(date).slice(0, 10);
    const compareDate = String(compare_date).slice(0, 10);

    const [current, compare] = await Promise.all([
      getDateMetrics(selectedDate, productWhere),
      getDateMetrics(compareDate, productWhere),
    ]);

    const delta = {
      optimized_keywords: current.optimized_keywords - compare.optimized_keywords,
      t1_keywords: current.t1_keywords - compare.t1_keywords,
      t3_keywords: current.t3_keywords - compare.t3_keywords,
      overall_rank: rankDelta(current.overall_rank, compare.overall_rank),
      category_rank: rankDelta(current.category_rank, compare.category_rank),
      total_volume: current.total_volume - compare.total_volume,
      total_cost: current.total_cost - compare.total_cost,
    };

    const rankBuckets = await getRankBuckets(selectedDate, productWhere);
    return {
      mode: 'compare',
      selected_date: selectedDate,
      compare_date: compareDate,
      current,
      compare,
      delta,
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

  const t3KeywordCount = await AsoDailyKeywordMetric.count({
    where: { ...metricWhere, is_t3: true },
    distinct: true,
    col: 'keyword_id',
  });

  const t1_2KeywordCount = await AsoDailyKeywordMetric.count({
    where: { ...metricWhere, current_rank: { [Op.gte]: 1, [Op.lte]: 2 } },
    distinct: true,
    col: 'keyword_id',
  });

  const summary = {
    optimized_keywords: optimizedKeywords,
    t3_keywords: t3KeywordCount,
    t3_rate: optimizedKeywords > 0 ? Number((t3KeywordCount / optimizedKeywords).toFixed(4)) : 0,
    t1_2_keywords: t1_2KeywordCount,
    t1_2_rate: optimizedKeywords > 0 ? Number((t1_2KeywordCount / optimizedKeywords).toFixed(4)) : 0,
    total_volume: Number(agg.total_volume) || 0,
    total_cost: Number(agg.total_cost) || 0,
  };

  const baselineWhere = { ...productWhere };
  if (start_date && end_date) {
    baselineWhere.stat_date = { [Op.between]: [start_date, end_date] };
  }
  const baselines = await AsoProductBaselineMetric.findAll({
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
      [fn('COALESCE', fn('SUM', col('today_volume')), 0), 'volume'],
      [fn('AVG', col('current_rank')), 'avg_rank'],
    ],
    group: ['stat_date'],
    order: [['stat_date', 'ASC']],
    raw: true,
  });

  const trend = trendRows.map(row => ({
    date: row.stat_date,
    t3_keywords: Number(row.t3_count) || 0,
    total_volume: Number(row.volume) || 0,
    avg_rank: row.avg_rank ? Number(Number(row.avg_rank).toFixed(1)) : null,
  }));

  const keywordChanges = await getKeywordChanges(start_date, end_date, productWhere);

  const lastDay = trendRows.length ? trendRows[trendRows.length - 1].stat_date : null;
  const rankBuckets = await getRankBuckets(lastDay, metricWhere);

  return {
    mode: 'range',
    summary,
    baseline: baselines,
    trend,
    keyword_changes: keywordChanges,
    rank_buckets: rankBuckets,   // 新增字段，纯增量
  };
}

module.exports = { getDashboard };
