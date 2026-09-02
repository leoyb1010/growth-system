/**
 * ASO 看板月度维度 / 关键词优化分析 / 覆盖分析 / 批量删除 —— 口径回归测试
 * ------------------------------------------------------------------
 * 钉住四件"改错了也不会崩、只会静默算错"的事：
 *   1. 月度口径：本月新增词 = 首次出现日落在本月（不是"本月出现过"），分母 0 回 null 不回 0
 *   2. 排名变动方向：排名数字变小是变好，delta = start_rank - end_rank，正数 = 上升
 *   3. 批量删除上限：一次最多 500 条，且必须是软删
 *   4. NaN 参数守卫：product_id='abc' 要回 400 中文提示，不能让 NaN 进 where 变成 500
 * 用真实的 :memory: sqlite 建表跑真实查询，不 mock 数据库。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sequelize, AsoProduct, AsoKeyword, AsoDailyKeywordMetric } = require('../src/models');
const { todayString, addDays } = require('../src/utils/businessDate');
const asoDashboardService = require('../src/services/asoDashboardService');
const asoAnalysisService = require('../src/services/asoAnalysisService');
const asoController = require('../src/controllers/asoController');

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

const OPERATOR = { user: { id: 1, name: '测试', role: 'admin' } };

// 本月/上月的边界按业务时区推导，测试跟着系统时间走，不写死年月
const MONTH_START = `${todayString().slice(0, 7)}-01`;
const MONTH = MONTH_START.slice(0, 7);
const PREV_MONTH_LAST_DAY = addDays(MONTH_START, -1);
const PREV_MONTH_FIRST_DAY = `${PREV_MONTH_LAST_DAY.slice(0, 7)}-01`;
const d = (day) => `${MONTH}-${String(day).padStart(2, '0')}`;

let p1;   // 月度口径用
let p2;   // 本月完全没数据（验证 null 而不是 0）
let p3;   // 排名变动 / 历史
let p4;   // 覆盖分析
let p5;   // 批量删除
const kw = {};

async function makeKeyword(product, word) {
  const row = await AsoKeyword.create({ product_id: product.id, keyword: word, status: 'active' });
  kw[word] = row;
  return row;
}

function metric(product, keyword, statDate, extra = {}) {
  return AsoDailyKeywordMetric.create({
    stat_date: statDate,
    product_id: product.id,
    keyword_id: keyword.id,
    today_volume: 0,
    cost_amount: 0,
    ...extra,
  });
}

test.before(async () => {
  await sequelize.sync({ force: true });

  p1 = await AsoProduct.create({ code: 'p1', name: '产品一', status: 'active' });
  p2 = await AsoProduct.create({ code: 'p2', name: '产品二', status: 'active' });
  p3 = await AsoProduct.create({ code: 'p3', name: '产品三', status: 'active' });
  p4 = await AsoProduct.create({ code: 'p4', name: '产品四', status: 'active' });
  p5 = await AsoProduct.create({ code: 'p5', name: '产品五', status: 'active' });

  // ---- p1：月度口径素材 ----
  // A 首次出现在上月 → 本月即便冲到 T3 也不算"本月新增词"
  const a = await makeKeyword(p1, 'A老词');
  const b = await makeKeyword(p1, 'B新词');
  const c = await makeKeyword(p1, 'C新词');
  const e = await makeKeyword(p1, 'D新词');
  await metric(p1, a, PREV_MONTH_LAST_DAY, { current_rank: 5, today_volume: 7 });
  await metric(p1, a, d(2), { current_rank: 2, is_t3: true, today_volume: 10 });
  await metric(p1, b, d(1), { current_rank: 20, today_volume: 20 });
  await metric(p1, b, d(3), { current_rank: 3, is_t3: true, today_volume: 30 });
  await metric(p1, c, d(2), { current_rank: 1, is_t1: true, is_t3: true, today_volume: 40 });
  await metric(p1, e, d(4), { current_rank: 50, today_volume: 50 });

  // ---- p2：只有上月数据，本月一片空白 ----
  const f = await makeKeyword(p2, 'E上月词');
  await metric(p2, f, PREV_MONTH_LAST_DAY, { current_rank: 9, today_volume: 99 });

  // ---- p3：排名变动方向 ----
  const k1 = await makeKeyword(p3, 'K1上升');
  const k2 = await makeKeyword(p3, 'K2下滑');
  const k3 = await makeKeyword(p3, 'K3新词');
  const k4 = await makeKeyword(p3, 'K4掉榜');
  await metric(p3, k1, '2026-01-10', { current_rank: 30, search_index: 4600, popularity: 60 });
  await metric(p3, k1, '2026-01-20', { current_rank: 3, search_index: 4800, popularity: 66, is_t3: true });
  await metric(p3, k2, '2026-01-10', { current_rank: 3 });
  await metric(p3, k2, '2026-01-20', { current_rank: 30 });
  await metric(p3, k3, '2026-01-20', { current_rank: 8 });
  await metric(p3, k4, '2026-01-10', { current_rank: 5 });
  await metric(p3, k4, '2026-01-20', { current_rank: null });

  // ---- p4：覆盖分析 ----
  const c1 = await makeKeyword(p4, 'C1');
  const c2 = await makeKeyword(p4, 'C2');
  const c3 = await makeKeyword(p4, 'C3');
  await metric(p4, c1, '2026-02-01', { is_covered: true, is_t1: true, is_t3: true, is_t10: true });
  await metric(p4, c2, '2026-02-01', { is_covered: true, is_t10: true });
  await metric(p4, c3, '2026-02-01', { is_covered: false });
  await metric(p4, c1, '2026-02-03', { is_covered: true, is_t1: true, is_t3: true, is_t10: true });
  await metric(p4, c2, '2026-02-03', { is_covered: true, is_t3: true, is_t10: true });

  // ---- p5：批量删除 ----
  const g = await makeKeyword(p5, 'G删除');
  await metric(p5, g, '2026-03-01');
  await metric(p5, g, '2026-03-02');
  await metric(p5, g, '2026-03-03');
});

test.after(async () => { await sequelize.close(); });

/* ==================== 1. 月度维度口径 ==================== */

