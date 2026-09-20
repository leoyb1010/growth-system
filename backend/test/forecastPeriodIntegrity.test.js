const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const gmv = require('../src/utils/gmvComposition');
const root = path.resolve(__dirname, '../..');
const Op = { between: Symbol('between'), lte: Symbol('lte'), gte: Symbol('gte'), in: Symbol('in') };
function load(name, mocks) {
  const relative = `backend/src/services/${name}.js`;
  const source = process.env.FORECAST_REVIEW_BASELINE === '1'
    ? execFileSync('git', ['show', `HEAD:${relative}`], { cwd: root, encoding: 'utf8' })
    : fs.readFileSync(path.join(root, relative), 'utf8');
  const module = { exports: {} };
  vm.runInNewContext(source, { module, console, Date, require(id) {
    if (!(id in mocks)) throw new Error(`Unexpected real dependency: ${id}`);
    return mocks[id];
  } }, { filename: relative });
  return module.exports;
}
const rowsFor = (dept, indicator = 'synthetic-sales') => ['Q1', 'Q2', 'Q3', 'Q4'].map(quarter => ({
  dept_id: dept, indicator_name: indicator, quarter, actual: 100,
}));
async function annual(rows, scope = {}) {
  const api = load('forecastAccuracyService', {
    sequelize: { Op }, '../utils/gmvComposition': gmv,
    '../models': { Kpi: { findAll: async ({ where }) => rows.filter(r => where.dept_id == null || Number(r.dept_id) === Number(where.dept_id)) } },
  });
  return api._internal.actualFor({ scope_type: 'company', indicator: 'synthetic-sales', year: 2025, ...scope });
}
test('annual actual requires all four quarters per contributor, not a union of partial contributors', async () => {
  assert.equal(await annual(rowsFor(901)), 400);
  assert.equal(await annual(rowsFor(901).slice(0, 1)), null);
  assert.equal(await annual([...rowsFor(901).slice(0, 2), ...rowsFor(902).slice(2)]), null);
  assert.equal(await annual([...rowsFor(901), ...rowsFor(902)]), 800);
});
test('annual actual accepts explicit zero but rejects unknown and nonfinite observations', async () => {
  for (const actual of [0, '0']) {
    assert.equal(await annual(rowsFor(901).map(r => ({ ...r, actual }))), 0);
  }
  for (const actual of [null, undefined, '', ' ', NaN, Infinity, 'not-a-number']) {
    const rows = rowsFor(901); rows[2].actual = actual;
    assert.equal(await annual(rows), null, `must reject ${String(actual)}`);
  }
});
test('annual GMV requires every canonical contributor even if absent the whole year', async () => {
  const rows = gmv.DEPT_TOTAL_INCLUDED_DEPT_IDS.flatMap(id => rowsFor(id, 'GMV'));
  assert.equal(await annual(rows, { indicator: 'GMV' }), rows.length * 100);
  assert.equal(await annual(rows.filter(r => r.dept_id !== gmv.DEPT_TOTAL_INCLUDED_DEPT_IDS[0]), { indicator: 'GMV' }), null);
  assert.equal(await annual([...rows, ...rowsFor(9999, 'GMV')], { indicator: 'GMV' }), rows.length * 100);
});
test('department annual actual stays scoped to its own contributor', async () => {
  assert.equal(await annual([...rowsFor(901), ...rowsFor(902).slice(0, 1)], { scope_type: 'dept', scope_id: 901 }), 400);
});
function cohort(models = {}) {
  return load('cpsCohortForecastService', {
    sequelize: { Op, fn: (...args) => args, col: name => name }, '../models': models,
    './cpsRetentionModel': { estimateRetention: async () => ({ monthly_retention: 0.7 }) },
  });
}
for (const day of ['2026-09-29', '2026-09-30', '2026-10-01', '2026-12-31', '2027-01-01']) {
  test(`cohort main entry preserves reference period ${day}`, async () => {
    const [year, month] = day.split('-').map(Number);
    const api = cohort({ CpsDailyMetric: {
      findOne: async () => ({ d: day }),
      findAll: async ({ attributes }) => {
        const aliases = attributes.filter(Array.isArray).map(a => a[1]);
        if (aliases.includes('total')) return [{ total: 0, tagged: 0 }];
        if (aliases.includes('n')) return [{ stat_date: day, n: 100 }];
        // Two preceding months and reference month, synthetic aggregated rows only.
        return [-2, -1, 0].map(offset => {
          const date = new Date(Date.UTC(year, month - 1 + offset, 1));
          const ym = date.toISOString().slice(0, 7);
          return { stat_date: offset === 0 ? day : `${ym}-28`, new_sign_count: 100,
            new_sign_amount: 5000, renewal_count: 100, renewal_amount: 4000,
            actual_amount: 9000, new_refund_count: 10 };
        });
      },
    } });
    const result = await api.getCohortForecast({ as_of: day, include_by_channel: false });
    assert.equal(result.insufficient_data, false);
    const q = Math.floor((month - 1) / 3);
    const wantedMonths = [1, 2, 3].map(n => `${year}-${String(q * 3 + n).padStart(2, '0')}`);
    const expected = result.monthly.filter(r => wantedMonths.includes(r.month)).reduce((sum, r) => sum + r.total_gmv, 0);
    assert.equal(result.quarters.find(r => r.key === 'current_quarter').total_gmv, Math.round(expected * 100) / 100);
    const expectedYear = result.monthly.filter(r => r.month.startsWith(`${year}-`)).reduce((sum, r) => sum + r.total_gmv, 0);
    assert.equal(result.quarters.find(r => r.key === 'full_year').total_gmv, Math.round(expectedYear * 100) / 100);
  });
}
