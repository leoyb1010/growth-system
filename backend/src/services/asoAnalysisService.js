/**
 * ASO 关键词优化分析 / 覆盖分析（2026-09-02 需求）
 * ------------------------------------------------------------------
 * 三个只读查询：
 *   getKeywordAnalysis    选产品 + 对比两天 → 关键词排名 / 排名变动 / 指数 / 流行度
 *   getKeywordRankHistory 单个关键词在区间内的逐日排名，供折线图
 *   getCoverageAnalysis   逐日覆盖/T1/T3/T10 明细 + 首尾两天对比
 *
 * 三个都只吃 (product_id, stat_date) 这条索引，且把关键词名一次性 include/批量映射，
 * 不做逐词二次查询（N+1 在 300 词的产品上就是 300 条 SQL）。
 *
 * 参数守卫放在 service 而不是只放 controller：controller 是第一道，这里是第二道。
 * 2026-09-02 审计 M-6 的教训是 `Number(req.query.x)` 得到 NaN 直接进 where 会拼出
 * `product_id = NaN`，SQLite 报 no such column: NaN、Postgres 报语法错，用户看到的是 500。
 * 这里统一抛带 status 的 Error，由 controller 翻成 400 + 中文提示。
 */
const { Op, fn, col, literal } = require('sequelize');
const { AsoKeyword, AsoDailyKeywordMetric } = require('../models');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// 区间上限：折线图/明细表一屏也看不下半年以上，同时挡住「2000-01-01 ~ 2030-12-31」这种全表扫描
const MAX_RANGE_DAYS = 180;

function httpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** 正整数守卫：NaN / 负数 / 0 / 小数一律回 null，绝不让脏值进 where。 */
function toPositiveInt(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

/**
 * 日期守卫：先卡 YYYY-MM-DD 格式，再验「这一天真的存在」。
 * 只有正则会放过 2026-02-31 / 2026-13-01，落到 SQL 里就是一个永远查不到数据的空结果，
 * 用户以为「那天没数据」，其实是参数错了。Date.UTC 只做日历换算、不涉及"今天是哪天"，
 * 所以这里不需要业务时区。
 */
function requireDate(value, label) {
  if (value === undefined || value === null || value === '') {
    throw httpError(`缺少 ${label}`, 400);
  }
  const text = String(value).trim();
  if (!DATE_RE.test(text)) {
    throw httpError(`${label} 必须是 YYYY-MM-DD 格式`, 400);
  }
  const [y, m, d] = text.split('-').map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    throw httpError(`${label} 不是一个存在的日期`, 400);
  }
  return text;
}

/** 两个 YYYY-MM-DD 之间相差的天数（end - start），纯日历算术。 */
function dayDiff(startDate, endDate) {
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / 86400000);
}

function assertRange(startDate, endDate) {
  const diff = dayDiff(startDate, endDate);
  if (diff < 0) throw httpError('结束日期不能早于开始日期', 400);
  if (diff + 1 > MAX_RANGE_DAYS) {
    throw httpError(`查询区间最长 ${MAX_RANGE_DAYS} 天，请缩小日期范围`, 400);
  }
}

