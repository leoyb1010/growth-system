/**
 * 作战室访问控制（CPS 活系统一期）
 * ------------------------------------------------------------------
 * 渠道账号（cps_channel_user / cps_channel_viewer / cps_role=channel_user 叠加）看不到洞察、事项、阈值与金额：一律 403。
 * 只读督导（supervisor，有 cps.read 无 cps.write）也不在作战室名单里。
 * 留成比例与双方单客分成再按成本敏感名单收一层。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const { sequelize, CpsDailyBrief, CpsInsight, CpsAction } = require('../src/models');
const auth = require('../src/middleware/auth');
const ctl = require('../src/controllers/cpsWarRoomController');

function res() {
  return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
}
async function reqFor(user, extra = {}) {
  const req = { user, query: {}, body: {}, params: {}, ...extra };
  await auth.injectAccessContext(req, res(), () => {});
  return req;
}
const USERS = {
  channelUser: { id: 11, username: 'ch', name: '渠道', role: 'cps_channel_user', dept_id: 4, cps_channel_id: 2 },
  channelViewer: { id: 12, username: 'cv', name: '观察者', role: 'cps_channel_viewer', dept_id: 4, cps_channel_id: 2, cps_product_ids: '[1]' },
  overlayChannel: { id: 13, username: 'oc', name: '叠加渠道', role: 'dept_staff', dept_id: 4, cps_role: 'channel_user', cps_channel_id: 2 },
  supervisor: { id: 14, username: 'sv', name: '督导', role: 'supervisor', dept_id: null },
  ops: { id: 15, username: 'ops1', name: '运营', role: 'cps_ops', dept_id: 4 },
  admin: { id: 16, username: 'cadmin', name: 'CPS 管理', role: 'cps_admin', dept_id: 4 },
  superAdmin: { id: 17, username: 'admin', name: '超管', role: 'admin', dept_id: 1 },
};

test.before(async () => {
  await sequelize.sync({ force: true });
  await CpsDailyBrief.create({
    brief_date: '2026-11-05', mode: 'rule', headline: 'h', body: 'b', kpi_json: '{}',
    inputs_json: JSON.stringify({ unit_economics: { ok: true, ltv_gross: 166.79, ltv_net: 133.4, our_share_rate: 0.3, our_value: 40.02, channel_value: 93.38, share_note: '默认值' }, scenarios: [], coverage: [] }),
  });
  await CpsInsight.create({ insight_date: '2026-11-05', last_seen_date: '2026-11-05', insight_type: 'problem', priority: 'P0', title: 't', fingerprint: 'fp1', impact_amount: 3010000, status: 'open' });
});
test.after(async () => { await sequelize.close(); });

const HANDLERS = ['getWarRoom', 'getScenario', 'updateInsight', 'convertInsight', 'listActions', 'createAction', 'updateAction', 'parseFeed', 'confirmFeed', 'runNow'];

test('静态契约：每个入口第一句都是 denyNonInternal（放在 try 外，异常路径绕不过去）', () => {
  const s = fs.readFileSync(path.join(__dirname, '../src/controllers/cpsWarRoomController.js'), 'utf8');
  for (const fn of HANDLERS) {
    const i = s.indexOf(`async function ${fn}(req, res) {`);
    assert.ok(i > 0, `找不到 ${fn}`);
    const body = s.slice(i, i + 160);
    assert.ok(body.includes('if (denyNonInternal(req, res)) return;'), `${fn} 缺守卫`);
    assert.ok(body.indexOf('denyNonInternal') < (body.indexOf('try {') === -1 ? Infinity : body.indexOf('try {')), `${fn} 的守卫必须在 try 之前`);
  }
});

for (const who of ['channelUser', 'channelViewer', 'overlayChannel', 'supervisor']) {
  test(`${who} 访问作战室各入口一律 403`, async () => {
    const req = await reqFor(USERS[who], { params: { id: '1' }, body: { status: 'dismissed', title: 'x', text: 'x' } });
    for (const fn of HANDLERS) {
      const r = res();
      // eslint-disable-next-line no-await-in-loop
      await ctl[fn](req, r);
      assert.equal(r.statusCode, 403, `${who} → ${fn} 应 403，实际 ${r.statusCode}`);
      assert.equal(r.body.data, null, '403 不得带任何数据');
    }
  });
}

test('cps_ops 能看作战室，但看不到留成比例与双方单客分成', async () => {
  const r = res();
  await ctl.getWarRoom(await reqFor(USERS.ops), r);
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.data.problems.length, 1);
  assert.equal(r.body.data.problems[0].impact_amount, 3010000, '内部运营看得到影响金额');
  const ue = r.body.data.unit_economics;
  assert.equal(ue.ltv_gross, 166.79);
  assert.equal(ue.our_share_rate, undefined);
  assert.equal(ue.channel_value, undefined);
  assert.equal(ue.share_masked, true);
  assert.equal(r.body.data.can_admin, false);
});

test('超级管理员看得到分成口径', async () => {
  const r = res();
  await ctl.getWarRoom(await reqFor(USERS.superAdmin), r);
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.data.unit_economics.our_share_rate, 0.3);
  assert.equal(r.body.data.can_admin, true);
});

test('手动重跑只给 cps.admin：cps_ops 403', async () => {
  const r = res();
  await ctl.runNow(await reqFor(USERS.ops, { body: { date: '2026-11-05' } }), r);
  assert.equal(r.statusCode, 403);
});

test('转事项：继承洞察的影响金额与出处，洞察标记为 converted；重复点不新建', async () => {
  const req = await reqFor(USERS.ops, { params: { id: '1' }, body: { owner_name: '商务', review_date: '2026-12-01' } });
  const r = res();
  await ctl.convertInsight(req, r);
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.data.expected_impact, 3010000);
  assert.equal(r.body.data.owner_name, '商务');
  const ins = await CpsInsight.findByPk(1);
  assert.equal(ins.status, 'converted');
  const r2 = res();
  await ctl.convertInsight(req, r2);
  assert.equal(await CpsAction.count(), 1);
});

test('事项更新：状态与日期校验；done 打 closed_at；改复盘日清掉提醒戳', async () => {
  const a = await CpsAction.findOne();
  await a.update({ review_reminded_at: new Date() });
  const bad = res();
  await ctl.updateAction(await reqFor(USERS.ops, { params: { id: String(a.id) }, body: { status: 'nope' } }), bad);
  assert.equal(bad.statusCode, 400);
  const badDate = res();
  await ctl.updateAction(await reqFor(USERS.ops, { params: { id: String(a.id) }, body: { review_date: '2026-13-45' } }), badDate);
  assert.equal(badDate.statusCode, 400);
  const ok = res();
  await ctl.updateAction(await reqFor(USERS.ops, { params: { id: String(a.id) }, body: { status: 'done', review_date: '2026-12-15', review_conclusion: '已恢复' } }), ok);
  assert.equal(ok.statusCode, 200);
  await a.reload();
  assert.ok(a.closed_at);
  assert.equal(a.review_reminded_at, null);
});

test('情景接口：非法类型 / 非法参数 400，不崩 500', async () => {
  const r = res();
  await ctl.getScenario(await reqFor(USERS.ops, { query: { type: 'whatever' } }), r);
  assert.equal(r.statusCode, 400);
  const r2 = res();
  await ctl.getScenario(await reqFor(USERS.ops, { query: { as_of: '2026-99-99' } }), r2);
  assert.equal(r2.statusCode, 400);
});
