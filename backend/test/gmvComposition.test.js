/**
 * GMV 口径回归测试（2026-08-23 现行口径）
 * ------------------------------------------------------------------
 * 这块口径已出过多次生产问题,锁死现行不变量：
 *  1. 部门 GMV 总计(目标与实际同口径)= 拓展组 GMV + 私域组 GMV,全部手工录入。
 *  2. 其他业务指标(学习会员GMV/CPS GMV/B端兜底价GMV/私域等)一律独立:
 *     不计入总计、无派生、无兜底求和。
 *  3. 系统不再派生任何 GMV 汇总行——isDerivedGmvRow 恒 false,所有行可手工编辑。
 *  4. 聚合铁律不变:总计只认 exact indicator==='GMV',禁止 includes('GMV')。
 */

const test = require('node:test');
const assert = require('node:assert');

const {
  GMV_COMPOSITION, COMPOSED_DEPT_IDS, DEPT_TOTAL_EXTRA_INDICATORS, DEPT_TOTAL_INCLUDED_DEPT_IDS,
  isDerivedGmvRow, sumExtraGmvIndicators, isDeptInGmvTotal, summarizeQuarterGmvRows,
} = require('../src/utils/gmvComposition');

test('派生逻辑已整体退役:无受管部门,所有 GMV 行可手工编辑', () => {
  assert.deepStrictEqual(COMPOSED_DEPT_IDS, [], '不再有系统派生的部门');
  assert.deepStrictEqual(GMV_COMPOSITION, {}, '构成配置必须为空');
  assert.strictEqual(isDerivedGmvRow(1, 'GMV'), false, '拓展组 GMV 可手工编辑');
  assert.strictEqual(isDerivedGmvRow(2, 'GMV'), false, '私域组 GMV 可手工编辑');
});

test('总计口径只允许拓展组与私域组,新增团队不能自动混入', () => {
  assert.deepStrictEqual(DEPT_TOTAL_INCLUDED_DEPT_IDS, [1, 2]);
  assert.strictEqual(isDeptInGmvTotal(1), true, '拓展组计入');
  assert.strictEqual(isDeptInGmvTotal(2), true, '私域组计入');
  assert.strictEqual(isDeptInGmvTotal(3), false, '其他团队不得自动计入');
});

test('独立业务指标不计入总计:extra 清单为空,sumExtra 恒为 0', () => {
  assert.deepStrictEqual(DEPT_TOTAL_EXTRA_INDICATORS, [], '不再有计入总计的独立业务线');
  const rows = [
    { indicator_name: '学习会员GMV', target: 800, actual: 480 },
    { indicator_name: 'CPS GMV', target: 1666, actual: 681 },
  ];
  assert.deepStrictEqual(sumExtraGmvIndicators(rows), { target: 0, actual: 0 }, '独立指标一律不叠加');
});

test('2026 Q3 部门 GMV 锁定为拓展组+私域组:目标 2216,实际 1583', () => {
  const rows = [
    { dept_id: 1, indicator_name: 'GMV', target: 1976, actual: 975 },            // 拓展组(手工)
    { dept_id: 2, indicator_name: 'GMV', target: 240, actual: 608 },             // 私域组(手工)
    { dept_id: 3, indicator_name: 'GMV', target: 99, actual: 88 },               // 其他团队,不得混入
    { dept_id: 2, indicator_name: '学习会员GMV', target: 800, actual: 480.75 },   // 独立,不计
    { dept_id: 2, indicator_name: 'CPS GMV', target: 1666.05, actual: 681.52 },  // 独立,不计
  ];
  const deptGmv = rows.filter(r => r.indicator_name === 'GMV' && isDeptInGmvTotal(r.dept_id));
  const extra = sumExtraGmvIndicators(rows);
  const target = deptGmv.reduce((s, r) => s + r.target, 0) + extra.target;
  const actual = deptGmv.reduce((s, r) => s + r.actual, 0) + extra.actual;

  assert.strictEqual(Number(target.toFixed(2)), 2216, '目标 = 1976 + 240');
  assert.strictEqual(Number(actual.toFixed(2)), 1583, '实际 = 975 + 608');
  assert.strictEqual(Number(((actual / target) * 100).toFixed(2)), 71.44, '完成率 = 71.44%');
});

test('指标与目标季度卡必须复用部门 GMV 口径，干扰指标与第三部门不得混入', () => {
  const rows = [
    { quarter: 'Q3', dept_id: 1, indicator_name: 'GMV', target: 1976, actual: 975 },
    { quarter: 'Q3', dept_id: 2, indicator_name: 'GMV', target: 240, actual: 608 },
    { quarter: 'Q3', dept_id: 3, indicator_name: 'GMV', target: 99, actual: 88 },
    { quarter: 'Q3', dept_id: 2, indicator_name: 'CPS GMV', target: 1666, actual: 903 },
    { quarter: 'Q3', dept_id: 2, indicator_name: '学习会员GMV', target: 800, actual: 602 },
    { quarter: 'Q3', dept_id: 9, indicator_name: '净利润', target: 369, actual: 300 },
    { quarter: 'Q4', dept_id: 1, indicator_name: 'GMV', target: 1800, actual: 0 },
  ];

  assert.deepStrictEqual(summarizeQuarterGmvRows(rows), [
    { quarter: 'Q1', target: 0, actual: 0 },
    { quarter: 'Q2', target: 0, actual: 0 },
    { quarter: 'Q3', target: 2216, actual: 1583 },
    { quarter: 'Q4', target: 1800, actual: 0 },
  ]);

  assert.deepStrictEqual(summarizeQuarterGmvRows(rows.filter((row) => row.dept_id === 3), { companyView: false }), [
    { quarter: 'Q1', target: 0, actual: 0 },
    { quarter: 'Q2', target: 0, actual: 0 },
    { quarter: 'Q3', target: 99, actual: 88 },
    { quarter: 'Q4', target: 0, actual: 0 },
  ]);
});
