/**
 * 商机雷达一期回归：
 *  - 联网来源的依据校验：quote 必须是候选摘要/标题的子串，ref 必须存在，否则丢弃
 *  - 去重：同 project + 同链接只进一次；无链接按来源+标题
 *  - 未配置联网检索时只用内部来源，sources.web = 'not_configured'
 *  - 状态机：ignored 必填原因；adopted 生成行动项并回填；已处理不可再改；采纳需 action_item.create
 *  - 跨项目列表按 self / department / all 收窄
 *  - 每日次数上限
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
delete process.env.SEARCH_API_PROVIDER; delete process.env.SEARCH_API_KEY;

const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../src/models');
const { sequelize, Department, User, Project, ProjectOpportunity, ActionItem } = models;
const webSearch = require('../src/services/search/webSearchAdapter');
const llm = require('../src/ai/services/aiLLMProvider');
const aiOpp = require('../src/ai/services/aiOpportunityService');
const svc = require('../src/services/opportunitySearchService');
const ctl = require('../src/controllers/projectOpportunityController');

function mockRes() { const r = { statusCode: 200, body: null }; r.status = (c) => { r.statusCode = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; }
let dept1, dept2, admin, staff1, mgr2, p1, p2;

test.before(async () => {
  await sequelize.sync({ force: true });
  dept1 = await Department.create({ name: '拓展组' });
  dept2 = await Department.create({ name: '运营组' });
  admin = await User.create({ username: 'a', name: '管理员', password_hash: 'x', role: 'admin', status: 'active' });
  staff1 = await User.create({ username: 's1', name: '甲', password_hash: 'x', role: 'dept_staff', dept_id: dept1.id, status: 'active' });
  mgr2 = await User.create({ username: 'm2', name: '乙', password_hash: 'x', role: 'dept_manager', dept_id: dept2.id, status: 'active' });
  p1 = await Project.create({ dept_id: dept1.id, name: '鸿蒙有礼', type: '渠道合作', goal: '与华为高频沟通确保收入贡献最大化', quarter: 'Q3', owner_user_id: staff1.id, creator_id: staff1.id, owner_name: '甲' });
  p2 = await Project.create({ dept_id: dept2.id, name: '新增支付通道', type: '渠道合作', goal: '落地新增至少 1 个支付通道', quarter: 'Q3', owner_user_id: mgr2.id, creator_id: mgr2.id, owner_name: '乙' });
  // 内部来源打桩：延展机会不真调 LLM
  aiOpp.suggestOpportunities = async id => ({ ok: true, context_project_ids: [id], opportunities: [{ type: 'partner_crossover', title: '华为渠道 × Echo 内容', rationale: '依据：项目文本', action: '把内容包写进礼包', confidence: 'medium', related_projects: [] }] });
});
test.after(async () => { await sequelize.close(); });

const reqOf = (user, extra = {}) => ({ user: { id: user.id, name: user.name, username: user.username, role: user.role, dept_id: user.dept_id, roleLevel: user.role === 'admin' ? 0 : user.role === 'dept_manager' ? 1 : 2 }, access: { role: user.role, permissions: extra.perms || ['ai.use', 'action_item.create'], dataScopeType: extra.scope || 'all', deptId: user.dept_id, userId: user.id }, dataScope: { type: extra.scope || 'all', deptId: user.dept_id, userId: user.id }, deptFilter: extra.scope === 'department' ? user.dept_id : null, params: extra.params || {}, body: extra.body || {}, query: extra.query || {} });

test('未配置联网检索：只用内部来源，web 标记 not_configured，延展机会落库', async () => {
  const r = await svc.searchForProject({ project: p1, user: { id: admin.id }, scope: { type: 'all' } });
  assert.equal(r.sources.web, 'not_configured');
  assert.equal(r.sources.internal, 1);
  assert.equal(r.created, 1);
  const rows = await ProjectOpportunity.findAll({ where: { project_id: p1.id }, raw: true });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source_type, 'internal');
  assert.equal(rows[0].dept_id, dept1.id);
  // 再跑一次：同标题去重
  const r2 = await svc.searchForProject({ project: p1, user: { id: admin.id }, scope: { type: 'all' } });
  assert.equal(r2.created, 0); assert.equal(r2.skipped, 1);
});

test('联网来源：依据必须是候选摘要的子串；编造的 ref / quote 一律丢弃；去重按链接', async () => {
  const origCfg = webSearch.isConfigured, origSearch = webSearch.search, origChat = llm.chatJSON;
  webSearch.isConfigured = () => true;
  webSearch.search = async () => ([
    { title: '华为开发者联盟开放教育类联合运营申报', url: 'https://developer.huawei.com/a?x=1', snippet: '即日起至 9 月 30 日，教育类应用可申报联合运营资源位，入选获首页专区曝光', published: null },
    { title: '某软文', url: 'https://example.com/b', snippet: '限时优惠大促', published: null },
  ]);
  llm.chatJSON = async () => ({ opportunities: [
    { ref: 1, type: 'channel', title: '申报联合运营资源位', quote: '教育类应用可申报联合运营资源位', action: '本周联系华为对接人确认申报口径', confidence: 'high' },
    { ref: 1, type: 'channel', title: '编造的依据', quote: '华为承诺给我们一百万预算', action: 'x', confidence: 'high' },
    { ref: 9, type: 'partner', title: '不存在的来源', quote: '限时优惠', action: 'x', confidence: 'low' },
    { ref: 2, type: 'wrong_type', title: '类型非法回落', quote: '限时优惠大促', action: 'x', confidence: 'weird' },
  ] });
  try {
    const r = await svc.searchForProject({ project: p2, user: { id: admin.id }, scope: { type: 'all' } });
    assert.equal(r.sources.web, 2);
    assert.equal(r.dropped, 2, '编造依据 + 不存在的 ref 各丢一条');
    const rows = await ProjectOpportunity.findAll({ where: { project_id: p2.id, source_type: 'web' }, order: [['id', 'ASC']], raw: true });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].source_url, 'https://developer.huawei.com/a?x=1');
    assert.equal(rows[0].confidence, 'high');
    assert.equal(rows[1].opportunity_type, 'partner', '非法类型回落到 partner');
    assert.equal(rows[1].confidence, 'medium', '非法置信回落 medium');
    // 同链接（带不同 query/hash）去重
    webSearch.search = async () => ([{ title: '同一页', url: 'https://developer.huawei.com/a?x=1#frag', snippet: '教育类应用可申报联合运营资源位', published: null }]);
    llm.chatJSON = async () => ({ opportunities: [{ ref: 1, type: 'channel', title: '重复', quote: '申报联合运营资源位', action: 'y', confidence: 'medium' }] });
    const r2 = await svc.searchForProject({ project: p2, user: { id: admin.id }, scope: { type: 'all' } });
    assert.equal(r2.created, 0, '同链接不重复入库'); assert.ok(r2.skipped >= 1);
  } finally { webSearch.isConfigured = origCfg; webSearch.search = origSearch; llm.chatJSON = origChat; }
});

test('状态机：忽略必填原因；采纳生成行动项并回填；已处理不可再改；无 action_item.create 不能采纳', async () => {
  const row = await ProjectOpportunity.findOne({ where: { project_id: p2.id, source_type: 'web', confidence: 'high' } });
  let res = mockRes();
  await ctl.update(reqOf(mgr2, { scope: 'department', params: { id: row.id }, body: { status: 'ignored' } }), res);
  assert.equal(res.statusCode, 400);
  res = mockRes();
  await ctl.update(reqOf(mgr2, { scope: 'department', params: { id: row.id }, body: { status: 'seen' } }), res);
  assert.equal(res.body.code, 0); assert.equal(res.body.data.status, 'seen');
  res = mockRes();
  await ctl.update(reqOf(mgr2, { scope: 'department', perms: ['ai.use'], params: { id: row.id }, body: { status: 'adopted' } }), res);
  assert.equal(res.statusCode, 403, '没有 action_item.create 不能采纳');
  res = mockRes();
  await ctl.update(reqOf(mgr2, { scope: 'department', params: { id: row.id }, body: { status: 'adopted' } }), res);
  assert.equal(res.body.code, 0, JSON.stringify(res.body));
  assert.equal(res.body.data.status, 'adopted');
  const item = await ActionItem.findByPk(res.body.data.adopted_action_item_id);
  assert.ok(item); assert.equal(item.source_type, 'opportunity'); assert.equal(item.source_id, row.id); assert.equal(item.owner_id, mgr2.id); assert.equal(item.priority, 'high');
  res = mockRes();
  await ctl.update(reqOf(mgr2, { scope: 'department', params: { id: row.id }, body: { status: 'ignored', ignore_reason: '不相关' } }), res);
  assert.equal(res.statusCode, 409, '已采纳不能再改');
  // 别部门的 self 用户看不到这条
  res = mockRes();
  await ctl.update(reqOf(staff1, { scope: 'self', params: { id: row.id }, body: { status: 'seen' } }), res);
  assert.equal(res.statusCode, 403);
});

test('跨项目列表按范围收窄：self 只见自己项目，department 只见本部门，all 全见；q 通配符转义', async () => {
  let res = mockRes(); await ctl.listAll(reqOf(admin), res); assert.ok(res.body.data.length >= 3);
  res = mockRes(); await ctl.listAll(reqOf(staff1, { scope: 'self' }), res);
  assert.ok(res.body.data.length >= 1); assert.ok(res.body.data.every((r) => r.project_id === p1.id));
  res = mockRes(); await ctl.listAll(reqOf(mgr2, { scope: 'department' }), res);
  assert.ok(res.body.data.every((r) => r.dept_id === dept2.id));
  res = mockRes(); await ctl.listAll(reqOf(admin, { query: { q: '%' } }), res);
  assert.equal(res.body.data.length, 0, 'LIKE 通配符必须转义');
  res = mockRes(); await ctl.listAll(reqOf(admin, { query: { q: '联合运营', status: 'adopted' } }), res);
  assert.equal(res.body.data.length, 1);
});

test('每日次数上限', () => {
  const uid = 99999; let last;
  for (let i = 0; i < svc.DAILY_LIMIT; i += 1) last = svc.checkDailyLimit(uid);
  assert.equal(last.ok, true); assert.equal(last.remaining, 0);
  assert.equal(svc.checkDailyLimit(uid).ok, false);
});

test('检索词只由公开的项目类别构成，不含项目名、目标与数字', () => {
  const qs = svc.buildQueries({ name: '新增支付通道', type: '渠道合作', goal: '落地新增至少 1 个支付通道，满足 CPS 的支付需求（100%）' });
  assert.equal(qs.length, 4);
  const all = qs.map((x) => x.q).join(' ');
  assert.ok(!all.includes('新增支付通道'), '项目名不进检索词');
  assert.ok(!/[0-9%（）]/.test(all), '目标里的数字与括号不进检索词');
  assert.deepEqual(svc.buildQueries({ name: '某项目', type: '其他', goal: 'x' }), [], '类别为「其他」时不做联网检索');
  assert.deepEqual(svc.buildQueries({ name: '某项目', type: '', goal: 'x' }), []);
});

test('配额时机：越权拒绝与撞锁 409 都不扣次数；真正跑一次才扣；超额由控制器回 429', async () => {
  const left = (uid) => { let n = 0; while (svc.checkDailyLimit(uid).ok) n += 1; return n; };
  await assert.rejects(
    svc.searchForProject({ project: p2, user: { id: 80001 }, scope: { type: 'self', userId: 80001, deptId: dept2.id, userName: '不存在' } }),
    /无权分析/,
  );
  assert.equal(left(80001), svc.DAILY_LIMIT, '越权拒绝不扣次数');

  const orig = aiOpp.suggestOpportunities;
  let release; const gate = new Promise((r) => { release = r; });
  aiOpp.suggestOpportunities = async (id) => { await gate; return { ok: true, context_project_ids: [id], opportunities: [] }; };
  try {
    const first = svc.searchForProject({ project: p1, user: { id: 80002 }, scope: { type: 'all' } });
    await assert.rejects(svc.searchForProject({ project: p1, user: { id: 80003 }, scope: { type: 'all' } }), /正在搜商机/);
    assert.equal(left(80003), svc.DAILY_LIMIT, '撞锁 409 不扣次数');
    release();
    await first;
    assert.equal(left(80002), svc.DAILY_LIMIT - 1, '真正跑了一次才扣');
  } finally { aiOpp.suggestOpportunities = orig; }

  while (svc.checkDailyLimit(admin.id).ok) { /* 用完当日额度 */ }
  const res = mockRes();
  await ctl.search(reqOf(admin, { params: { id: p1.id } }), res);
  assert.equal(res.statusCode, 429);
  assert.match(res.body.message, /次数已用完/);
});

test('跨项目列表：intel 只给 CPS 内部经营角色，且在 SQL 层排除（不占分页名额）', async () => {
  const intel = await ProjectOpportunity.create({ project_id: p1.id, dept_id: dept1.id, opportunity_type: 'policy', source_type: 'intel', title: '情报线索', confidence: 'medium', status: 'new', dedupe_hash: 'intel-1', found_at: new Date() });
  const base = reqOf(admin);
  let res = mockRes();
  await ctl.listAll({ ...base, access: { ...base.access, permissions: ['ai.use', 'cps.read'] } }, res);
  assert.ok(res.body.data.some((r) => r.id === intel.id), '内部经营角色看得到 intel');
  res = mockRes();
  await ctl.listAll(reqOf(admin, { query: { limit: 1 } }), res);
  assert.equal(res.body.data.length, 1);
  assert.notEqual(res.body.data[0].id, intel.id, '非内部角色：intel 在 SQL 层排除，不占分页名额');
  assert.ok(!res.body.data.some((r) => r.source_type === 'intel'));
});
