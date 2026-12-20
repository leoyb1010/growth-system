process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sequelize, CpsChannel, CpsProduct, CpsDailyMetric, CpsDailyMetricSnapshot,
  WeeklyReport, Department, Project, AuditLog,
} = require('../src/models');
const { upsertMetric } = require('../src/controllers/cpsController');
const { saveReportContent, getReports, getLatestReport } = require('../src/controllers/weeklyReportController');
const { getTodayChanges } = require('../src/controllers/dashboardController');
const pulse = require('../src/services/proactivePulseService');

const response = () => ({
  statusCode: 200,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});
const post = async (body) => {
  const res = response();
  await upsertMetric({ body, user: { id: 1 }, access: { role: 'admin' }, dataScope: { type: 'all', where: {} } }, res);
  return res;
};
const save = async (id, content, revision) => {
  const res = response();
  await saveReportContent({ params: { id }, body: { content_json: content, base_rev: revision } }, res);
  return res;
};
let identity;
test.before(async () => {
  assert.equal(sequelize.options.storage, ':memory:');
  await sequelize.sync({ force: true });
  const channel = await CpsChannel.create({ name: '测试渠道', code: 'core' });
  const product = await CpsProduct.create({ name: '测试产品', code: 'core', unit_price: 8 });
  identity = { channel_id: channel.id, product_id: product.id, stat_date: '2026-01-02' };
});
test.after(() => sequelize.close());

test('新增冲突不改行、不建快照，保留编辑版本，显式 upsert 仍可更新', async () => {
  const created = await post({ ...identity, create_only: true, new_sign_count: 12, renewal_count: 18, remark: '保留' });
  assert.equal(created.statusCode, 200);
  const row = await CpsDailyMetric.findByPk(created.body.data.id);
  const original = row.toJSON();
  const duplicate = await post({ ...identity, create_only: true, complaint_count: 2 });
  assert.equal(duplicate.statusCode, 409);
  assert.equal(duplicate.body.code, 409);
  assert.equal(duplicate.body.existing.version, 1);
  assert.equal(duplicate.body.existing.renewal_count, 18);
  assert.equal(duplicate.body.existing.remark, '保留');
  assert.deepEqual((await row.reload()).toJSON(), original);
  assert.equal(await CpsDailyMetricSnapshot.count(), 0);
  const update = await post({ ...identity, renewal_count: 21 });
  assert.equal(update.body.data.version, 2);
  assert.equal(update.body.data.renewal_count, 21);
  assert.equal(await CpsDailyMetricSnapshot.count({ where: { metric_id: row.id } }), 1);
});

test('唯一索引竞争在回滚后读取已有行并返回 409', async (t) => {
  const key = { ...identity, stat_date: '2026-01-03' };
  const row = await CpsDailyMetric.create({ ...key, new_sign_count: 20 });
  t.mock.method(CpsDailyMetric, 'findOne', async () => null, { times: 1 });
  const conflict = await post({ ...key, create_only: true, new_sign_count: 3 });
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.body.existing.id, row.id);
  assert.equal((await row.reload()).new_sign_count, 20);
});

const dates = { week_start: '2026-10-05', week_end: '2026-10-11' };
test('无版本旧周报首次保存规范化稳定键，隐藏前项后再编辑不会覆盖下一项', async () => {
  const project_progress = [{ id: 1, name: '甲' }, { id: 2, name: '乙' }];
  const report = await WeeklyReport.create({ ...dates, content_json: { ...dates, project_progress } });
  const first = await save(report.id, {
    project_progress: [{ ...project_progress[0], _hidden: true }, project_progress[1]],
    png_overrides: { works: [{ now: '甲改' }] },
  }, 0);
  assert.equal(first.statusCode, 200, JSON.stringify(first.body));
  const { content_rev, content_json } = first.body.data;
  assert.equal(content_rev, 1);
  assert.deepEqual(content_json.png_overrides.works, { 'project_progress#1': { now: '甲改' } });
  const stale = await save(report.id, { week_conclusion: '旧内容' }, 0);
  assert.equal(stale.statusCode, 409);
  content_json.png_overrides.works[0] = { now: '乙改' };
  const second = await save(report.id, content_json, content_rev);
  assert.equal(second.body.data.content_rev, 2);
  assert.deepEqual((await report.reload()).content_json.png_overrides.works, {
    'project_progress#1': { now: '甲改' }, 'project_progress#2': { now: '乙改' },
  });
});

