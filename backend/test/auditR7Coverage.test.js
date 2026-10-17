/**
 * 2026-09-02 第七轮审计 · 数据口径与正确性回归测试
 * ------------------------------------------------------------------
 * 覆盖：M-1 预测快照版本护栏 / M-2 整体完成率精确匹配 / M-4 反向指标方向感知 /
 *      M-6 查询参数 NaN 守卫 / M-7 乐观锁冲突 / M-8 归档锁对 create 生效。
 * 这几条都是"改回去也不会崩、只会静默算错"的类型，所以必须有测试钉住。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

/* ==================== M-1：预测快照口径版本护栏 ==================== */

test('M-1 预测快照 MODEL_VERSION 必须已越过 v5（2026-08-23 部门 GMV 白名单口径变更）', () => {
  const src = read('src/services/forecastSnapshotService.js');
  const m = src.match(/const MODEL_VERSION = '(v\d+)'/);
  assert.ok(m, '必须保留 MODEL_VERSION 常量（告警/摘要的跨口径护栏靠它）');
  const version = Number(m[1].slice(1));
  assert.ok(version >= 6, `口径已在 v1.82.1 变过，MODEL_VERSION 不得停留在 ${m[1]}`);
});

test('M-1 每次 bump 都要在常量旁留下「什么时候因为什么」的历史行', () => {
  const src = read('src/services/forecastSnapshotService.js');
  const head = src.slice(0, src.indexOf('const MODEL_VERSION'));
  // 现行版本号必须能在上方注释里找到对应的一行说明
  const version = src.match(/const MODEL_VERSION = '(v\d+)'/)[1];
  assert.ok(
    new RegExp(`${version}\\(`).test(head) || new RegExp(`${version}\\s*\\(`).test(head),
    `注释里必须有 ${version} 的变更记录，否则下一个人无从判断历史快照能不能比`,
  );
  assert.match(head, /白名单/, '本次 bump 的原因（部门 GMV 白名单）必须写清楚');
});

/* ==================== M-2：整体完成率的精确匹配 ==================== */

const weeklyReportService = require('../src/services/weeklyReportService');
const { summarizeGmvRollup, _internal: wrInternal } = weeklyReportService;

test('M-2 summarizeGmvRollup 只认 exact GMV：拆分行与利润行一律不进分母', () => {
  const rows = [
    { dept_id: 1, indicator: 'GMV', target: 1000, actual: 500, unit: '万元' },
    { dept_id: 2, indicator: 'GMV', target: 500, actual: 300, unit: '万元' },
    // 下面这些在旧实现里都会被「unit === '万元' 且不含 GMV/利润」的模糊判据放进来或漏掉
    { dept_id: 1, indicator: '学习会员GMV', target: 800, actual: 480, unit: '万元' },
    { dept_id: 1, indicator: 'CPS GMV', target: 1666, actual: 681, unit: '万元' },
    { dept_id: 1, indicator: '净利润', target: 200, actual: 90, unit: '万元' },
    { dept_id: 1, indicator: '高意向客户金额', target: 300, actual: 150, unit: '万元' },
  ];
  const out = summarizeGmvRollup(rows, { companyView: true });
  assert.equal(out.target, 1500, '分母只能是 拓展组 + 私域组 的 GMV 汇总行');
  assert.equal(out.actual, 800);
  assert.equal(out.rate, 53);
  assert.equal(out.has_data, true);
});

test('M-2 公司视角按白名单收窄；部门视角不套白名单（否则名单外部门恒 0%）', () => {
  const rows = [{ dept_id: 3, indicator: 'GMV', target: 400, actual: 200, unit: '万元' }];
  assert.equal(summarizeGmvRollup(rows, { companyView: true }).has_data, false, '名单外部门不进公司合计');
  const deptView = summarizeGmvRollup(rows, { companyView: false });
  assert.equal(deptView.target, 400);
  assert.equal(deptView.rate, 50, '部门视角要用本部门自己的 GMV 汇总行');
});

test('M-2 indicator_name 与 indicator 两种字段名都要认（DB 行 / 周报行）', () => {
  const out = summarizeGmvRollup([{ dept_id: 1, indicator_name: 'GMV', target: 200, actual: 100 }]);
  assert.equal(out.rate, 50);
});