/** DATEONLY 在不同方言/驱动下可能回字符串或 Date，统一成 'YYYY-MM-DD'。 */
function toDateString(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function intOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * 排名变动的方向（这块最容易写反，改之前先读这段）：
 * 排名是「名次」，数字越小越好 —— 第 1 名优于第 30 名。
 * 所以变好 = 数字变小，delta 取 start_rank - end_rank：
 *   start=30, end=3  →  +27，正数 = 排名上升了 27 位（好消息）
 *   start=3,  end=30 →  -27，负数 = 掉了 27 位（坏消息）
 * 返回的是**原始差值**，不做 Math.abs、不翻正负；前端按正数=涨（绿/向上）渲染即可。
 * start 那天没有这个词（新词）或那天没排名 → null，表示"无从比较"，不是 0。
 */
function computeRankDelta(startRank, endRank) {
  if (startRank == null || endRank == null) return null;
  return startRank - endRank;
}

/** 排名升序，无排名（null）永远排最后；同排名按 keyword_id 稳定兜底。 */
function byRankAsc(a, b) {
  const ra = a.rank == null ? Number.POSITIVE_INFINITY : a.rank;
  const rb = b.rank == null ? Number.POSITIVE_INFINITY : b.rank;
  if (ra !== rb) return ra - rb;
  return a.keyword_id - b.keyword_id;
}

/**
 * GET /aso/analysis/keywords
 * 返回该产品在 end_date 当天的关键词列表，排名变动是相对 start_date 当天算的。
 */
async function getKeywordAnalysis(params = {}) {
  const productId = toPositiveInt(params.product_id);
  if (!productId) throw httpError('product_id 必须是正整数', 400);
  const startDate = requireDate(params.start_date, 'start_date');
  const endDate = requireDate(params.end_date, 'end_date');
  assertRange(startDate, endDate);

  // 一共只有 2 条 SQL：end 当天全量（含关键词名，走 include 不逐词查）+ start 当天的排名映射
  const [endRows, startRows] = await Promise.all([
    AsoDailyKeywordMetric.findAll({
      where: { product_id: productId, stat_date: endDate },
      attributes: ['keyword_id', 'current_rank', 'search_index', 'popularity'],
      include: [{ model: AsoKeyword, as: 'keyword', attributes: ['id', 'keyword'] }],
      raw: true,
      nest: true,
    }),
    AsoDailyKeywordMetric.findAll({
      where: { product_id: productId, stat_date: startDate },
      attributes: ['keyword_id', 'current_rank'],
      raw: true,
    }),
  ]);

  // 用 Map 而不是 find()：300 词 × 300 词的双重循环没必要
  const startRankMap = new Map(
    startRows.map(row => [Number(row.keyword_id), intOrNull(row.current_rank)]),
  );

  const rows = endRows.map((row) => {
    const keywordId = Number(row.keyword_id);
    const endRank = intOrNull(row.current_rank);
    // has() 与取值分开判断：start 那天有这个词但没排名（null），和 start 那天压根没这个词，
    // 对用户是两件事，但都无从算变动，最终都落到 rank_delta = null
    const startRank = startRankMap.has(keywordId) ? startRankMap.get(keywordId) : null;
    return {
      keyword_id: keywordId,
      keyword: row.keyword?.keyword || `关键词${keywordId}`,
      rank: endRank,
      start_rank: startRank,
      end_rank: endRank,
      rank_delta: computeRankDelta(startRank, endRank),
      search_index: intOrNull(row.search_index),
      popularity: intOrNull(row.popularity),
    };
  });

  rows.sort(byRankAsc);

  return {
    product_id: productId,
    start_date: startDate,
    end_date: endDate,
    rows,
  };
}

/**
 * GET /aso/analysis/keyword-history
 * 单词在区间内的逐日排名。区间内没有数据的日期**不补零**：
 * 补 0 会在折线图上画出一根「排名掉到 0」的假尖峰，缺数据就该让曲线断开。
 */
async function getKeywordRankHistory(params = {}) {
  const productId = toPositiveInt(params.product_id);
  if (!productId) throw httpError('product_id 必须是正整数', 400);
  const keywordId = toPositiveInt(params.keyword_id);
  if (!keywordId) throw httpError('keyword_id 必须是正整数', 400);
  const startDate = requireDate(params.start_date, 'start_date');
  const endDate = requireDate(params.end_date, 'end_date');
  assertRange(startDate, endDate);

  // 校验归属：keyword_id 是全局自增的，不校验产品就能用 A 产品的 id 翻出 B 产品的词
  const keyword = await AsoKeyword.findOne({
    where: { id: keywordId, product_id: productId },
    attributes: ['id', 'keyword'],
    raw: true,
  });
  if (!keyword) throw httpError('关键词不存在或不属于该产品', 404);

  const rows = await AsoDailyKeywordMetric.findAll({
    where: {
      product_id: productId,
      keyword_id: keywordId,
      stat_date: { [Op.between]: [startDate, endDate] },
    },
    attributes: ['stat_date', 'current_rank', 'search_index', 'popularity'],
    order: [['stat_date', 'ASC']],
    raw: true,
  });

  return {
    product_id: productId,
    keyword_id: keywordId,
    keyword: keyword.keyword,
    start_date: startDate,
    end_date: endDate,
    points: rows.map(row => ({
      date: toDateString(row.stat_date),
      // 有数据但当天没排名 → rank 为 null，echarts 的 connectNulls 决定断不断线，服务端不猜
      rank: intOrNull(row.current_rank),
      search_index: intOrNull(row.search_index),
      popularity: intOrNull(row.popularity),
    })),
  };
}

function emptyCoveragePoint(date) {
  return { date, covered: 0, t1: 0, t3: 0, t10: 0, total: 0, has_data: false };
}

/**
 * GET /aso/analysis/coverage
 * 逐日覆盖明细 + 首尾两天对比。
 * total = 当天该产品的关键词行数（同一天同词只有一行，唯一索引 stat_date+product_id+keyword_id 保证）。
 */
async function getCoverageAnalysis(params = {}) {
  const productId = toPositiveInt(params.product_id);
  if (!productId) throw httpError('product_id 必须是正整数', 400);
  const startDate = requireDate(params.start_date, 'start_date');
  const endDate = requireDate(params.end_date, 'end_date');
  assertRange(startDate, endDate);

  // 一条按天分组的聚合就够：不要把明细行拉回 Node 再 reduce，180 天 × 300 词是 5.4 万行
  const rows = await AsoDailyKeywordMetric.findAll({
    where: {
      product_id: productId,
      stat_date: { [Op.between]: [startDate, endDate] },
    },
    attributes: [
      'stat_date',
      // CASE WHEN <bool> THEN 1 ELSE 0 END 在 SQLite（0/1）与 Postgres（boolean）下都成立
      [fn('SUM', literal('CASE WHEN is_covered THEN 1 ELSE 0 END')), 'covered'],
      [fn('SUM', literal('CASE WHEN is_t1 THEN 1 ELSE 0 END')), 't1'],
      [fn('SUM', literal('CASE WHEN is_t3 THEN 1 ELSE 0 END')), 't3'],
      [fn('SUM', literal('CASE WHEN is_t10 THEN 1 ELSE 0 END')), 't10'],
      [fn('COUNT', col('id')), 'total'],
    ],
    group: ['stat_date'],
    order: [['stat_date', 'ASC']],
    raw: true,
  });

  const detail = rows.map(row => ({
    date: toDateString(row.stat_date),
    covered: Number(row.covered) || 0,
    t1: Number(row.t1) || 0,
    t3: Number(row.t3) || 0,
    t10: Number(row.t10) || 0,
    total: Number(row.total) || 0,
    has_data: true,
  }));

  const byDate = new Map(detail.map(item => [item.date, item]));
  // 首尾那天没导数据时用全 0 占位，但带 has_data:false，前端可以显示「—」而不是把 0 当真实覆盖数
  const startPoint = byDate.get(startDate) || emptyCoveragePoint(startDate);
  const endPoint = byDate.get(endDate) || emptyCoveragePoint(endDate);

  return {
    product_id: productId,
    start_date: startDate,
    end_date: endDate,
    detail,
    compare: {
      start: startPoint,
      end: endPoint,
      // 覆盖数是「越多越好」的正向指标，delta 直接 end - start，不像排名要反过来
      delta: {
        covered: endPoint.covered - startPoint.covered,
        t1: endPoint.t1 - startPoint.t1,
        t3: endPoint.t3 - startPoint.t3,
        t10: endPoint.t10 - startPoint.t10,
        total: endPoint.total - startPoint.total,
      },
    },
  };
}

module.exports = {
  getKeywordAnalysis,
  getKeywordRankHistory,
  getCoverageAnalysis,
  MAX_RANGE_DAYS,
  _internal: { toPositiveInt, requireDate, assertRange, dayDiff, computeRankDelta, byRankAsc, toDateString },
};