test('月度：新增词 = 首次出现日落在本月；上月出现过的老词本月再到 T3 也不算新增', async () => {
  const data = await asoDashboardService.getDashboard({ date: d(2), compare_date: d(1), product_ids: String(p1.id) });
  const m = data.monthly;

  assert.equal(m.month, MONTH, 'monthly.month 必须带回当前自然月，前端要写在标题上');
  assert.equal(m.new_keywords, 3, 'B/C/D 三个词首次出现在本月；A 首次出现在上月，不算新增');
  assert.equal(m.new_kw_t3_count, 2, '新增词里 B、C 本月曾到 T3；A 到了 T3 但不是新增词');
  assert.equal(m.new_kw_t3_rate, 0.6667);
  assert.equal(m.new_kw_t1_count, 1, '只有 C 到过 T1');
  assert.equal(m.new_kw_t1_rate, 0.3333);
});

test('月度：优化天数只数「有数据的自然天」，平均量级按它做分母', async () => {
  const data = await asoDashboardService.getDashboard({ date: d(2), compare_date: d(1), product_ids: String(p1.id) });
  const m = data.monthly;
  assert.equal(m.opt_days, 4, '本月落数据的日期是 01/02/03/04，同一天两条记录只算一天');
  assert.equal(m.total_volume, 150, '10+20+30+40+50；上月那条 7 不能进本月');
  assert.equal(m.avg_volume, 37.5, '150 / 4');
});

test('月度：本月一条数据都没有时，率与均值回 null（不是 0）', async () => {
  const data = await asoDashboardService.getDashboard({ date: d(2), compare_date: d(1), product_ids: String(p2.id) });
  const m = data.monthly;
  assert.equal(m.new_keywords, 0);
  assert.equal(m.new_kw_t3_rate, null, '分母 0 必须回 null，回 0 会被读成「到榜率 0%」的假结论');
  assert.equal(m.new_kw_t1_rate, null);
  assert.equal(m.opt_days, 0);
  assert.equal(m.total_volume, 0);
  assert.equal(m.avg_volume, null);
});

