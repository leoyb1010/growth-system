const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Department, Kpi, ForecastSnapshot } = require('../src/models');
const { getAccuracy } = require('../src/services/forecastAccuracyService');

test.before(async () => {
  await sequelize.sync({ force: true });
  const dept = await Department.create({ name: '合成部门' });
  const other = await Department.create({ name: '其他部门' });
  const quarters = ['Q1', 'Q2', 'Q3', 'Q4'];
  for (const year of [2022, 2023, 2024]) {
    await Kpi.bulkCreate(quarters.flatMap(quarter => [
      { dept_id: dept.id, year, quarter, indicator_name: '收入', actual: 100 },
      { dept_id: other.id, year, quarter, indicator_name: '收入', actual: 900 },
      { dept_id: dept.id, year, quarter, indicator_name: '成本', actual: 20 },
    ]));
  }
  const snap = (date, fields) => ({
    scope_type: 'dept', scope_id: dept.id, indicator: '收入', model_version: 'v8',
    snapshot_date: date, year: Number(date.slice(0, 4)), ...fields,
  });
  await ForecastSnapshot.bulkCreate([
    snap('2022-12-30', { p50_year: 440 }),
    snap('2023-06-30', { horizons_json: '{"horizons":[{"key":"next_quarter","baseline":{"p50":80}}]}' }),
    snap('2023-12-31', { p50_quarter: 80, p50_year: 400, horizons_json: '{"horizons":[{"key":"next_quarter","p50":110}]}' }),
    snap('2024-01-01', { p50_quarter: 110, p50_year: 360 }),
    snap('2024-02-15', { p50_quarter: 999, p50_year: 999, model_version: 'v4' }),
    snap('2024-02-16', { p50_quarter: 100, horizons_json: 'malformed' }),
    snap('2024-03-31', { p50_quarter: 22, indicator: '成本' }),
    snap('2025-01-01', { model_version: 'v11', p50_quarter: 999 }),
  ]);
});
test.after(() => sequelize.close());

const accuracy = indicator => getAccuracy({ scope_type: 'dept', scope_id: 1, indicator, year: 2024 });

test('跨年三个视界共用一次 KPI 和一次区间快照查询，版本取自区间外最新快照', async () => {
  const sql = [];
  const logging = sequelize.options.logging;
  sequelize.options.logging = stmt => sql.push(stmt);
  try {
    const [income, costs] = await Promise.all([accuracy('收入'), accuracy('成本')]);
    assert.equal(sql.length, 6);
    assert.equal(sql.filter(q => /FROM .kpis./i.test(q)).length, 2);
    assert.equal(income.model_version, 'v11');
    assert.equal(income.excluded_samples, 1);
    assert.equal(income.insufficient_samples, false);
    assert.deepEqual(income.quarters.map(q => [q.year, q.quarter, q.actual, q.samples, q.mape_pct]),
      [[2024, 'Q1', 100, 2, 5], [2023, 'Q4', 100, 1, 20]]);
    assert.deepEqual(income.buckets.map(b => b.samples), [1, 1, 1]);
    assert.equal(income.overall_mape_pct, 10);
    assert.equal(income.by_horizon.next_quarter.samples, 2);
    assert.equal(income.by_horizon.next_quarter.mape_pct, 15);
    assert.equal(income.by_horizon.full_year.samples, 3);
    assert.equal(income.by_horizon.full_year.mape_pct, 6.67);
    assert.equal(costs.samples, 1);
    assert.equal(costs.overall_mape_pct, 10);
    assert.equal(costs.insufficient_samples, true);
    assert.equal(costs.by_horizon.full_year.mape_pct, null);
  } finally {
    sequelize.options.logging = logging;
  }
});

test('没有快照时保留早退契约，CPS 和空指标不进入回测', async () => {
  for (const result of [await accuracy('未知'), await accuracy(''), await getAccuracy({ scope_type: 'cps', indicator: '收入' })]) {
    assert.equal(result.model_version, null);
    assert.equal(result.samples, 0);
    assert.equal(result.overall_mape_pct, null);
    assert.deepEqual(result.by_horizon, {});
  }
});