test('M-2 regenerateConclusion 不得再出现 includes 模糊匹配（GMV 聚合铁律）', () => {
  const src = read('src/controllers/weeklyReportController.js');
  const start = src.indexOf('function regenerateConclusion');
  assert.ok(start > 0, 'regenerateConclusion 必须还在');
  const body = src.slice(start, start + 2600);
  assert.doesNotMatch(body, /includes\('利润'\)/, '禁止 includes(\'利润\')');
  assert.doesNotMatch(body, /includes\('GMV'\)/, '禁止 includes(\'GMV\')');
  assert.match(body, /summarizeGmvRollup\(/, '必须复用 service 里的唯一口径 helper');
});

test('M-2 部门结论按 GMV 汇总行算，且无数据时不谎报 0%', () => {
  const { regenerateConclusion } = require('../src/controllers/weeklyReportController').__private;
  const withGmv = regenerateConclusion({
    week_end: '2026-08-30',
    kpi_summary: [
      { dept_id: 1, indicator: 'GMV', target: 1000, actual: 900, unit: '万元' },
      { dept_id: 1, indicator: '高意向客户金额', target: 9000, actual: 10, unit: '万元' },
    ],
  });
  // 旧实现会把「高意向客户金额」并进分母 → 完成率 ≈ 9%；正确口径是 90%
  assert.match(withGmv, /90%/);
  assert.doesNotMatch(withGmv, /9%，低于时间进度/);

  const noGmv = regenerateConclusion({
    week_end: '2026-08-30',
    kpi_summary: [{ dept_id: 5, indicator: '客诉率', target: 5, actual: 2, unit: '百分比' }],
  });
  assert.match(noGmv, /暂无可用的 GMV 汇总数据/, '没有 GMV 行时不能报「整体完成率 0%」');
});

/* ==================== M-4：反向指标方向感知 ==================== */

// 时间进度取 50%：正向指标 40% 属「落后」，用来暴露反向指标被误判的场景
const TP = 50;
const deptKpiRows = [
  { dept_id: 1, dept_name: '拓展组', indicator: 'GMV', target: 1000, actual: 600, completion_rate: 60, unit: '万元' },
  // 健康的客诉率：上限 5%、实际 2% —— 原始完成率 40%，旧实现判 behind
  { dept_id: 1, dept_name: '拓展组', indicator: '客诉率', target: 5, actual: 2, completion_rate: 40, unit: '百分比' },
];

test('M-4 buildDeptKpiSummary：健康的客诉率不得被判 behind，且透出 progress_status', () => {
  const summary = wrInternal.buildDeptKpiSummary(deptKpiRows, [], TP);
  const dept = summary.departments.find((d) => d.dept_id === 1);
  const complaint = dept.others.find((o) => o.indicator === '客诉率');

  assert.equal(complaint.rate, 40, '展示用的原始完成率不动');
  assert.equal(complaint.effective_rate, 200, '判定用有效完成率（target/actual 折算后封顶 200）');
  assert.equal(complaint.direction, 'lower_better');
  assert.equal(complaint.status, 'ahead', '2%/5% 是达标，不能判落后');
  assert.equal(complaint.progress_status, 'ahead', '前端着色读 progress_status，必须同源');
  assert.equal(complaint.progress_label, '超前');
});

test('M-4 恶化的客诉率必须判 behind（原始 300% 会被旧实现当成超前）', () => {
  const rows = [{ dept_id: 1, dept_name: '拓展组', indicator: '客诉率', target: 5, actual: 15, completion_rate: 300, unit: '百分比' }];
  const dept = wrInternal.buildDeptKpiSummary(rows, [], TP).departments[0];
  const complaint = dept.others[0];
  assert.equal(complaint.effective_rate, 33);
  assert.equal(complaint.progress_status, 'behind');
  assert.equal(complaint.progress_label, '落后');
});

test('M-4 GMV 行与部门合计行同样要带 progress_status / progress_label', () => {
  const summary = wrInternal.buildDeptKpiSummary(deptKpiRows, [], TP);
  const dept = summary.departments.find((d) => d.dept_id === 1);
  assert.equal(dept.gmv.progress_status, 'ahead', '60% vs 时间进度 50% → 超前');
  assert.equal(dept.gmv.progress_label, '超前');
  assert.ok(['ahead', 'on_track', 'behind'].includes(summary.total_gmv.progress_status));
  assert.equal(typeof summary.total_gmv.progress_label, 'string');
});

test('M-4 关键变化不再写出「客诉率 完成率 40%，低于时间进度」这种反话', () => {
  const summary = wrInternal.buildDeptKpiSummary(deptKpiRows, [], TP);
  const changes = wrInternal.buildKeyChanges(summary, [], [], {});
  const texts = changes.map((c) => c.text || c).join(' | ');
  assert.doesNotMatch(texts, /客诉率 完成率 40%/);

  // 恶化时要说人话：实际值超了上限，而不是「完成率 300% 低于时间进度」
  const badSummary = wrInternal.buildDeptKpiSummary(
    [{ dept_id: 1, dept_name: '拓展组', indicator: '客诉率', target: 5, actual: 15, completion_rate: 300, unit: '百分比' }],
    [], TP,
  );
  const badTexts = wrInternal.buildKeyChanges(badSummary, [], [], {}).map((c) => c.text).join(' | ');
  assert.match(badTexts, /客诉率 15百分比，已超上限 5百分比/);
  assert.doesNotMatch(badTexts, /完成率 300%/);
});

test('M-4 反向指标的「环比上升」不得被当成亮点', () => {
  const cur = [{ dept_id: 1, dept_name: '拓展组', indicator: '客诉率', target: 5, actual: 3, completion_rate: 60, unit: '百分比' }];
  const prev = [{ dept_id: 1, dept_name: '拓展组', indicator: '客诉率', target: 5, actual: 1, completion_rate: 20, unit: '百分比' }];
  const summary = wrInternal.buildDeptKpiSummary(cur, prev, TP);
  const texts = wrInternal.buildKeyChanges(summary, [], [], {}).map((c) => c.text).join(' | ');
  assert.doesNotMatch(texts, /客诉率 环比 \+/, '客诉率涨了是坏消息，不能作为正向条目');
});

test('M-4 死码 generateWeekConclusion / extractKeyChanges 已删除，防止被照抄回来', () => {
  const src = read('src/services/weeklyReportService.js');
  assert.doesNotMatch(src, /function generateWeekConclusion\(/);
  assert.doesNotMatch(src, /function extractKeyChanges\(/);
});

/* ==================== M-6：查询参数 NaN 守卫 ==================== */

const { _internal: researchInternal } = require('../src/controllers/cpsResearchController');
const { _internal: derivedInternal } = require('../src/services/cpsResearchDerivedService');

test('M-6 toPositiveInt：NaN / 负数 / 0 / 小数一律拒绝，绝不让 NaN 进 where', () => {
  assert.equal(researchInternal.toPositiveInt('abc'), null, "Number('abc') = NaN → no such column: NaN");
  assert.equal(researchInternal.toPositiveInt('-1'), null);
  assert.equal(researchInternal.toPositiveInt('0'), null);
  assert.equal(researchInternal.toPositiveInt('1.5'), null);
  assert.equal(researchInternal.toPositiveInt(''), null);
  assert.equal(researchInternal.toPositiveInt(undefined), null);
  assert.equal(researchInternal.toPositiveInt('3'), 3);
  assert.equal(researchInternal.toPositiveInt(7), 7);
});

test('M-6 clampPageSize：非法回默认、负数回默认、超界收到上限', () => {
  assert.equal(researchInternal.clampPageSize('abc', 200, 1000), 200);
  assert.equal(researchInternal.clampPageSize('-5', 200, 1000), 200, '负 limit 不能原样下发');
  assert.equal(researchInternal.clampPageSize('99999', 200, 1000), 1000);
  assert.equal(researchInternal.clampPageSize('50', 200, 1000), 50);
});

test('M-6 派生服务侧同样有守卫（控制器被绕过时的第二道）', () => {
  assert.equal(derivedInternal.positiveIntOrNull('abc'), null);
  assert.equal(derivedInternal.positiveIntOrNull('0'), null);
  assert.equal(derivedInternal.positiveIntOrNull('4'), 4);
  // 剥掉注释再断言：注释里刻意写了旧写法当反面教材，不能被当成真代码
  const code = read('src/services/cpsResearchDerivedService.js')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(code, /if \(channelId\) where\.channel_id = Number\(channelId\)/,
    '不得退回「真值判断 + 裸 Number」的旧写法');
  assert.match(code, /positiveIntOrNull\(channelId\)/, '必须过守卫再进 where');
});

test('M-6 研究台列表：channel_id 非法时回 400 中文提示，而不是 500', async () => {
  const { list } = require('../src/controllers/cpsResearchController');
  const res = mockRes();
  await list(
    { params: { resource: 'pay-channels' }, query: { channel_id: 'abc' }, access: {}, user: { id: 1, role: 'admin' } },
    res,
  );
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /channel_id 必须是正整数/);
});

/* ==================== M-7：乐观锁冲突 ==================== */

test('M-7 updateMetric / updateDailyMetric 必须在事务内并把 version 放进 UPDATE 的 where', () => {
  const cps = read('src/controllers/cpsController.js');
  const cpsBody = cps.slice(cps.indexOf('async function updateMetric'), cps.indexOf('async function deleteMetric'));
  assert.match(cpsBody, /sequelize\.transaction\(\)|writeTx\(\)/, '快照与更新必须同一个事务，否则冲突时留孤儿快照'); // M3：writeTx = IMMEDIATE 写事务
  assert.match(cpsBody, /where: \{ id: row\.id, version: baseVersion \}/, 'UPDATE 的 where 必须带 version');
  assert.match(cpsBody, /409/, '冲突要回 409，与 kpiController 契约一致');
  assert.match(cpsBody, /await t\.rollback\(\)/);

  const aso = read('src/controllers/asoController.js');
  const asoBody = aso.slice(aso.indexOf('async function updateDailyMetric'), aso.indexOf('async function deleteDailyMetric'));
  assert.match(asoBody, /sequelize\.transaction\(\)|writeTx\(\)/);
  assert.match(asoBody, /where: \{ id: row\.id, version: baseVersion \}/);
  assert.match(asoBody, /409/);
});

test('M-7 带 version 的 UPDATE 在版本过期时命中 0 行（乐观锁的底层语义）', async () => {
  const { sequelize, CpsDailyMetric, CpsChannel, CpsProduct } = require('../src/models');
  await sequelize.sync({ force: true });
  await CpsChannel.create({ id: 1, code: 'test-ch', name: '测试渠道' });
  await CpsProduct.create({ id: 1, code: 'test-pd', name: '测试产品', unit_price: 100 });
  const row = await CpsDailyMetric.create({
    stat_date: '2026-09-01', channel_id: 1, product_id: 1,
    new_sign_count: 1, effective_count: 1, effective_amount: 100, version: 1,
  });

  const [first] = await CpsDailyMetric.update({ effective_amount: 200, version: 2 }, { where: { id: row.id, version: 1 } });
  assert.equal(first, 1, '版本对得上 → 写入成功');

  // 另一个会话拿着过期的 version=1 再写：必须一行都改不到（旧实现 where 只有 id，会静默覆盖）
  const [second] = await CpsDailyMetric.update({ effective_amount: 999, version: 2 }, { where: { id: row.id, version: 1 } });
  assert.equal(second, 0, '版本过期必须命中 0 行，由控制器转 409');

  const fresh = await CpsDailyMetric.findByPk(row.id);
  assert.equal(Number(fresh.effective_amount), 200, '先写的那份不能被后写方抹掉');
});

test('M-7 冲突时回 409 且不留孤儿快照（整段事务回滚）', async () => {
  const { sequelize, CpsDailyMetric, CpsDailyMetricSnapshot, CpsChannel, CpsProduct } = require('../src/models');
  const cpsController = require('../src/controllers/cpsController');
  await sequelize.sync({ force: true });
  await CpsChannel.create({ id: 1, code: 'test-ch', name: '测试渠道' });
  await CpsProduct.create({ id: 1, code: 'test-pd', name: '测试产品', unit_price: 100 });
  const row = await CpsDailyMetric.create({
    stat_date: '2026-09-01', channel_id: 1, product_id: 1,
    new_sign_count: 1, effective_count: 1, effective_amount: 100, version: 1,
  });

  // 模拟「读到 version=1 之后、写入之前，别人已经改过这一行」：UPDATE 命中 0 行
  const realUpdate = CpsDailyMetric.update;
  CpsDailyMetric.update = async () => [0];
  const res = mockRes();
  try {
    await cpsController.updateMetric(
      {
        params: { id: String(row.id) },
        body: { new_sign_count: 9, version: 1 },
        user: { id: 1, name: '测试', role: 'admin' },
        access: { dataScopeType: 'all', role: 'admin' },
        // cpsAccess.requireScopeWhere 要求 dataScope.where 必须存在（失败关闭），
        // 全量范围下它就是 {}（applyDataScope('cps') 注入的产物）
        dataScope: { type: 'all', where: {} },
      },
      res,
    );
  } finally {
    CpsDailyMetric.update = realUpdate;
  }

  assert.equal(res.statusCode, 409);
  assert.match(res.body.message, /已被他人修改/);
  assert.equal(await CpsDailyMetricSnapshot.count(), 0, '冲突回滚后不能留下孤儿快照');
});

/* ==================== M-8：归档锁对 create 生效 ==================== */

test('M-8 已归档季度不能再创建 KPI / 月度重点 / 季度成果 / 项目', async () => {
  const { sequelize, QuarterArchive, Kpi, MonthlyTask, Achievement, Project, Department } = require('../src/models');
  await sequelize.sync({ force: true });
  await Department.create({ id: 1, name: '拓展组' });
  const year = new Date().getFullYear();
  for (const module of ['kpis', 'monthly_tasks', 'achievements', 'projects']) {
    await QuarterArchive.create({ module, quarter: 'Q1', year, archived_by: 1 });
  }

  const baseReq = { user: { id: 1, name: '管理员', roleLevel: 0, role: 'admin' }, deptFilter: null };

  const kpiRes = mockRes();
  await require('../src/controllers/kpiController').createKpi(
    { ...baseReq, body: { dept_id: 1, quarter: 'Q1', year, indicator_name: 'GMV', target: 100, actual: 0, unit: '万元' } },
    kpiRes,
  );
  assert.match(kpiRes.body.message, /已归档/);
  assert.equal(await Kpi.count(), 0, '归档季度不得落表');

  const taskRes = mockRes();
  await require('../src/controllers/monthlyTaskController').createMonthlyTask(
    { ...baseReq, body: { dept_id: 1, month: `${year}-01`, task: '测试', quarter: 'Q1', owner_name: '张三', category: '测试' } },
    taskRes,
  );
  assert.match(taskRes.body.message, /已归档/);
  assert.equal(await MonthlyTask.count(), 0);

  const achRes = mockRes();
  await require('../src/controllers/achievementController').createAchievement(
    { ...baseReq, body: { dept_id: 1, quarter: 'Q1', project_name: '测试成果', owner_name: '张三', achievement_type: '沉淀' } },
    achRes,
  );
  assert.match(achRes.body.message, /已归档/);
  assert.equal(await Achievement.count(), 0);

  const projRes = mockRes();
  await require('../src/controllers/projectController').createProject(
    { ...baseReq, body: { dept_id: 1, type: '战略', name: '测试项目', owner_name: '张三', quarter: 'Q1', year } },
    projRes,
  );
  assert.match(projRes.body.message, /已归档/);
  assert.equal(await Project.count(), 0);
});

test('M-8 未归档季度照常创建（归档锁不能误伤正常录入）', async () => {
  const { sequelize, Kpi, Department } = require('../src/models');
  await sequelize.sync({ force: true });
  await Department.create({ id: 1, name: '拓展组' });
  const res = mockRes();
  await require('../src/controllers/kpiController').createKpi(
    {
      user: { id: 1, name: '管理员', roleLevel: 0, role: 'admin' }, deptFilter: null,
      body: { dept_id: 1, quarter: 'Q2', year: new Date().getFullYear(), indicator_name: 'GMV', target: 100, actual: 10, unit: '万元' },
    },
    res,
  );
  assert.equal(res.body.code, 0, res.body.message);
  assert.equal(await Kpi.count(), 1);
});

test('M-8 Excel 导入同样受归档锁与数值边界约束，且逐行给中文理由', async () => {
  const { sequelize, QuarterArchive, Kpi, Department } = require('../src/models');
  const { _internal: importInternal } = require('../src/controllers/importController');
  await sequelize.sync({ force: true });
  await Department.create({ id: 1, name: '拓展组' });
  const year = new Date().getFullYear();
  await QuarterArchive.create({ module: 'kpis', quarter: 'Q1', year, archived_by: 1 });

  const results = { sheets: [], errors: [], skipped: [], rowErrors: [] };
  const guard = importInternal.makeArchiveGuard();
  const rows = [
    ['拓展组', 'Q1', year, 'GMV', 100, 50, '万元'],   // 已归档 → 拒
    ['拓展组', 'Q2', year, 'GMV', -1, 50, '万元'],    // 负目标 → 拒
    ['拓展组', 'Q9', year, 'GMV', 100, 50, '万元'],   // 季度非法 → 拒
    ['拓展组', 'Q2', 1800, 'GMV', 100, 50, '万元'],   // 年份越界 → 拒
    ['拓展组', 'Q3', year, 'GMV', 300, 100, '万元'],  // 合法 → 进
  ];
  await importInternal.importKpis(rows, [], { 拓展组: 1 }, results, undefined, [], guard);

  assert.equal(await Kpi.count(), 1, '只有合法且未归档的那一行能落表');
  assert.equal(results.rowErrors.length, 4);
  assert.match(results.rowErrors[0].message, /已归档/);
  assert.match(results.rowErrors[1].message, /不能为负数/);
  assert.match(results.rowErrors[2].message, /季度必须是/);
  assert.match(results.rowErrors[3].message, /年份必须在/);
  // 行号要能直接对回 Excel（表头占第 1 行）
  assert.deepEqual(results.rowErrors.map((e) => e.row), [2, 3, 4, 5]);
});

test('M-8 校验工具本身的边界：空值放行、非数字拒绝', () => {
  const { _internal: importInternal } = require('../src/controllers/importController');
  assert.equal(importInternal.checkNonNegative('', '目标值'), null, '空值按 0 处理，不拦');
  assert.equal(importInternal.checkNonNegative(0, '目标值'), null);
  assert.match(importInternal.checkNonNegative('abc', '目标值'), /必须是数字/);
  assert.match(importInternal.checkNonNegative(-3, '目标值'), /不能为负数/);
  assert.equal(importInternal.checkQuarter('Q4'), null);
  assert.match(importInternal.checkQuarter('Q5'), /Q1\/Q2\/Q3\/Q4/);
  assert.equal(importInternal.checkYear(2026), null);
  assert.match(importInternal.checkYear(1800), /年份必须在/);
});

/**
 * C-1（2026-09-02 复审）：方向感知必须覆盖**导出件**那条渲染路径。
 *
 * 首轮修复只给 buildDeptKpiSummary（屏幕上的部门计分卡）加了 paceOf，
 * 而周报的 Word/HTML 导出与旧报告降级渲染读的是 kpi_summary / kpi_summary_grouped —— 
 * 那两支当时没有 progress_status，前端只能退回按原始 completion_rate 着色。
 * 结果就是：屏幕上写着「超前」，发给经营会的那一份把同一行染成落后色。
 *
 * 这里直接对着构造逻辑断言：反向指标在 kpi_summary 与 grouped 三行里都必须带
 * 方向折算后的 progress_status，且值与 kpi_dept_summary 一致。
 */
test('C-1 kpi_summary 与 grouped 三行必须带方向感知的 progress_status', () => {
  const svc = require('../src/services/weeklyReportService');
  const src = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '../src/services/weeklyReportService.js'), 'utf8',
  );

  // 结构断言：kpiSummary 的 map 里必须调用 paceOf，且 reportTimeProgress 要在它之前算出来
  const idxTimeProgress = src.indexOf('const reportTimeProgress =');
  const idxKpiSummary = src.indexOf('const kpiSummary = excludeArchivedKpis');
  assert.ok(idxTimeProgress > 0 && idxKpiSummary > 0, '两处锚点都应存在');
  assert.ok(
    idxTimeProgress < idxKpiSummary,
    'reportTimeProgress 必须在 kpiSummary 之前计算，否则各行拿不到时间进度、带不上状态',
  );
  const mapBody = src.slice(idxKpiSummary, idxKpiSummary + 1400);
  assert.ok(
    /\.\.\.paceOf\(kpi\.indicator_name/.test(mapBody),
    'kpi_summary 每行必须展开 paceOf，导出件才不会退回按原始完成率着色',
  );
  // row1 是手工字面量，也必须补
  const idxRow1 = src.indexOf("label: '部门 GMV'");
  assert.ok(idxRow1 > 0, 'row1 锚点应存在');
  assert.ok(
    /\.\.\.paceOf\('GMV'/.test(src.slice(idxRow1 - 400, idxRow1 + 400)),
    'row1 手工字面量同样要带 paceOf',
  );

  // 行为断言：反向指标的判定与 kpi_dept_summary 同源
  const pace = svc.__private ? svc.__private.paceOf : null;
  if (pace) {
    const good = pace('客诉率', 2, 5, 40, 67);
    const bad = pace('客诉率', 15, 5, 300, 67);
    assert.equal(good.progress_status, 'ahead', '客诉率 2%/5% 是超前');
    assert.equal(bad.progress_status, 'behind', '客诉率 15%/5% 是落后');
  }
});