test('月度块与顶部日期无关：区间模式同样返回，且跟着当前自然月走', async () => {
  const range = await asoDashboardService.getDashboard({
    start_date: PREV_MONTH_FIRST_DAY, end_date: PREV_MONTH_LAST_DAY, product_ids: String(p1.id),
  });
  assert.equal(range.monthly.month, MONTH, '查的是上个月的区间，月度块仍是当前自然月');
  assert.equal(range.monthly.new_keywords, 3);
});

/* ==================== 顶部四张卡新增的到榜率 ==================== */

test('看板顶部：到榜 T1 词数 / T1 率 / T3 率随单日口径返回', async () => {
  const data = await asoDashboardService.getDashboard({ date: d(2), compare_date: d(1), product_ids: String(p1.id) });
  // d(2) 当天：A(T3) + C(T1&T3) → 优化词 2，T1 1，T3 2
  assert.equal(data.current.optimized_keywords, 2);
  assert.equal(data.current.t1_keywords, 1);
  assert.equal(data.current.t1_rate, 0.5);
  assert.equal(data.current.t3_keywords, 2);
  assert.equal(data.current.t3_rate, 1);
});

test('看板顶部：当天没有任何优化词时，到榜率回 null 让前端显示「—」', async () => {
  const data = await asoDashboardService.getDashboard({
    date: PREV_MONTH_FIRST_DAY, compare_date: PREV_MONTH_FIRST_DAY, product_ids: String(p1.id),
  });
  assert.equal(data.current.optimized_keywords, 0);
  assert.equal(data.current.t1_rate, null);
  assert.equal(data.current.t3_rate, null);
  assert.equal(data.delta.t1_rate, null, '两端都无从计算时差值也必须是 null，不能拿 null 当 0 算');
});

test('区间模式 summary 也带 t1_keywords / t1_rate，且分母 0 回 null', async () => {
  const data = await asoDashboardService.getDashboard({ start_date: d(1), end_date: d(4), product_ids: String(p1.id) });
  assert.equal(data.summary.optimized_keywords, 4, '本月 A/B/C/D 都出现过');
  assert.equal(data.summary.t1_keywords, 1);
  assert.equal(data.summary.t1_rate, 0.25);
  assert.equal(data.summary.t3_keywords, 3, 'A/B/C 都到过 T3');
  assert.equal(data.summary.t3_rate, 0.75);

  const empty = await asoDashboardService.getDashboard({
    start_date: PREV_MONTH_FIRST_DAY, end_date: PREV_MONTH_FIRST_DAY, product_ids: String(p2.id),
  });
  assert.equal(empty.summary.t3_rate, null);
  assert.equal(empty.summary.t1_rate, null);
});

test('区间模式 trend 每天带到榜率，供卡片迷你走势线读取', async () => {
  const data = await asoDashboardService.getDashboard({ start_date: d(1), end_date: d(4), product_ids: String(p1.id) });
  const byDate = new Map(data.trend.map(x => [String(x.date).slice(0, 10), x]));
  const day2 = byDate.get(d(2));   // A(T3) + C(T1&T3)
  assert.equal(day2.optimized_keywords, 2);
  assert.equal(day2.t1_keywords, 1);
  assert.equal(day2.t1_rate, 0.5);
  assert.equal(day2.t3_rate, 1);
  const day1 = byDate.get(d(1));   // 只有 B，未到榜
  assert.equal(day1.t1_rate, 0);
  assert.equal(day1.t3_rate, 0, '有优化词但没到榜是真实的 0%，这时不能回 null');
});

test('product_id 单数参数与 product_ids 复数参数等价（新板块只传单个产品）', async () => {
  const plural = await asoDashboardService.getDashboard({ date: d(2), compare_date: d(1), product_ids: String(p1.id) });
  const single = await asoDashboardService.getDashboard({ date: d(2), compare_date: d(1), product_id: p1.id });
  assert.deepEqual(single.current, plural.current);
  assert.equal(single.monthly.new_keywords, plural.monthly.new_keywords);
});

