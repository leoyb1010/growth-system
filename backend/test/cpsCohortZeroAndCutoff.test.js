/**
 * 审计 R4 P1-8：CPS 队列模型
 *  1) paid_count = 0 是有效观测（真实零续费），不能被丢弃后回退成几何 r^k；
 *  2) 队列事件（cohort_month + period_no 个月）在 as_of 之后尚未完整观测的行，不得进入队列曲线。
 */
process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sequelize, CpsChannel, CpsProduct, CpsDailyMetric, CpsRenewalCohort } = require('../src/models');
const { _internal, getCohortForecast } = require('../src/services/cpsCohortForecastService');
const { buildCohortCurves, survivalAt, cohortEventMonth, filterCohortRowsForAsOf } = _internal;

test('零续费样本保留：paid_count=0 的期数按 0 存活计，不再回退几何 r^k', () => {
  const curves = buildCohortCurves(
    [
      { cohort_month: '2026-07', period_no: 1, paid_count: 0 },
      { cohort_month: '2026-07', period_no: 2, paid_count: 100 },
    ],
    () => 1000,
  );
  const curve = curves['2026-07'];
  assert.ok(curve, '含零续费观测的队列应形成曲线');
  assert.equal(curve.periods.get(1), 0, '第 1 期实测零续费 = 0');
  assert.equal(curve.periods.get(2), 0.1);
  assert.equal(survivalAt(1, 0.7, curve), 0, '实测 0 不能被几何 r 覆盖');
  assert.equal(survivalAt(2, 0.7, curve), 0.1);
  // 第 2 期之后按末期环比外推（前一期为 0，无法算环比 → 退回全局 r）
  assert.ok(Math.abs(survivalAt(3, 0.7, curve) - 0.1 * 0.7) < 1e-9);
});

test('paid_count 缺失/非法仍跳过（不把未知当零）', () => {
  const curves = buildCohortCurves(
    [
      { cohort_month: '2026-07', period_no: 1, paid_count: null },
      { cohort_month: '2026-07', period_no: 2, paid_count: -5 },
    ],
    () => 1000,
  );
  assert.equal(curves['2026-07'], undefined);
});

test('队列事件月 = cohort_month + period_no；按观察截止日只保留已完整过去的月份', () => {
  assert.equal(cohortEventMonth({ cohort_month: '2026-07', period_no: 1 }), '2026-08');
  assert.equal(cohortEventMonth({ cohort_month: '2026-11', period_no: 2 }), '2027-01');
  assert.equal(cohortEventMonth({ cohort_month: '2026-07', period_no: 0 }), null);
  assert.equal(cohortEventMonth({ cohort_month: 'bad', period_no: 1 }), null);

  const rows = [
    { id: 1, cohort_month: '2026-05', period_no: 1 }, // 事件月 2026-06（已结束）
    { id: 2, cohort_month: '2026-06', period_no: 1 }, // 2026-07
    { id: 3, cohort_month: '2026-06', period_no: 2 }, // 2026-08
    { id: 4, cohort_month: '2026-07', period_no: 1 }, // 2026-08
    { id: 5, cohort_month: '2026-08', period_no: 1 }, // 2026-09（未来）
  ];
  assert.deepEqual(filterCohortRowsForAsOf(rows, '2026-07-15').map((r) => r.id), [1]);
  assert.deepEqual(filterCohortRowsForAsOf(rows, '2026-07-31').map((r) => r.id), [1, 2]);
  assert.deepEqual(filterCohortRowsForAsOf(rows, '2026-08-30').map((r) => r.id), [1, 2]);
  assert.deepEqual(filterCohortRowsForAsOf(rows, '2026-08-31').map((r) => r.id), [1, 2, 3, 4]);
});

const daysIn = (m) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm, 0)).getUTCDate(); };
async function seedMonth(month, { newPerDay, renewPerDay }) {
  const price = 49.9;
  const rows = [];
  for (let d = 1; d <= daysIn(month); d += 1) {
    const ns = newPerDay; const rc = renewPerDay; const nr = Math.round(ns * 0.16);
    const asr = Math.round((ns + rc) * 0.2);
    rows.push({
      stat_date: `${month}-${String(d).padStart(2, '0')}`, channel_id: 1, product_id: 1,
      new_sign_count: ns, new_refund_count: nr, renewal_count: rc,
      renewal_refund_count: 0, after_sale_refund_count: asr, unit_price: price,
      new_sign_amount: ns * price, new_refund_amount: nr * price,
      renewal_amount: rc * price, renewal_refund_amount: 0,
      actual_count: ns + rc - asr, actual_amount: (ns + rc - asr) * price,
    });
  }
  await CpsDailyMetric.bulkCreate(rows);
}

test('getCohortForecast 集成：as_of 之后未观测的队列行不进入曲线，零续费行保留', async () => {
  await sequelize.sync({ force: true });
  await CpsChannel.create({ id: 1, code: 'ch1', name: '渠道一', status: 'active' });
  await CpsProduct.create({ id: 1, code: 'pr1', name: '产品一', unit_price: 49.9, status: 'active' });
  await seedMonth('2026-05', { newPerDay: 2000, renewPerDay: 7000 });
  await seedMonth('2026-06', { newPerDay: 2000, renewPerDay: 7000 });
  await seedMonth('2026-07', { newPerDay: 2000, renewPerDay: 7000 });
  await seedMonth('2026-08', { newPerDay: 1000, renewPerDay: 7000 }); // 8 月只保留到 8-05 之前的行
  await CpsDailyMetric.destroy({ where: { stat_date: { [require('sequelize').Op.gt]: '2026-08-05' } } });

  await CpsRenewalCohort.bulkCreate([
    { cohort_month: '2026-05', period_no: 1, channel_id: 1, product_id: 1, paid_count: 0 },      // 事件月 06，已完整过去
    { cohort_month: '2026-06', period_no: 1, channel_id: 1, product_id: 1, paid_count: 1500 },   // 事件月 07，已完整过去
    { cohort_month: '2026-07', period_no: 1, channel_id: 1, product_id: 1, paid_count: 9999 },   // 事件月 08，8-05 时未完成
    { cohort_month: '2026-08', period_no: 1, channel_id: 1, product_id: 1, paid_count: 1 },      // 事件月 09，未来
  ]);

  const fc = await getCohortForecast({ as_of: '2026-08-05' });
  assert.equal(fc.as_of, '2026-08-05');
  assert.equal(fc.params.cohort_table_rows, 2, '只取事件月已完整过去的 2 行');
  assert.deepEqual([...fc.params.cohort_months_with_curve].sort(), ['2026-05', '2026-06']);
  await sequelize.close();
});
