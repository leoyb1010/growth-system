/**
 * 录入边界 —— 2026-08-20 对抗审计 M1/M2 的回归护栏。
 * ---------------------------------------------------------------------------
 * 两条都是「界面上限制了、直接调接口就能存进去」的类型：
 *   M1 客诉日期可填 2027-01-01 且服务端照收 —— 手滑把 2026 敲成 2027 的行
 *      会安静潜伏到明年才进滚动窗口，届时既算不进当期客诉率、又无从追溯。
 *   M2 KPI 目标值可存 -99999.5 —— 负目标会让完成率、时间进度对照、
 *      主控台 HeroBand 的聚合口径一并算出荒谬值。
 * 服务端必须自己把门，因为界面限制对 API 调用者不存在。
 */
const test = require('node:test');
const assert = require('node:assert');

process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const { _internal: research } = require('../src/controllers/cpsResearchController');
const { _internal: kpi } = require('../src/controllers/kpiController');

const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const plusDays = (n) => {
  const d = new Date(Date.now() + n * 86400000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

test('M1 客诉日期不许是未来（今天与过去照常放行）', () => {
  const V = (p) => research.validateFields('complaints', p);
  assert.ok(V({ stat_date: '2027-01-01', complaint_count: 1 }), '未来日期必须被拒');
  assert.ok(V({ stat_date: plusDays(1), complaint_count: 1 }), '明天也是未来');
  assert.strictEqual(V({ stat_date: today(), complaint_count: 1 }), null, '今天必须放行');
  assert.strictEqual(V({ stat_date: '2026-01-01', complaint_count: 1 }), null, '过去必须放行');
  assert.ok(V({ stat_date: '2026/01/01' }), '格式不对要拒，不能当成有效日期');
  // 不传日期时不该因为这条规则被拦（有的是只改数量的局部更新）
  assert.strictEqual(V({ complaint_count: 2 }), null);
});

test('M1 客诉数量边界仍然有效（负数与小数一律拒）', () => {
  const V = (p) => research.validateFields('complaints', p);
  assert.ok(V({ complaint_count: -1 }), '负客诉数会把滚动客诉率算低、抑制该买的对冲');
  assert.ok(V({ complaint_count: 1.5 }));
  assert.strictEqual(V({ complaint_count: 0 }), null, '0 是合法值，不能当空值拒掉');
});

test('M2 KPI 目标/完成值不许为负', () => {
  const B = kpi.checkNumericBounds;
  assert.ok(B({ target: -99999.5 }), '负目标值必须被拒');
  assert.ok(B({ actual: -1 }));
  assert.strictEqual(B({ target: 0, actual: 0 }), null, '0 合法');
  assert.strictEqual(B({ target: 2216, actual: 1451 }), null);
  assert.ok(B({ target: 'abc' }), '非数字要拒');
  // 局部更新只传 actual 时不该被 target 缺失连累
  assert.strictEqual(B({ actual: 5 }), null);
});

test('L6 年份必须在合理区间（1800 查得出空结果却没有任何提示）', () => {
  const B = kpi.checkNumericBounds;
  assert.ok(B({ year: 1800 }), '1800 必须被拒');
  assert.ok(B({ year: 2101 }));
  assert.ok(B({ year: 2026.5 }), '年份必须是整数');
  assert.strictEqual(B({ year: 2026 }), null);
  assert.strictEqual(B({ year: 2020 }), null);
  assert.strictEqual(B({ year: 2100 }), null);
  assert.strictEqual(B({}), null, '不传年份走默认值，不该被拦');
});