/* ==================== 2. 排名变动方向 ==================== */

test('排名变动：delta = start_rank - end_rank，正数 = 排名上升（数字变小才是变好）', async () => {
  const res = await asoAnalysisService.getKeywordAnalysis({
    product_id: p3.id, start_date: '2026-01-10', end_date: '2026-01-20',
  });
  const byName = new Map(res.rows.map(r => [r.keyword, r]));

  const up = byName.get('K1上升');
  assert.equal(up.start_rank, 30);
  assert.equal(up.end_rank, 3);
  assert.equal(up.rank, 3, 'rank 取 end_date 当天的 current_rank');
  assert.equal(up.rank_delta, 27, '30 → 3 是上升 27 位，必须是 +27 而不是 -27');
  assert.equal(up.search_index, 4800, '指数/流行度取 end_date 当天的值');
  assert.equal(up.popularity, 66);

  const down = byName.get('K2下滑');
  assert.equal(down.rank_delta, -27, '3 → 30 是掉了 27 位');
});

test('排名变动：start 那天没这个词 / 当天没排名 → rank_delta 为 null，不是 0', async () => {
  const res = await asoAnalysisService.getKeywordAnalysis({
    product_id: p3.id, start_date: '2026-01-10', end_date: '2026-01-20',
  });
  const byName = new Map(res.rows.map(r => [r.keyword, r]));
  assert.equal(byName.get('K3新词').start_rank, null);
  assert.equal(byName.get('K3新词').rank_delta, null, '新词无从比较，回 null；回 0 会被读成「没变化」');
  assert.equal(byName.get('K4掉榜').rank, null);
  assert.equal(byName.get('K4掉榜').rank_delta, null);
});

test('排名变动：按 rank 升序，无排名的排最后', async () => {
  const res = await asoAnalysisService.getKeywordAnalysis({
    product_id: p3.id, start_date: '2026-01-10', end_date: '2026-01-20',
  });
  assert.deepEqual(res.rows.map(r => r.keyword), ['K1上升', 'K3新词', 'K2下滑', 'K4掉榜']);
});

test('排名历史：区间内没数据的日期不补零，缺排名的点 rank 为 null', async () => {
  const res = await asoAnalysisService.getKeywordRankHistory({
    product_id: p3.id, keyword_id: kw['K1上升'].id, start_date: '2026-01-01', end_date: '2026-01-31',
  });
  assert.equal(res.keyword, 'K1上升');
  assert.equal(res.points.length, 2, '31 天区间里只有 2 天有数据，不许补出 31 个点');
  assert.deepEqual(res.points.map(p => p.date), ['2026-01-10', '2026-01-20']);
  assert.equal(res.points[1].rank, 3);

  const noRank = await asoAnalysisService.getKeywordRankHistory({
    product_id: p3.id, keyword_id: kw['K4掉榜'].id, start_date: '2026-01-01', end_date: '2026-01-31',
  });
  assert.equal(noRank.points[1].rank, null, '有数据但没排名 → null，不能补 0 画出假尖峰');
});

test('排名历史：区间超上限、关键词不属于该产品要被拦住', async () => {
  await assert.rejects(
    () => asoAnalysisService.getKeywordRankHistory({
      product_id: p3.id, keyword_id: kw['K1上升'].id, start_date: '2020-01-01', end_date: '2026-01-31',
    }),
    (err) => err.status === 400 && /最长 180 天/.test(err.message),
  );
  await assert.rejects(
    () => asoAnalysisService.getKeywordRankHistory({
      product_id: p4.id, keyword_id: kw['K1上升'].id, start_date: '2026-01-01', end_date: '2026-01-31',
    }),
    (err) => err.status === 404 && /不属于该产品/.test(err.message),
  );
});

/* ==================== 覆盖分析 ==================== */

