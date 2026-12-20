const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../src/models');
const { globalSearch } = require('../src/controllers/searchController');

test('授权范围内的 7 个独立读取同时发起，周报 URL 定位到具体报告', async t => {
  const started = [];
  let release;
  const pending = new Promise(done => { release = done; });
  const names = ['Project', 'Kpi', 'MonthlyTask', 'Achievement', 'WeeklyReport', 'CpsChannel', 'CpsProduct'];
  for (const name of names) {
    t.mock.method(models[name], 'findAll', async () => {
      started.push(name);
      await pending;
      return name === 'WeeklyReport' ? [{ id: 42, week_start: '2026-10-12', week_end: '2026-10-18' }] : [];
    });
  }
  const res = { json(body) { this.body = body; }, status() { return this; } };
  const request = globalSearch({ query: { q: '10-12' }, access: { dataScopeType: 'all', permissions: ['weekly_report.read', 'cps.read'] } }, res);
  const parallel = [...started];
  release();
  await request;
  assert.deepEqual(parallel.sort(), names.sort());
  assert.equal(res.body.data[0].url, '/weekly-reports?reportId=42');
});
