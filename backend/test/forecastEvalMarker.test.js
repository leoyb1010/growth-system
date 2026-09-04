/**
 * 预测启动补偿的判据（2026-09-04 M8）
 * ------------------------------------------------------------------
 * 启动补偿此前用「当天有没有任意一行快照」判定要不要补跑；录入后重拍也会留下当日快照，
 * 于是 18:30 之前重启过的日子，补偿看到快照就退出，当天的告警评估缺席。
 * 锁死：判据是 forecast_eval_runs 里「当日是否已评估」，快照存在与否不作数。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';
process.env.FORECAST_SNAPSHOT_ON_WRITE = 'false';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { sequelize, ForecastSnapshot, ForecastEvalRun } = require('../src/models');
const { hasSnapshotForDate } = require('../src/services/forecastSnapshotService');
const cronSvc = require('../src/services/forecastCronService');
const { todayString } = require('../src/utils/businessDate');

test.before(async () => { await sequelize.sync({ force: true }); });
test.after(async () => { await sequelize.close(); });

test('M8 录入重拍留下的快照不能让补偿缺席：有快照但未评估 → 仍需补跑', async () => {
  const today = todayString();
  await ForecastSnapshot.create({ snapshot_date: today, scope_type: 'company', scope_id: 0, indicator: 'GMV', unit: '万元', year: 2026, model_version: 'v6' });
  assert.equal(await hasSnapshotForDate(today), true, '前提：当天已有快照（重拍留下的）');
  assert.equal(await cronSvc.hasEvaluatedForDate(today), false);
  assert.equal(await cronSvc.shouldRunStartupCompensation(today), true, '旧判据会在这里退出，告警评估就没了');
});

test('M8 评估标记幂等：同日重复标记只有一行，标记后补偿不再重跑', async () => {
  const today = todayString();
  await cronSvc.markEvaluated(today, 3, 'test');
  await cronSvc.markEvaluated(today, 5, 'test-again');
  const rows = await ForecastEvalRun.findAll({ where: { eval_date: today }, raw: true });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].alerts, 5);
  assert.equal(rows[0].source, 'test-again');
  assert.equal(await cronSvc.hasEvaluatedForDate(today), true);
  assert.equal(await cronSvc.shouldRunStartupCompensation(today), false);
  // 别的日子互不影响
  assert.equal(await cronSvc.shouldRunStartupCompensation('2000-01-01'), true);
});

test('M8 启动补偿代码路径必须用「已评估」判据，不得再看快照', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/forecastCronService.js'), 'utf8');
  const seg = src.slice(src.indexOf('// 启动补偿'), src.indexOf('console.log(\'[预测 Cron] 定时任务已注册'));
  assert.match(seg, /shouldRunStartupCompensation\(todayString\(\)\)/);
  assert.doesNotMatch(seg, /hasSnapshotForDate/, '启动补偿不得再以快照存在与否判定');
  // 每日任务跑完必须落标记，否则补偿永远认为「没评估过」
  const job = src.slice(src.indexOf('async function runDailyForecastJob'), src.indexOf('function initForecastCron'));
  assert.match(job, /evaluateForDate\(day\)/);
  assert.match(job, /markEvaluated\(day/);
});