test('覆盖分析：逐日明细 + 首尾对比 delta', async () => {
  const res = await asoAnalysisService.getCoverageAnalysis({
    product_id: p4.id, start_date: '2026-02-01', end_date: '2026-02-03',
  });
  assert.deepEqual(res.detail.map(x => x.date), ['2026-02-01', '2026-02-03'], '中间 02-02 无数据，不补行');
  assert.deepEqual(
    { ...res.detail[0] },
    { date: '2026-02-01', covered: 2, t1: 1, t3: 1, t10: 2, total: 3, has_data: true },
  );
  assert.equal(res.compare.start.total, 3);
  assert.equal(res.compare.end.total, 2, 'total = 当天该产品的关键词行数');
  assert.deepEqual(res.compare.delta, { covered: 0, t1: 0, t3: 1, t10: 0, total: -1 });
});

test('覆盖分析：首尾那天没数据时占位 0 但标 has_data:false', async () => {
  const res = await asoAnalysisService.getCoverageAnalysis({
    product_id: p4.id, start_date: '2026-02-02', end_date: '2026-02-03',
  });
  assert.equal(res.compare.start.has_data, false);
  assert.equal(res.compare.start.total, 0);
  assert.equal(res.compare.end.has_data, true);
});

/* ==================== 3. 批量删除上限与软删 ==================== */

test('批量删除：超过 500 条直接拒绝，且一条都不删', async () => {
  const before = await AsoDailyKeywordMetric.count({ where: { product_id: p5.id } });
  const res = mockRes();
  await asoController.batchDeleteDailyMetrics(
    { ...OPERATOR, body: { ids: Array.from({ length: 501 }, (_, i) => i + 1) } }, res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /一次最多删除 500 条/);
  assert.equal(await AsoDailyKeywordMetric.count({ where: { product_id: p5.id } }), before, '被拒绝时不得有任何删除');
});

test('批量删除：ids 非数组 / 空数组 / 全是脏值 → 400 中文提示', async () => {
  for (const body of [{}, { ids: [] }, { ids: 'abc' }]) {
    const res = mockRes();
    await asoController.batchDeleteDailyMetrics({ ...OPERATOR, body }, res);
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /请先选择要删除的日报明细/);
  }

  const res = mockRes();
  await asoController.batchDeleteDailyMetrics({ ...OPERATOR, body: { ids: ['abc', -1, 0, 1.5, null] } }, res);
  assert.equal(res.statusCode, 400, 'NaN/负数/0/小数全被剔除后没有可删的 id');
  assert.match(res.body.message, /ids 必须是正整数数组/);
});

test('批量删除：脏值被剔除后仍执行合法 id；软删（deleted_at）而不是物理删', async () => {
  const rows = await AsoDailyKeywordMetric.findAll({ where: { product_id: p5.id }, order: [['stat_date', 'ASC']] });
  const target = [rows[0].id, rows[1].id];

  const res = mockRes();
  await asoController.batchDeleteDailyMetrics(
    // 混入脏值与重复 id：脏值剔除、重复去重，deleted 应为 2 而不是 3
    { ...OPERATOR, body: { ids: [...target, target[0], 'abc', -7] } }, res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.code, 0);
  assert.equal(res.body.data.deleted, 2);

  assert.equal(await AsoDailyKeywordMetric.count({ where: { product_id: p5.id } }), 1, '默认查询看不到已删行');
  const withDeleted = await AsoDailyKeywordMetric.findAll({ where: { id: target }, paranoid: false });
  assert.equal(withDeleted.length, 2, '必须是软删：行还在，只是 deleted_at 有值');
  withDeleted.forEach(row => assert.ok(row.deleted_at, 'deleted_at 必须被写上'));
});

test('批量删除：全部 id 都不存在 → 404，不谎报 deleted:0 成功', async () => {
  const res = mockRes();
  await asoController.batchDeleteDailyMetrics({ ...OPERATOR, body: { ids: [999901, 999902] } }, res);
  assert.equal(res.statusCode, 404);
  assert.match(res.body.message, /不存在或已被删除/);
});

