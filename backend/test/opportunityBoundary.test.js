process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Department, User, Project, ProjectOpportunity, ActionItem } = require('../src/models');
const ctl = require('../src/controllers/projectOpportunityController');
const response = () => ({ statusCode: 200, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; return this; } });
let dept, user, other, own, hidden, serial = 0;
const request = (extra = {}) => ({
  user: { ...user.toJSON(), roleLevel: 2 },
  access: { userId: user.id, dataScopeType: 'self', deptId: dept.id, permissions: ['ai.use', 'action_item.create'] },
  dataScope: { type: 'self', userId: user.id, deptId: dept.id },
  params: {}, body: {}, query: {}, ...extra,
});
const makeRow = (extra = {}) => ProjectOpportunity.create({
  project_id: own.id, dept_id: dept.id, title: 'Synthetic opportunity',
  opportunity_type: 'internal', source_type: 'internal', confidence: 'medium',
  context_project_ids: [own.id], dedupe_hash: 'boundary-' + ++serial, found_at: new Date(), ...extra,
});
test.before(async () => {
  await sequelize.sync({ force: true });
  dept = await Department.create({ name: 'Synthetic department' });
  user = await User.create({ username: 'boundary_owner', name: 'Owner', password_hash: 'synthetic', role: 'dept_staff', status: 'active', dept_id: dept.id });
  other = await User.create({ username: 'boundary_other', name: 'Other', password_hash: 'synthetic', role: 'dept_staff', status: 'active', dept_id: dept.id });
  own = await Project.create({ name: 'Own project', quarter: 'Q3', type: '渠道合作', dept_id: dept.id, owner_user_id: user.id, creator_id: user.id, owner_name: user.name });
  hidden = await Project.create({ name: 'Hidden project', quarter: 'Q3', type: '渠道合作', dept_id: dept.id, owner_user_id: other.id, creator_id: other.id, owner_name: other.name });
});
test.after(() => sequelize.close());
test('project filter and text search intersect scope; legitimate own query remains available', async () => {
  await makeRow({ project_id: hidden.id, context_project_ids: [hidden.id], title: 'Needle hidden' });
  const visible = await makeRow({ title: 'Needle own' });
  let res = response();
  await ctl.listAll(request({ query: { project_id: String(hidden.id), q: 'Needle' } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.length, 0);
  res = response();
  await ctl.listAll(request({ query: { project_id: String(own.id), q: 'Needle' } }), res);
  assert.deepEqual(res.body.data.map(r => r.id), [visible.id]);
});
test('stored internal evidence is reauthorized, including legacy rows and related bare IDs', async () => {
  const foreign = await makeRow({ context_project_ids: [own.id, hidden.id] });
  const legacy = await makeRow({ context_project_ids: null });
  const malformed = await makeRow({ context_project_ids: [own.id, String(hidden.id)] });
  const publicRow = await makeRow({ source_type: 'web', related_project_id: hidden.id });
  const res = response();
  await ctl.listForProject(request({ params: { id: own.id } }), res);
  const ids = res.body.data.map(r => r.id);
  for (const row of [foreign, legacy, malformed]) assert.ok(!ids.includes(row.id));
  const publicResult = res.body.data.find(r => r.id === publicRow.id);
  assert.ok(publicResult, 'legal primary row must not be dropped by related include');
  assert.equal(publicResult.related_project_id, null);
  assert.equal(publicResult.RelatedProject, null);
  const denied = response();
  await ctl.update(request({ params: { id: foreign.id }, body: { status: 'adopted' } }), denied);
  assert.equal(denied.statusCode, 403);
  const all = response();
  await ctl.listForProject(request({ dataScope: { type: 'all' }, params: { id: own.id } }), all);
  assert.ok(all.body.data.some(r => r.id === legacy.id), 'all scope retains old records');
});
test('permission changes revalidate every stored context project', async () => {
  const peer = await Project.create({ name: 'Movable peer', quarter: 'Q3', type: '渠道合作', dept_id: dept.id, owner_user_id: user.id, creator_id: user.id, owner_name: user.name });
  const row = await makeRow({ context_project_ids: [own.id, peer.id] });
  const before = response(); await ctl.listForProject(request({ params: { id: own.id } }), before);
  assert.ok(before.body.data.some(r => r.id === row.id));
  await peer.update({ owner_user_id: other.id, creator_id: other.id, owner_name: other.name });
  const after = response(); await ctl.listForProject(request({ params: { id: own.id } }), after);
  assert.ok(!after.body.data.some(r => r.id === row.id));
});
test('two simultaneous adopts create exactly one action and return a conflict for the loser', async () => {
  const row = await makeRow();
  const original = ProjectOpportunity.findByPk;
  let arrived = 0, release;
  const barrier = new Promise(resolve => { release = resolve; });
  ProjectOpportunity.findByPk = async function(...args) {
    const result = await original.apply(this, args);
    if (Number(args[0]) === row.id) { if (++arrived === 2) release(); await barrier; }
    return result;
  };
  try {
    const a = response(), b = response();
    await Promise.all([a, b].map(res => ctl.update(request({ params: { id: row.id }, body: { status: 'adopted' } }), res)));
    assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 409]);
    assert.equal(await ActionItem.count({ where: { source_type: 'opportunity', source_id: row.id } }), 1);
  } finally { ProjectOpportunity.findByPk = original; }
});
test('failed final state update rolls back claim and created action; retry succeeds', async () => {
  const row = await makeRow();
  const original = ProjectOpportunity.prototype.update;
  ProjectOpportunity.prototype.update = async function(...args) {
    if (this.id === row.id) throw new Error('Synthetic final update failure');
    return original.apply(this, args);
  };
  try {
    const res = response(); await ctl.update(request({ params: { id: row.id }, body: { status: 'adopted' } }), res);
    assert.equal(res.statusCode, 500);
    assert.equal(await ActionItem.count({ where: { source_type: 'opportunity', source_id: row.id } }), 0);
    assert.equal((await ProjectOpportunity.findByPk(row.id)).status, 'new');
  } finally { ProjectOpportunity.prototype.update = original; }
  const retry = response(); await ctl.update(request({ params: { id: row.id }, body: { status: 'adopted' } }), retry);
  assert.equal(retry.statusCode, 200);
  const repeat = response(); await ctl.update(request({ params: { id: row.id }, body: { status: 'seen' } }), repeat);
  assert.equal(repeat.statusCode, 409);
});
test('unknown and missing scope never fall back to admin role', async () => {
  for (const scope of [{}, { type: 'invalid' }]) {
    const res = response();
    await ctl.listAll(request({ dataScope: scope, access: {}, user: { ...user.toJSON(), roleLevel: 0 } }), res);
    assert.notEqual(res.statusCode, 200);
    assert.equal(res.body.data, null);
  }
});
