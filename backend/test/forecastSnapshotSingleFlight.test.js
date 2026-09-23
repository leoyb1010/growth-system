/**
 * 预测快照单次执行（2026-09-23 v1.101.0）
 * 18:30 定时 / 录入后 90 秒防抖重拍 / 管理员手动重拍可能同时进来：
 * 旧实现并行各算一遍，还会在 (snapshot_date, scope_type, scope_id, indicator) 唯一键上撞车，
 * 撞车那一路的公司级整轮中断，当天快照不完整。
 */
process.env.DB_DIALECT = 'sqlite'; process.env.DB_STORAGE = ':memory:'; process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../src/models');
const dashboardForecastService = require('../src/services/dashboardForecastService');
const cpsForecastService = require('../src/services/cpsForecastService');
const snapshots = require('../src/services/forecastSnapshotService');

test.after(() => m.sequelize.close());

test('同一天并发触发只算一轮，后来者拿到同一份结果', async () => {
  await m.sequelize.sync({ force: true });
  const origForecast = dashboardForecastService.getForecast;
  const origCps = cpsForecastService.getForecast;
  let calls = 0;
  dashboardForecastService.getForecast = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return { indicators: [{ name: 'GMV', unit: '万元', horizons: [], achievement: {}, basis: {} }] };
  };
  cpsForecastService.getForecast = async () => ({ insufficient_data: true });
  try {
    const [a, b, c] = await Promise.all([
      snapshots.takeDailySnapshots(),
      snapshots.takeDailySnapshots(),
      snapshots.takeDailySnapshots(),
    ]);
    assert.equal(calls, 1, '公司级预测只应计算一次（无部门时）');
    assert.equal(a, b); assert.equal(b, c);
    assert.equal(a.errors.length, 0);
    assert.equal(await m.ForecastSnapshot.count(), 1);
    assert.equal(snapshots._internal.snapshotInFlight.size, 0, '跑完要释放，次日/下一轮能再跑');
    await snapshots.takeDailySnapshots();
    assert.equal(calls, 2, '上一轮结束后的新触发照常执行（原地更新）');
    assert.equal(await m.ForecastSnapshot.count(), 1);
  } finally {
    dashboardForecastService.getForecast = origForecast;
    cpsForecastService.getForecast = origCps;
  }
});

test('先查后插撞上唯一键时退化为原地更新，不让整轮中断', async () => {
  await m.sequelize.sync({ force: true });
  const row = {
    snapshot_date: '2026-09-23', scope_type: 'company', scope_id: 0, indicator: 'GMV',
    unit: '万元', year: 2026, p50_year: 1, model_version: snapshots.MODEL_VERSION,
  };
  const origFindOne = m.ForecastSnapshot.findOne;
  let first = true;
  // 模拟竞态：第一次 findOne 没看到，紧接着另一路已写入
  m.ForecastSnapshot.findOne = async function (...args) {
    if (first) { first = false; await m.ForecastSnapshot.create({ ...row, p50_year: 0 }); return null; }
    return origFindOne.apply(this, args);
  };
  try {
    const saved = await snapshots._internal.saveRow(row);
    assert.equal(Number(saved.p50_year), 1);
    assert.equal(await m.ForecastSnapshot.count(), 1);
  } finally {
    m.ForecastSnapshot.findOne = origFindOne;
  }
});