test('批量删除会写审计流水（谁在什么时候删了哪一行）', async () => {
  const { AuditLog } = require('../src/models');
  const row = await AsoDailyKeywordMetric.findOne({ where: { product_id: p5.id } });
  const res = mockRes();
  await asoController.batchDeleteDailyMetrics({ ...OPERATOR, body: { ids: [row.id] } }, res);
  assert.equal(res.body.data.deleted, 1);

  const log = await AuditLog.findOne({ where: { table_name: 'aso_daily_keyword_metrics', record_id: row.id, action: 'delete' } });
  assert.ok(log, '批量删除必须留审计，否则事后无从追责');
  assert.equal(log.operator_id, 1);
});

/* ==================== 4. NaN / 非法参数守卫 ==================== */

test('守卫：toPositiveInt 拒绝 NaN / 负数 / 0 / 小数', () => {
  const { toPositiveInt } = asoAnalysisService._internal;
  assert.equal(toPositiveInt('abc'), null, "Number('abc') = NaN → 进 where 就是 no such column: NaN");
  assert.equal(toPositiveInt('-1'), null);
  assert.equal(toPositiveInt('0'), null);
  assert.equal(toPositiveInt('1.5'), null);
  assert.equal(toPositiveInt(''), null);
  assert.equal(toPositiveInt(undefined), null);
  assert.equal(toPositiveInt('3'), 3);
  assert.equal(toPositiveInt(7), 7);
  // 控制器侧同样有一份（controller 是第一道，service 是第二道）
  assert.equal(asoController._internal.toPositiveInt('abc'), null);
  assert.equal(asoController._internal.toPositiveInt('12'), 12);
});

test('守卫：三个分析接口的 product_id 非法时回 400 中文提示，绝不 500', async () => {
  const cases = [
    ['getKeywordAnalysis', { product_id: 'abc', start_date: '2026-01-10', end_date: '2026-01-20' }],
    ['getKeywordRankHistory', { product_id: 'NaN', keyword_id: '1', start_date: '2026-01-10', end_date: '2026-01-20' }],
    ['getCoverageAnalysis', { product_id: '-3', start_date: '2026-02-01', end_date: '2026-02-03' }],
  ];
  for (const [name, query] of cases) {
    const res = mockRes();
    await asoController[name]({ ...OPERATOR, query }, res);
    assert.equal(res.statusCode, 400, `${name} 的非法 product_id 必须是 400`);
    assert.match(res.body.message, /product_id 必须是正整数/);
  }
});

test('守卫：日期格式 / 存在性 / 顺序都要挡在 SQL 之前', async () => {
  const bad = [
    [{ product_id: 1, start_date: '2026/01/10', end_date: '2026-01-20' }, /start_date 必须是 YYYY-MM-DD 格式/],
    [{ product_id: 1, start_date: '2026-02-31', end_date: '2026-03-01' }, /start_date 不是一个存在的日期/],
    [{ product_id: 1, start_date: '2026-01-20', end_date: '2026-01-10' }, /结束日期不能早于开始日期/],
    [{ product_id: 1, end_date: '2026-01-10' }, /缺少 start_date/],
  ];
  for (const [query, pattern] of bad) {
    const res = mockRes();
    await asoController.getKeywordAnalysis({ ...OPERATOR, query }, res);
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, pattern);
  }
});

test('守卫：错误响应不回传 err.message 原文（英文技术串只进日志）', async () => {
  const original = asoAnalysisService.getCoverageAnalysis;
  asoAnalysisService.getCoverageAnalysis = async () => { throw new Error('SQLITE_ERROR: no such column: NaN'); };
  const errLog = console.error;
  console.error = () => {};
  const res = mockRes();
  try {
    await asoController.getCoverageAnalysis(
      { ...OPERATOR, query: { product_id: '1', start_date: '2026-02-01', end_date: '2026-02-03' } }, res,
    );
  } finally {
    asoAnalysisService.getCoverageAnalysis = original;
    console.error = errLog;
  }
  assert.equal(res.body.message, '获取关键词覆盖分析失败');
  assert.doesNotMatch(res.body.message, /SQLITE_ERROR|no such column/);
});
