/**
 * 周报附图写操作的越界门（2026-09-04 M6）
 * ------------------------------------------------------------------
 * PUT /weekly-reports/:id/content 对「含其他部门数据的共享周报」回 403，
 * 而 POST/PUT/DELETE assets 只判「本部门在这份周报里有没有数据」就放行 ——
 * 部门经理能往公司周报里塞图、改图注、删图。锁死：写附图复用 saveReportContent 的越界判定。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sequelize, Department, WeeklyReport, ReportAsset } = require('../src/models');
const ctrl = require('../src/controllers/reportAssetController');
const { loadAccessibleReport } = ctrl.__private;

function mockRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

let deptA; let deptB; let shared; let own; let ownAsset;

test.before(async () => {
  await sequelize.sync({ force: true });
  deptA = await Department.create({ name: '拓展组-附图门' });
  deptB = await Department.create({ name: '运营组-附图门' });
  shared = await WeeklyReport.create({
    week_start: '2026-08-31', week_end: '2026-09-06',
    content_json: {
      project_progress: [
        { dept_id: deptA.id, dept_name: deptA.name, name: '甲' },
        { dept_id: deptB.id, dept_name: deptB.name, name: '乙' },
      ],
    },
  });
  own = await WeeklyReport.create({
    week_start: '2026-08-24', week_end: '2026-08-30',
    content_json: { project_progress: [{ dept_id: deptA.id, dept_name: deptA.name, name: '甲' }] },
  });
  ownAsset = await ReportAsset.create({
    report_id: own.id, project_id: null, section: 'cover', mime_type: 'image/png', byte_size: 3,
    data_base64: Buffer.from('png').toString('base64'), include_in_export: true, sort_order: 1, dept_id: deptA.id,
  });
});
test.after(async () => { await sequelize.close(); });

function deptReq(extra = {}) {
  return {
    params: {}, body: {},
    user: { id: 11, name: '甲经理', username: 'mgr_a', dept_id: deptA.id },
    deptFilter: deptA.id,
    dataScope: { type: 'department', deptId: deptA.id, userId: 11 },
    ...extra,
  };
}

test('M6 读：共享周报本部门有数据即可读；写：含其他部门数据 → 403', async () => {
  const read = await loadAccessibleReport(deptReq(), shared.id);
  assert.ok(read.report, '读附图列表仍然允许');
  const write = await loadAccessibleReport(deptReq(), shared.id, { forWrite: true });
  assert.equal(write.report, null);
  assert.equal(write.code, 403);
  assert.equal(write.message, '无权修改包含其他部门数据的周报');
});

test('M6 只含本部门数据的周报：写操作照常', async () => {
  const write = await loadAccessibleReport(deptReq(), own.id, { forWrite: true });
  assert.ok(write.report);
  assert.equal(write.code, 0);
});

test('M6 管理员（无 deptFilter）不受越界门影响', async () => {
  const r = await loadAccessibleReport({ user: { id: 1 }, deptFilter: null, dataScope: { type: 'all' } }, shared.id, { forWrite: true });
  assert.ok(r.report);
});

test('M6 POST assets：往含其他部门数据的周报上传附图 → 403，不落库', async () => {
  const before = await ReportAsset.count({ where: { report_id: shared.id } });
  const res = mockRes();
  await ctrl.uploadAsset(deptReq({ params: { id: shared.id }, body: { data_base64: Buffer.from('png').toString('base64'), mime_type: 'image/png' } }), res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.message, '无权修改包含其他部门数据的周报');
  assert.equal(await ReportAsset.count({ where: { report_id: shared.id } }), before);

  // 自己部门的周报仍可上传
  const ok = mockRes();
  await ctrl.uploadAsset(deptReq({ params: { id: own.id }, body: { data_base64: Buffer.from('png').toString('base64'), mime_type: 'image/png' } }), ok);
  assert.equal(ok.statusCode, 200, JSON.stringify(ok.body));
});

test('M6 PUT / DELETE assets 同一道门；GET 列表不受影响', async () => {
  const sharedAsset = await ReportAsset.create({
    report_id: shared.id, project_id: null, section: 'cover', mime_type: 'image/png', byte_size: 3,
    data_base64: Buffer.from('png').toString('base64'), include_in_export: true, sort_order: 1, dept_id: deptA.id,
  });
  const upd = mockRes();
  await ctrl.updateAsset(deptReq({ params: { id: shared.id, assetId: sharedAsset.id }, body: { caption: '改图注' } }), upd);
  assert.equal(upd.statusCode, 403);
  const del = mockRes();
  await ctrl.deleteAsset(deptReq({ params: { id: shared.id, assetId: sharedAsset.id } }), del);
  assert.equal(del.statusCode, 403);
  assert.ok(await ReportAsset.findByPk(sharedAsset.id), '不得被删');

  const list = mockRes();
  await ctrl.listAssets(deptReq({ params: { id: shared.id } }), list);
  assert.equal(list.statusCode, 200);

  const updOwn = mockRes();
  await ctrl.updateAsset(deptReq({ params: { id: own.id, assetId: ownAsset.id }, body: { caption: '本部门图注' } }), updOwn);
  assert.equal(updOwn.statusCode, 200, JSON.stringify(updOwn.body));
});
