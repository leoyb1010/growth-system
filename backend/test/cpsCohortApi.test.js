/**
 * CPS 队列预测接口 · 参数守卫与研究台契约（2026-09-03 一期）
 * ------------------------------------------------------------------
 * 三类回归：
 *  1. NaN / 越界参数必须 400 明说，不得静默忽略（静默会让人以为人工口径生效了），
 *     更不得原样进 where —— `channel_id = NaN` 在 SQLite 上是「no such column: NaN」→ 500。
 *  2. 错误响应不回传 err.message 原文（Sequelize 的错误里带列名与约束片段）。
 *  3. cohorts 台账接入研究台后，仍然走同一套渠道账号拒绝 / 保护字段 / 校验规则。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const SRC = path.join(__dirname, '../src');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

const cpsController = require('../src/controllers/cpsController');
const research = require('../src/controllers/cpsResearchController');
const { _internal: cohortInternal } = require('../src/services/cpsCohortForecastService');

/** 最小 res 桩：记录 status / json */
function fakeRes() {
  const r = { statusCode: 200, body: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}
function adminReq(query) {
  return {
    query,
    user: { id: 1, username: 'admin' },
    access: { role: 'admin', username: 'admin', permissions: ['cps.read', 'cps.admin'] },
    dataScope: { type: 'all', where: {} },
  };
}

/* --------------------------- 参数守卫 --------------------------- */

test('as_of 必须是 YYYY-MM-DD，否则 400（不得让脏值走到 where 里）', async () => {
  const res = fakeRes();
  await cpsController.getCohortForecast(adminReq({ as_of: '2026/09/02' }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /YYYY-MM-DD/);
});

test('覆盖值越界/非数字一律 400 明说，不静默忽略', async () => {
  for (const [q, re] of [
    [{ keep: 'abc' }, /keep 必须是数字/],
    [{ keep: 1.5 }, /keep 需在/],
    [{ retention: 0.1 }, /retention 需在/],
    [{ arpu_new: -1 }, /arpu_new 需在/],
    [{ new_sign_monthly: '2026-13-01:100' }, /YYYY-MM/],
    [{ new_sign_monthly: '2026-10:abc' }, /数值不合法/],
    [{ horizon_months: 0 }, /horizon_months/],
    [{ horizon_months: 99 }, /horizon_months/],
    [{ horizon_months: 1.5 }, /horizon_months/],
    [{ pause_from: '2026-9' }, /pause_from/],
    // 维度 id 静默忽略比 500 更坏：用户以为筛了渠道，看到的其实是全量
    [{ channel_ids: 'NaN' }, /channel_ids 必须是正整数/],
    [{ product_ids: 'abc' }, /product_ids 必须是正整数/],
    [{ pay_channel_ids: '-1' }, /pay_channel_ids 必须是正整数/],
  ]) {
    const res = fakeRes();
    await cpsController.getCohortForecast(adminReq(q), res);
    assert.equal(res.statusCode, 400, `${JSON.stringify(q)} 应当 400，实际 ${res.statusCode}`);
    assert.match(res.body.message, re, `${JSON.stringify(q)} 的报错文案不对：${res.body.message}`);
  }
});

test('渠道 id 传脏值不会进 where（parseIds 只收正整数）', () => {
  // 服务层守卫：'NaN' / 'abc' / 负数 / 小数 全部被丢弃，不会拼出 channel_id = NaN
  assert.deepEqual(cohortInternal.parseIds('NaN,abc,-2,3.7,5'), [5]);
});

test('只读观察者（cps_channel_viewer）拿不到队列预测', async () => {
  const res = fakeRes();
  const req = {
    query: {},
    user: { id: 9, username: 'guben_viewer' },
    access: { role: 'cps_channel_viewer', username: 'guben_viewer', cpsCountOnly: true, cpsDataScopeType: 'cps_channel' },
    dataScope: { type: 'cps_channel', value: 3, countOnly: true, where: { channel_id: 3 } },
  };
  await cpsController.getCohortForecast(req, res);
  assert.equal(res.statusCode, 403);
});

test('错误响应不回传 err.message 原文（走 clientError 收敛）', () => {
  const s = read('controllers/cpsController.js');
  const i = s.indexOf('async function getCohortForecast');
  const body = s.slice(i, s.indexOf('async function getMetrics', i));
  assert.ok(/clientErrorMessage\(err, '获取CPS队列预测失败'\)/.test(body),
    '兜底文案必须走 clientErrorMessage，不能直接回 err.message');
  assert.ok(!/error\(res, err\.message\)/.test(body), '不得直接把 err.message 回给客户端');
});

/* --------------------------- 研究台 cohorts --------------------------- */

test('研究台 REGISTRY 已接入 cohorts，且沿用同一套权限与保护字段', () => {
  const s = read('controllers/cpsResearchController.js');
  assert.ok(/cohorts:\s*\{[\s\S]{0,200}table:\s*'cps_renewal_cohorts'/.test(s), 'REGISTRY 缺少 cohorts');
  // 权限没有为它开小门：仍然是同一个 denyChannel / isWriteAllowed / stripProtected
  assert.ok(!/cohorts[\s\S]{0,400}denyChannel\s*=\s*\(\)\s*=>\s*false/.test(s), 'cohorts 不得绕过渠道账号拒绝');
});

test('cohorts 字段校验：期数 ≥1、计数不许为负、签约月不许是未来月', () => {
  const v = research._internal.validateFields;
  assert.equal(v('cohorts', { cohort_month: '2026-07', period_no: 1, paid_count: 100 }), null);
  assert.match(v('cohorts', { period_no: 0 }), /period_no/);
  assert.match(v('cohorts', { period_no: 1.5 }), /整数/);
  assert.match(v('cohorts', { paid_count: -1 }), /不能小于/);
  assert.match(v('cohorts', { cohort_month: '2026/07' }), /YYYY-MM/);
  assert.match(v('cohorts', { cohort_month: '2099-01' }), /未来月份/);
  // 负的 paid_count 会让存活率变负 → 队列曲线直接崩，这条必须守住
  assert.match(v('cohorts', { paid_count: -5 }), /paid_count/);
});

test('迁移 011 幂等且不删数据（只增索引，遇重复键跳过）', () => {
  const s = fs.readFileSync(path.join(SRC, 'migrations/migrations.js'), 'utf8');
  const i = s.indexOf("id: '011_cps_renewal_cohorts_index'");
  assert.ok(i > 0, '缺少 011 迁移');
  // 只截 011 自己那一段：012 的注释里写了别的迁移的事故复盘（含 DROP 字样），
  // 跨段截取会把它们算进来变成假红。
  const body = s.slice(i, s.indexOf('// ----', i));
  assert.ok(/tableExists\(sequelize, 'cps_renewal_cohorts'\)/.test(body), '必须先探测表存在');
  assert.ok(/indexExists\(sequelize, uniqName\)/.test(body), '必须先探测索引存在（幂等）');
  assert.ok(/CREATE UNIQUE INDEX IF NOT EXISTS/.test(body));
  assert.ok(/COALESCE\(channel_id, 0\)/.test(body), 'NULL 维度必须 COALESCE，否则唯一键形同虚设');
  assert.ok(!/DROP|DELETE FROM|ALTER TABLE .* DROP/i.test(body), '迁移只增不删');
});
