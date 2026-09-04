process.env.DB_DIALECT = 'sqlite'; process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test'; process.env.AUDIT_MODE = '1';
const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('fs'); const path = require('path');
const m = require('../src/models');
test.after(() => m.sequelize.close());
test('failed snapshot batches must not register a successful evaluation', async () => {
  const snapshots = require('../src/services/forecastSnapshotService');
  const alerts = require('../src/services/forecastAlertService');
  const orig = snapshots.takeDailySnapshots; const origEval = alerts.evaluateForDate; const origMark = m.ForecastEvalRun.findOrCreate;
  let marked = 0;
  snapshots.takeDailySnapshots = async () => ({ saved: 0, errors: ['synthetic failure'] });
  alerts.evaluateForDate = async () => [];
  m.ForecastEvalRun.findOrCreate = async () => { marked++; return [{}, true]; };
  delete require.cache[require.resolve('../src/services/forecastCronService')];
  try { await assert.rejects(require('../src/services/forecastCronService').runDailyForecastJob(), /快照/); assert.equal(marked, 0); }
  finally { snapshots.takeDailySnapshots = orig; alerts.evaluateForDate = origEval; m.ForecastEvalRun.findOrCreate = origMark; }
});
test('scheduled duplicates and overlapping callbacks execute one body, persisted across module reloads', async () => {
  const { runOnce } = require('../src/services/safeCron');
  await m.ScheduledRun.sync({ force: true });
  let n = 0;
  await Promise.all([runOnce('test-job', async () => { n++; await new Promise(r => setTimeout(r, 10)); }), runOnce('test-job', async () => { n++; })]);
  delete require.cache[require.resolve('../src/services/safeCron')];
  await require('../src/services/safeCron').runOnce('test-job', async () => { n++; });
  assert.equal(n, 1);
});
test('rollback baseline must come from a successful deployment record rather than local HEAD', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../.github/workflows/auto-deploy.yml'), 'utf8');
  const segment = src.slice(src.indexOf('- name: Record rollback point'), src.indexOf('- name: Pre-deploy DB backup'));
  assert.doesNotMatch(segment, /PREV_SHA=\$\(git rev-parse HEAD\)/);
  assert.match(segment, /last-successful|resolve-deployed/);
});
test('workflow-level environment cannot reference runner context before a job is assigned', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../.github/workflows/auto-deploy.yml'), 'utf8');
  const env = src.slice(src.indexOf('\nenv:'), src.indexOf('\njobs:'));
  assert.doesNotMatch(env, /\$\{\{\s*runner\./);
});
