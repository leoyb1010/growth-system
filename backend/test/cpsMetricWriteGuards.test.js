/**
 * CPS 明细写入守卫（2026-09-04 M1 / L2）
 * ------------------------------------------------------------------
 * M1：渠道账号（cps_channel 范围）录入时，actual_amount / effective_amount / new_sign_amount 等
 *     8 个直传字段一律忽略，金额只能按「计数 × 字典单价」派生 —— 否则渠道能改写我方收入口径。
 *     管理员侧直传仍然有效（导入原始值的场景）。
 * L2：删除明细前必须落快照（change_reason=delete、带操作人）并写审计，删除不再是无痕操作。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sequelize, CpsChannel, CpsProduct, CpsDailyMetric, CpsDailyMetricSnapshot, AuditLog } = require('../src/models');
const cpsController = require('../src/controllers/cpsController');

let channel; let other; let product;

function mockRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}
function channelReq(body, params = {}) {
  return {
    body, params,
    user: { id: 9, name: '渠道-谷本', username: 'guben' },
    access: { role: 'cps_channel_user', dataScopeType: 'cps_channel', cpsDataScopeType: 'cps_channel' },
    dataScope: { type: 'cps_channel', value: channel.id, where: { channel_id: channel.id } },
  };
}
function adminReq(body, params = {}) {
  return {
    body, params,
    user: { id: 7, name: '管理员', username: 'admin' },
    access: { role: 'admin', dataScopeType: 'all', permissions: ['cps.admin', 'cps.write'] },
    dataScope: { type: 'all', where: {} },
  };
}

test.before(async () => {
  await sequelize.sync({ force: true });
  channel = await CpsChannel.create({ code: 'ch_guben', name: '山东谷本', status: 'active' });
  other = await CpsChannel.create({ code: 'ch_other', name: '别的渠道', status: 'active' });
  product = await CpsProduct.create({ code: 'pr_a', name: '连包产品A', unit_price: 49.9, status: 'active' });
});
test.after(async () => { await sequelize.close(); });

test('M1 渠道账号直传的金额 / 实际数 / 有效数一律忽略，按计数 × 字典单价派生', async () => {
  const res = mockRes();
  await cpsController.upsertMetric(channelReq({
    stat_date: '2026-01-05', product_id: product.id, channel_id: other.id,   // channel_id 也会被强制改写
    new_sign_count: 2, renewal_count: 1,
    actual_amount: 999999, actual_count: 500, effective_amount: 888888, effective_count: 400,
    new_sign_amount: 1, new_refund_amount: 1, renewal_amount: 1, renewal_refund_amount: 1,
    unit_price: 9999, source: 'admin_excel_import', status: 'draft',
  }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.code, 0);

  const row = await CpsDailyMetric.findOne({ where: { stat_date: '2026-01-05', product_id: product.id }, raw: true });
  assert.equal(row.channel_id, channel.id, '渠道只能写自己的渠道');
  assert.equal(Number(row.unit_price), 49.9, '渠道无定价权');
  assert.equal(row.actual_count, 3);
  assert.equal(row.effective_count, 3);
  assert.equal(Number(row.actual_amount), 149.7, '实收 = 3 × 49.9，直传的 999999 不得生效');
  assert.equal(Number(row.effective_amount), 149.7);
  assert.equal(Number(row.new_sign_amount), 99.8);
  assert.equal(Number(row.renewal_amount), 49.9);
  assert.equal(Number(row.new_refund_amount), 0);
  assert.equal(Number(row.renewal_refund_amount), 0);
  assert.equal(row.source, 'channel_entry');
  assert.equal(row.status, 'confirmed');
});

test('M1 管理员直传原始值仍然生效（导入对账场景）', async () => {
  const res = mockRes();
  await cpsController.upsertMetric(adminReq({
    stat_date: '2026-01-06', product_id: product.id, channel_id: channel.id,
    new_sign_count: 2, actual_amount: 12345, actual_count: 77,
  }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const row = await CpsDailyMetric.findOne({ where: { stat_date: '2026-01-06', product_id: product.id }, raw: true });
  assert.equal(Number(row.actual_amount), 12345);
  assert.equal(row.actual_count, 77);
  assert.equal(Number(row.new_sign_amount), 99.8, '未直传的字段仍按派生');
});

test('L2 删除明细：先落快照（delete + 操作人）再软删，并写审计流水', async () => {
  const create = mockRes();
  await cpsController.upsertMetric(adminReq({
    stat_date: '2026-01-07', product_id: product.id, channel_id: channel.id, new_sign_count: 4,
  }), create);
  const id = create.body.data.id;
  assert.ok(id);

  const res = mockRes();
  await cpsController.deleteMetric(adminReq({ change_reason: '录错了' }, { id }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.code, 0);

  assert.equal(await CpsDailyMetric.findByPk(id), null, '默认范围里已看不到');
  const gone = await CpsDailyMetric.findByPk(id, { paranoid: false });
  assert.ok(gone && gone.deleted_at, '软删，不是硬删');

  const snap = await CpsDailyMetricSnapshot.findOne({ where: { metric_id: id }, order: [['id', 'DESC']], raw: true });
  assert.ok(snap, '删除前必须留快照');
  assert.equal(snap.change_reason, '录错了');
  assert.equal(snap.changed_by, 7);
  assert.equal(snap.changed_by_name, '管理员');
  assert.equal(JSON.parse(snap.payload_json).new_sign_count, 4);

  const audit = await AuditLog.findOne({ where: { table_name: 'cps_daily_metrics', record_id: id }, raw: true });
  assert.ok(audit, '删除必须写审计');
  assert.equal(audit.action, 'delete');
  assert.equal(audit.operator_id, 7);
  const oldValues = typeof audit.old_values === 'string' ? JSON.parse(audit.old_values) : audit.old_values;
  assert.equal(oldValues.new_sign_count, 4);
  assert.equal(audit.new_values, null);
});

test('L2 渠道账号删不到别的渠道的行（404），且不留任何快照/审计', async () => {
  const create = mockRes();
  await cpsController.upsertMetric(adminReq({
    stat_date: '2026-01-08', product_id: product.id, channel_id: other.id, new_sign_count: 1,
  }), create);
  const id = create.body.data.id;
  const before = await CpsDailyMetricSnapshot.count({ where: { metric_id: id } });

  const res = mockRes();
  await cpsController.deleteMetric(channelReq({}, { id }), res);
  assert.equal(res.statusCode, 404);
  assert.ok(await CpsDailyMetric.findByPk(id), '别人的行原封不动');
  assert.equal(await CpsDailyMetricSnapshot.count({ where: { metric_id: id } }), before);
  assert.equal(await AuditLog.count({ where: { table_name: 'cps_daily_metrics', record_id: id } }), 0);
});

test('flow-dims PATCH only changes requested dimensions; omitted and injected business values stay intact', async () => {
  const row = await CpsDailyMetric.create({
    stat_date: '2026-01-09', channel_id: channel.id, product_id: product.id,
    new_sign_count: 600, effective_count: 561, actual_count: 580,
    actual_amount: 28942, effective_amount: 27993.9, spend_amount: 12, boost_cost: 8, version: 3,
  });
  const before = row.toJSON();
  const res = mockRes();
  await cpsController.updateFlowDims(adminReq({ spend_amount: 23, actual_amount: 0, effective_count: 0 }, { id: row.id }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const after = (await CpsDailyMetric.findByPk(row.id)).toJSON();
  for (const field of ['new_sign_count', 'effective_count', 'actual_count', 'actual_amount', 'effective_amount', 'boost_cost']) {
    assert.equal(after[field], before[field], field + ' must not be replaced by missing or injected input');
  }
  assert.equal(Number(after.spend_amount), 23);
  assert.equal(after.version, 4);
  const snapshot = await CpsDailyMetricSnapshot.findOne({ where: { metric_id: row.id }, raw: true });
  assert.equal(JSON.parse(snapshot.payload_json).effective_count, 561);
  const denied = mockRes();
  await cpsController.updateFlowDims(channelReq({ spend_amount: 0 }, { id: row.id }), denied);
  assert.equal(denied.statusCode, 403);
  assert.equal(Number((await CpsDailyMetric.findByPk(row.id)).spend_amount), 23);
});

test('flow-dims rollback leaves neither a changed business row nor an orphan snapshot', async () => {
  const row = await CpsDailyMetric.create({ stat_date: '2026-01-10', channel_id: channel.id, product_id: product.id, effective_count: 561, spend_amount: 12, version: 1 });
  const original = CpsDailyMetric.prototype.update;
  CpsDailyMetric.prototype.update = async function(...args) {
    if (this.id === row.id) throw new Error('Synthetic flow-dims commit failure');
    return original.apply(this, args);
  };
  try {
    const res = mockRes();
    await cpsController.updateFlowDims(adminReq({ spend_amount: 23 }, { id: row.id }), res);
    assert.equal(res.statusCode, 500);
    const after = await CpsDailyMetric.findByPk(row.id);
    assert.equal(Number(after.spend_amount), 12);
    assert.equal(after.effective_count, 561);
    assert.equal(after.version, 1);
    assert.equal(await CpsDailyMetricSnapshot.count({ where: { metric_id: row.id } }), 0);
  } finally { CpsDailyMetric.prototype.update = original; }
});
