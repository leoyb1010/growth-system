/**
 * 审计 R4 P0-1 残留：手动 POST /weekly-reports/generate 原地重生成此前整体覆盖 content_json，
 * 不继承 manual_edited_keys / png_overrides / png_sections（只有周五 cron 继承）。
 * 现在手动重生成与 cron 同一合并口径：数据面刷新，手工键与 PNG 设置保留，content_rev 递增。
 */
process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.AUDIT_MODE = '1';
process.env.AI_LLM_BASE_URL = 'http://127.0.0.1:9';
delete process.env.AI_LLM_API_KEY;

const test = require('node:test');
const assert = require('node:assert/strict');

const { sequelize, Department, Kpi, WeeklyReport } = require('../src/models');
const controller = require('../src/controllers/weeklyReportController');

function fakeRes() {
  const r = { statusCode: 200, body: null };
  r.status = (s) => { r.statusCode = s; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

test.before(async () => { await sequelize.sync({ force: true }); });
test.after(async () => { await sequelize.close(); });

test('手动重生成保留手工编辑键与 PNG 设置，并刷新数据面', async () => {
  const dept = await Department.create({ name: '合成组', type: 'team' });
  await Kpi.create({ dept_id: dept.id, quarter: 'Q4', year: 2026, indicator_name: 'GMV', target: 100, actual: 80, unit: '万元' });
  const existing = await WeeklyReport.create({
    week_start: '2026-12-07',
    week_end: '2026-12-13',
    content_json: {
      content_rev: 3,
      week_conclusion: '手工改过的结论',
      manual_edited_keys: ['week_conclusion'],
      png_overrides: { works: { 'project_progress#1': { now: '改写文案' } } },
      png_sections: { highlights: false },
      stale_marker: '应被新数据刷新掉',
    },
    generated_at: new Date('2026-12-10T10:00:00+08:00'),
  });

  const res = fakeRes();
  await controller.generateReport({
    body: { week_start: '2026-12-07', week_end: '2026-12-13' },
    deptFilter: null,
    user: { id: 1, name: '管理员' },
    access: { userId: 1, permissions: [] },
    dataScope: { type: 'all' },
  }, res);
  assert.equal(res.body.code, 0, res.body.message);
  assert.equal(res.body.data.id, existing.id, '原地更新同一条周报');

  const saved = (await WeeklyReport.findByPk(existing.id)).content_json;
  assert.equal(saved.week_conclusion, '手工改过的结论', '手工编辑过的键必须保留');
  assert.deepEqual(saved.png_overrides, { works: { 'project_progress#1': { now: '改写文案' } } });
  assert.deepEqual(saved.png_sections, { highlights: false });
  assert.deepEqual(saved.manual_edited_keys, ['week_conclusion']);
  assert.equal(saved.content_rev, 4, '版本号延续递增');
  assert.equal(saved.stale_marker, undefined, '数据面用新生成结果');
  assert.equal(saved.week_start, '2026-12-07');
  assert.ok(Array.isArray(saved.kpi_summary) && saved.kpi_summary.length > 0, '数据面应刷新出本周 KPI');
  // 响应返回的也是合并后的内容
  assert.equal(res.body.data.week_conclusion, '手工改过的结论');
});

test('没有任何手工键时重生成是干净的新内容（不夹带旧字段）', async () => {
  const res = fakeRes();
  await controller.generateReport({
    body: { week_start: '2026-12-14', week_end: '2026-12-20' },
    deptFilter: null,
    user: { id: 1, name: '管理员' },
    access: { userId: 1, permissions: [] },
    dataScope: { type: 'all' },
  }, res);
  assert.equal(res.body.code, 0, res.body.message);
  const row = await WeeklyReport.findByPk(res.body.data.id);
  assert.equal(row.content_json.manual_edited_keys, undefined);
  assert.equal(row.content_json.png_overrides, undefined);
});
