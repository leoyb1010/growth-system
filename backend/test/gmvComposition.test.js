/**
 * GMV 口径回归测试
 * ------------------------------------------------------------------
 * 这块口径已出过三次生产问题，锁死三条不变量：
 *  1. 部门 GMV 总计（2026-08-07 目标公式）= 拓展组 GMV + 学习会员GMV，
 *     运营组移出总计（目标与实际同口径），不重不漏。
 *  2. 运营组 GMV 手工录入，任何重算都不得改写它（曾被反复清零）。
 *  3. 拓展组 GMV 由构成行派生，且 CPS 行虽记在运营组名下也要计入拓展组。
 */

const test = require('node:test');
const assert = require('node:assert');

const {
  GMV_COMPOSITION, COMPOSED_DEPT_IDS, DEPT_TOTAL_EXTRA_INDICATORS, DEPT_TOTAL_EXCLUDED_DEPT_IDS,
  isDerivedGmvRow, sumExtraGmvIndicators, isDeptInGmvTotal,
} = require('../src/utils/gmvComposition');

test('运营组 GMV 不再由系统派生（手工录入，不会被重算冲掉）', () => {
  assert.ok(!COMPOSED_DEPT_IDS.includes(2), '运营组不应在受管部门集合内');
  assert.strictEqual(isDerivedGmvRow(2, 'GMV'), false, '运营组 GMV 应可手工编辑');
  assert.strictEqual(GMV_COMPOSITION[2], undefined, '运营组不应再配置构成');
});

test('拓展组 GMV 仍由构成行派生，且包含记在运营组名下的 CPS GMV', () => {
  assert.strictEqual(isDerivedGmvRow(1, 'GMV'), true);
  const names = GMV_COMPOSITION[1].map(c => c.indicator);
  assert.ok(names.includes('CPS GMV'), 'CPS GMV 必须计入拓展组');
  assert.ok(GMV_COMPOSITION[1].every(c => c.inTarget), '拓展组构成目标口径应一致计入');
});

test('学习会员GMV 是独立业务线，不隶属任何部门汇总行', () => {
  assert.ok(DEPT_TOTAL_EXTRA_INDICATORS.includes('学习会员GMV'));
  // 不能同时出现在某部门的构成里，否则部门总计会重复计入
  for (const deptId of COMPOSED_DEPT_IDS) {
    const names = GMV_COMPOSITION[deptId].map(c => c.indicator);
    for (const extra of DEPT_TOTAL_EXTRA_INDICATORS) {
      assert.ok(!names.includes(extra), `${extra} 不应同时作为部门${deptId}的构成行（会重复计入）`);
    }
  }
});

test('sumExtraGmvIndicators 只挑独立业务线求和', () => {
  const rows = [
    { indicator_name: 'GMV', target: 1976.15, actual: 711.52 },
    { indicator_name: '学习会员GMV', target: 800, actual: 480.75 },
    { indicator_name: '私域（语培）GMV', target: 60, actual: 10 },
    { indicator_name: '订单总量', target: 40, actual: 27.41 },
  ];
  assert.deepStrictEqual(sumExtraGmvIndicators(rows), { target: 800, actual: 480.75 });
});

test('sumExtraGmvIndicators 兼容周报的 indicator 字段名，且空输入安全', () => {
  assert.deepStrictEqual(
    sumExtraGmvIndicators([{ indicator: '学习会员GMV', target: 100, actual: 50 }]),
    { target: 100, actual: 50 }
  );
  assert.deepStrictEqual(sumExtraGmvIndicators([]), { target: 0, actual: 0 });
  assert.deepStrictEqual(sumExtraGmvIndicators(null), { target: 0, actual: 0 });
});

test('运营组移出总计：isDeptInGmvTotal 判定', () => {
  assert.ok(DEPT_TOTAL_EXCLUDED_DEPT_IDS.includes(2), '运营组(2)应在移出集合内');
  assert.strictEqual(isDeptInGmvTotal(2), false, '运营组不计入总计');
  assert.strictEqual(isDeptInGmvTotal('2'), false, '字符串 dept_id 同样判定');
  assert.strictEqual(isDeptInGmvTotal(1), true, '拓展组计入总计');
  assert.strictEqual(isDeptInGmvTotal(99), true, '未知部门默认计入');
});

test('部门 GMV 总计（2026-08-07 目标公式）：拓展组 + 学习会员，运营组移出，拆分行不重复', () => {
  // 2026 Q3 真实数据形状
  const rows = [
    { dept_id: 1, indicator_name: 'GMV', target: 1976.15, actual: 711.52 }, // 派生
    { dept_id: 2, indicator_name: 'GMV', target: 240, actual: 120 },        // 手工，移出总计
    { dept_id: 2, indicator_name: '学习会员GMV', target: 800, actual: 480.75 },
    { dept_id: 2, indicator_name: 'CPS GMV', target: 1666.05, actual: 681.52 }, // 已并入拓展组，不得重复计
  ];
  const deptGmv = rows.filter(r => r.indicator_name === 'GMV' && isDeptInGmvTotal(r.dept_id));
  const extra = sumExtraGmvIndicators(rows);
  const target = deptGmv.reduce((s, r) => s + r.target, 0) + extra.target;
  const actual = deptGmv.reduce((s, r) => s + r.actual, 0) + extra.actual;

  assert.strictEqual(target, 2776.15, '目标 = 1976.15 + 800（运营组 240 不计入）');
  assert.strictEqual(Number(actual.toFixed(2)), 1192.27, '实际 = 711.52 + 480.75（运营组 120 不计入）');
});
