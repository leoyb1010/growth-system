const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sequelize,
  Department,
  User,
  Project,
  Kpi,
  WeeklyReport,
  CpsChannel,
  CpsProduct,
} = require('../src/models');
const { globalSearch } = require('../src/controllers/searchController');

function makeRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

let fx = {};

test.before(async () => {
  await sequelize.sync({ force: true });
  const d1 = await Department.create({ name: '一部' });
  const d2 = await Department.create({ name: '二部' });
  const u1 = await User.create({ username: 'gs_u1', password_hash: 'h', name: '甲', role: 'dept_staff', dept_id: d1.id });

  const p1 = await Project.create({
    dept_id: d1.id, year: 2025, quarter: 'Q2', type: '渠道合作',
    name: '目标100%冲刺项目', owner_name: '甲', owner_user_id: u1.id, creator_id: u1.id,
    management_mode: 'delivery', status: '进行中', progress_pct: 50,
  });
  await Project.create({
    dept_id: d1.id, year: 2025, quarter: 'Q2', type: '渠道合作',
    name: '目标1000冲刺项目', owner_name: '甲', owner_user_id: u1.id, creator_id: u1.id,
    management_mode: 'delivery', status: '进行中', progress_pct: 50,
  });
  await Project.create({
    dept_id: d2.id, year: 2026, quarter: 'Q4', type: '渠道合作',
    name: '二部保密100%计划', owner_name: '乙', status: '进行中', progress_pct: 20,
  });
  await Kpi.create({ dept_id: d1.id, year: 2026, quarter: 'Q4', indicator_name: '一部GMV', target: 100, actual: 50, unit: '万元' });
  await WeeklyReport.create({
    week_start: '2026-11-16', week_end: '2026-11-22',
    content_json: { management_conclusion: '全公司独有结论关键词XYZ' },
    generated_at: new Date(),
  });
  const ch1 = await CpsChannel.create({ code: 'ALPHA_1', name: '阿尔法渠道', status: 'active' });
  const ch2 = await CpsChannel.create({ code: 'BETA_2', name: '贝塔渠道', status: 'active' });
  const pr1 = await CpsProduct.create({ code: 'SVIP_M', name: '超级会员月卡', unit_price: 99, status: 'active' });

  fx = { d1, d2, u1, p1, ch1, ch2, pr1 };
});

test.after(async () => {
  await sequelize.close();
});

test('% 与 _ 按字面量匹配不作为通配符，项目命中带自身归属 year/quarter 与 focus=id', async () => {
  const req = {
    query: { q: '100%' },
    access: { dataScopeType: 'all', permissions: ['dashboard.read', 'project.read', 'cps.read'] },
  };
  const res = makeRes();
  await globalSearch(req, res);
  assert.equal(res.body.code, 0);
  const names = res.body.data.map((x) => x.title);
  assert.ok(names.includes('目标100%冲刺项目'));
  assert.ok(!names.includes('目标1000冲刺项目'), '% 不得把 1000 当通配命中');
  const hit = res.body.data.find((x) => x.id === fx.p1.id);
  assert.equal(hit.url, `/projects?focus=${fx.p1.id}&year=2025&quarter=Q2`);
});

test('跨部门、无 CPS 权限、周报结论可见性隔离全部生效', async () => {
  // 部门成员：搜 100% 不能看到二部项目，搜周报独有结论不能看到全公司结论，搜渠道不能看到 CPS
  const reqDept = {
    query: { q: '100%' },
    access: { dataScopeType: 'department', deptId: fx.d1.id, permissions: ['dashboard.read', 'project.read'] },
  };
  const r1 = makeRes();
  await globalSearch(reqDept, r1);
  assert.ok(!r1.body.data.some((x) => x.title.includes('二部保密')));

  const reqReport = {
    query: { q: '独有结论关键词XYZ' },
    access: { dataScopeType: 'department', deptId: fx.d1.id, permissions: ['dashboard.read', 'weekly_report.read'] },
  };
  const r2 = makeRes();
  await globalSearch(reqReport, r2);
  assert.equal(r2.body.data.length, 0, '非全范围账号不得搜到全公司周报结论');

  // 管理员可搜到周报结论 + CPS 渠道与产品
  const reqAdminReport = {
    query: { q: '独有结论关键词XYZ' },
    access: { dataScopeType: 'all', permissions: ['dashboard.read', 'weekly_report.read'] },
  };
  const r3 = makeRes();
  await globalSearch(reqAdminReport, r3);
  assert.equal(r3.body.data.length, 1);
  assert.equal(r3.body.data[0].type, 'weekly_report');

  const reqNoCps = {
    query: { q: '阿尔法' },
    access: { dataScopeType: 'all', permissions: ['dashboard.read'] },
  };
  const r4 = makeRes();
  await globalSearch(reqNoCps, r4);
  assert.equal(r4.body.data.length, 0, '无 cps.read 不得返回 CPS 渠道');

  const reqChannelScoped = {
    query: { q: '渠道' },
    access: { dataScopeType: 'cps_channel', dataScopeValue: fx.ch1.id, cpsChannelId: fx.ch1.id, permissions: ['cps.read'] },
  };
  const r5 = makeRes();
  await globalSearch(reqChannelScoped, r5);
  assert.equal(r5.body.data.length, 1);
  assert.equal(r5.body.data[0].title, '阿尔法渠道');
});

test('ASCII 大小写不敏感：小写 svip_m / alpha_1 可命中大写编码产品与渠道', async () => {
  const req = {
    query: { q: 'svip_m' },
    access: { dataScopeType: 'all', permissions: ['dashboard.read', 'cps.read'] },
  };
  const res = makeRes();
  await globalSearch(req, res);
  assert.equal(res.body.code, 0);
  assert.ok(res.body.data.some((x) => x.type === 'cps_product' && x.title === '超级会员月卡'));

  const req2 = {
    query: { q: 'alpha_1' },
    access: { dataScopeType: 'all', permissions: ['dashboard.read', 'cps.read'] },
  };
  const res2 = makeRes();
  await globalSearch(req2, res2);
  assert.ok(res2.body.data.some((x) => x.type === 'cps_channel' && x.title === '阿尔法渠道'));
});
