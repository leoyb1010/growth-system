const test = require('node:test');
const assert = require('node:assert/strict');
const { MODEL_VERSION, comparableVersions } = require('../src/services/forecastSnapshotService');
const { CPS_COHORT_MODEL_VERSION } = require('../src/services/cpsCohortForecastService');
const { _internal: { computeMetric } } = require('../src/services/forecastAlertService');
// v11（2026-10-17）：跨年先验补录外推，聚合口径不变 → 仍在 gen2
test('v11 keeps the canonical generation (aggregation unchanged); cohort model untouched', () => {
  assert.equal(MODEL_VERSION, 'v11');
  assert.equal(CPS_COHORT_MODEL_VERSION, 'cohort-v1.1');
  assert.deepEqual(comparableVersions('v11'), ['v5', 'v6', 'v7', 'v8', 'v9', 'v10', 'v11']);
  assert.deepEqual(comparableVersions('v10'), ['v5', 'v6', 'v7', 'v8', 'v9', 'v10', 'v11']);
  assert.ok(comparableVersions('v8').includes('v10'));
  assert.ok(!comparableVersions('v10').includes('v4'));
  assert.deepEqual(comparableVersions('unknown-version'), ['unknown-version']);
});
// 2026-10 P1-8：趋势告警只比同一版本（9/4 v8 上线当天 7 条假下修）。换版后的基准由 findTrendBase 改用新版首份快照。
test('v10 trend compares only the same model version, same quarter', () => {
  const snap = (version, quarter, p50) => ({model_version:version,p50_year:p50,
    horizons_json:JSON.stringify({basis:{current_quarter:quarter}})});
  assert.equal(computeMetric('p50_year_drop_pct',snap('v10','Q3',90),snap('v10','Q3',100)).value,10);
  assert.equal(computeMetric('p50_year_drop_pct',snap('v10','Q3',90),snap('v9','Q3',100)),null, '同世代但换了版本：不比');
  assert.equal(computeMetric('p50_year_drop_pct',snap('v10','Q3',90),snap('v4','Q3',100)),null);
  assert.equal(computeMetric('p50_year_drop_pct',snap('v10','Q4',90),snap('v10','Q3',100)),null);
});
test('v9 accuracy retains v8 samples and excludes v4 samples', async (t) => {
  // Freeze the rolling six-quarter window; this contract must not age out on October 1.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-20T04:00:00Z') });
  const between = Symbol('between');
  const snapshots = ['v8','v4'].flatMap(model_version => ['2025-01-10','2025-01-11','2025-01-12'].map(snapshot_date => ({
    model_version,snapshot_date,p50_quarter:100,p50_year:model_version==='v8'?400:800,
  })));
  const mocks = {
    sequelize:{Op:{between}}, '../utils/gmvComposition':require('../src/utils/gmvComposition'),
    './forecastSnapshotService':{comparableVersions},
    '../models':{
      Kpi:{findAll:async({where})=>where.year===2025?['Q1','Q2','Q3','Q4'].filter(q=>!where.quarter||q===where.quarter).map(quarter=>({dept_id:900,indicator_name:'synthetic',quarter,actual:100})):[]},
      ForecastSnapshot:{findOne:async()=>({model_version:'v9'}),findAll:async({where})=>{const[a,b]=where.snapshot_date[between];return snapshots.filter(s=>s.snapshot_date>=a&&s.snapshot_date<=b);}},
    },
  };
  const module={exports:{}};
  require('node:vm').runInNewContext(require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/services/forecastAccuracyService.js'),'utf8'),{
    module,Date,require(id){if(!(id in mocks))throw Error(id);return mocks[id];},
  });
  const result=await module.exports.getAccuracy({scope_type:'dept',scope_id:900,indicator:'synthetic',year:2026});
  assert.equal(result.by_horizon.full_year.samples,3);
  assert.equal(result.by_horizon.full_year.mape_pct,0);
  assert.equal(result.excluded_samples,3);
});
