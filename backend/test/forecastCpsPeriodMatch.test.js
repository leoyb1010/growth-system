const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const time = require(path.join(root, 'backend/src/utils/timeProgress'));
const gmv = require(path.join(root, 'backend/src/utils/gmvComposition'));
const direction = require(path.join(root, 'backend/src/utils/indicatorDirection'));
class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : ['2026-09-20T04:00:00Z'])); } }
function dashboard({ cps = true, cpsQuarter = 'Q3' } = {}) {
  const perYear = year => ['Q1','Q2','Q3','Q4'].map((quarter, i) => ({
    id: i+1, indicator_name: 'CPS GMV', quarter, unit: '万元', target: 100, actual: 100, dept_id: 900, year,
  }));
  const ranges = {
    current_quarter: ['2026-07-01','2026-09-30'], next_quarter: ['2026-10-01','2026-12-31'],
    half_year: ['2026-07-01','2026-12-31'], full_year: ['2026-01-01','2026-12-31'],
  };
  if (cpsQuarter === 'Q2') ranges.current_quarter = ['2026-04-01', '2026-06-30'];
  const mocks = {
    '../models': { Kpi: { findAll: async ({where}) => perYear(where.year) }, Department: { findAll: async () => [] } },
    '../utils/timeProgress': time, '../utils/gmvComposition': gmv, '../utils/indicatorDirection': direction,
    '../utils/indicatorLifecycle': { excludeArchived: rows => rows },
    '../utils/businessDate': require('../src/utils/businessDate'),
    './kpiHistoryService': { getKpiActualAsOfMap: async () => null },
    './forecastAccuracyService': { getCalibration: async () => null },
    './forecastBacktestService': { getResidualModel: async () => null },
    './cpsForecastService': { getForecast: async () => ({ insufficient_data: !cps, as_of: '2026-09-19',
      model: {}, horizons: Object.entries(ranges).map(([key,[start,end]]) => ({ key, range: {start,end},
        baseline: {p25: 8000000, p50: 9000000, p75: 10000000}, confidence: 'medium' })),
    }) },
  };
  const module = { exports: {} };
  const source = process.env.FORECAST_REVIEW_BASELINE === '1'
    ? require('node:child_process').execFileSync('git', ['show', 'HEAD:backend/src/services/dashboardForecastService.js'], {cwd:root,encoding:'utf8'})
    : fs.readFileSync(path.join(root,'backend/src/services/dashboardForecastService.js'),'utf8');
  vm.runInNewContext(source, {
    module, Date: FixedDate, console,
    require(id) { if (!(id in mocks)) throw new Error('Unapproved dependency '+id); return mocks[id]; },
  });
  return module.exports;
}
// 2026-10 业务拍板「手工为主」：CPS GMV 卡一律按手工 KPI，日流速模型只进「CPS 联动（参考）」。
test('CPS daily model never overrides the manual CPS GMV KPI card; it only feeds the reference block', async () => {
  const control = await dashboard({cps:false}).getForecast({year:2026});
  const result = await dashboard().getForecast({year:2026});
  const fy = result.indicators[0].horizons.find(h=>h.key==='full_year').p50;
  assert.notEqual(fy, 900, 'CPS 日模型（9,000,000 元 = 900 万）不得覆盖手工 KPI 卡');
  assert.equal(fy, control.indicators[0].horizons.find(h=>h.key==='full_year').p50);
  assert.equal(result.indicators[0].basis.applied_model, undefined);
  assert.equal(result.cps_linkage.reference_only, true);
});
test('past year cannot be overwritten by current-year CPS forecast', async () => {
  const result = await dashboard().getForecast({year:2025});
  assert.equal(result.year,2025);
  assert.equal(result.indicators[0].horizons.find(h=>h.key==='full_year').p50,400);
});
test('future-year output cannot reuse current-year CPS forecast', async () => {
  const ordinary = await dashboard({cps:false}).getForecast({year:2027});
  const result = await dashboard().getForecast({year:2027});
  assert.equal(result.indicators[0].horizons.find(h=>h.key==='full_year').p50,
    ordinary.indicators[0].horizons.find(h=>h.key==='full_year').p50);
});

test('same year stale-quarter preserves KPI quarter and probability while matching annual override remains valid', async () => {
  const control = await dashboard({cps:false}).getForecast({year:2026});
  const result = await dashboard({cpsQuarter:'Q2'}).getForecast({year:2026});
  const ci = control.indicators[0], ri = result.indicators[0];
  assert.equal(ri.horizons.find(h=>h.key==='current_quarter').p50,ci.horizons.find(h=>h.key==='current_quarter').p50);
  assert.equal(JSON.stringify(ri.achievement.current_quarter),JSON.stringify(ci.achievement.current_quarter));
  assert.equal(ri.horizons.find(h=>h.key==='full_year').p50,ci.horizons.find(h=>h.key==='full_year').p50);
  assert.equal(result.cps_linkage.horizons.some(h=>h.key==='current_quarter'),false);
});
test('missing or mismatched range is never accepted as a calendar match', { skip: process.env.FORECAST_REVIEW_BASELINE === '1' }, () => {
  const match = dashboard()._internal.matchingCpsPeriods;
  assert.equal(match({horizons:[{key:'full_year',baseline:{p50:1}}]}, {year:2026,cqIdx:2}),null);
  assert.equal(match({horizons:[{key:'current_quarter',range:{start:'2026-07-01',end:'2026-09-29'},baseline:{p50:1}}]}, {year:2026,cqIdx:2}),null);
  const next = match({horizons:[{key:'next_quarter',range:{start:'2027-01-01',end:'2027-03-31'},baseline:{p50:1}}]}, {year:2026,cqIdx:3});
  assert.equal(next.horizons.length,1);
});