test('读后版本变化时，真实 UPDATE 不命中并返回 409', async (t) => {
  const report = await WeeklyReport.create({ ...dates, content_json: { content_rev: 6 } });
  const update = WeeklyReport.update.bind(WeeklyReport);
  t.mock.method(WeeklyReport, 'update', async (data, opts) => {
    assert.ok(opts.transaction);
    await update({ content_json: { content_rev: 7, week_conclusion: '其他会话' } },
      { where: { id: report.id }, transaction: opts.transaction });
    return update(data, opts);
  });
  const conflict = await save(report.id, { week_conclusion: '本次修改' }, 6);
  assert.equal(conflict.statusCode, 409);
  assert.equal((await report.reload()).content_json.week_conclusion, '其他会话');
});

test('管理员列表不选正文，latest 只取一条', async (t) => {
  const read = t.mock.method(WeeklyReport, 'findAll', async () => []);
  await getReports({}, response());
  await getLatestReport({}, response());
  assert.ok(read.mock.calls[0].arguments[0].attributes.includes('week_end'));
  assert.ok(!read.mock.calls[0].arguments[0].attributes.includes('content_json'));
  assert.equal(read.mock.calls[1].arguments[0].limit, 1);
});

test('500 条混合流水以外的项目仍会计入，按部门去重，排除其他日期', async () => {
  const dept = await Department.create({ name: '测试部门' });
  const other = await Department.create({ name: '外部部门' });
  const make = (name, dept_id) => Project.create({ dept_id, year: 2026, quarter: 'Q1', name, type: '渠道合作', owner_name: '测试人', status: '进行中' });
  const a = await make('最早变更', dept.id);
  const b = await make('最新变更', dept.id);
  const c = await make('外部变更', other.id);
  const d = await make('昨日变更', dept.id);
  const log = (project, hour) => ({ table_name: 'projects', action: 'update', operator_id: 1, operator_name: '测试人',
    record_id: project.id, created_at: new Date(2026, 1, 5, hour) });
  await AuditLog.bulkCreate([log(a, 1), log(c, 2), log(d, -1), ...Array.from({ length: 501 }, () => log(b, 3))]);
  const res = response();
  await getTodayChanges({ deptFilter: dept.id, query: { date: '2026-02-05' } }, res);
  assert.equal(res.body.data.length, 50);
  assert.deepEqual(res.body.updated_project_ids.sort(), [a.id, b.id].sort());
});

test('脉冲各区块并行，持续运营定位目标季，迟到结果不污染刷新后的缓存', async () => {
  let finish;
  const slow = new Promise(resolve => { finish = resolve; });
  let projectReads = 0;
  const models = {
    Project: { findAll: async () => {
      projectReads += 1;
      return [{ id: 17, year: 2025, quarter: 'Q1', management_mode: 'continuous', status: '风险', name: '运营项目' }];
    } },
    AuditLog: { findOne: () => slow },
  };
  const req = { user: { id: 999 }, access: { permissions: ['project.read'] }, dataScope: { type: 'all' } };
  const opts = { models, today: '2026-11-13', yesterday: '2026-11-12' };
  const initial = pulse.getProactivePulse(req, opts);
  assert.equal(projectReads, 1);
  const newer = await pulse.getProactivePulse(req, {
    ...opts, refresh: true, models: { ...models, AuditLog: { findOne: async () => ({ created_at: '2026-11-12' }) } },
  });
  finish(null);
  await initial;
  assert.equal(newer.items[0].action_url, '/projects?focus=17&year=2026&quarter=Q4');
  assert.equal((await pulse.getProactivePulse(req, opts)).freshness.data_as_of, newer.freshness.data_as_of);
  pulse.clearCache();
});
