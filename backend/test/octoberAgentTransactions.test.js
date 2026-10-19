process.env.NODE_ENV = 'test'; process.env.DB_DIALECT = process.env.AUDIT_TEST_DIALECT || 'sqlite'; process.env.AUDIT_MODE = '1';
if (process.env.DB_DIALECT !== 'sqlite' && (process.env.CI !== 'true' || process.env.DB_NAME !== 'growth_audit_ci')) throw new Error('Postgres tests require the disposable CI database');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-agent-atomic-'));
process.env.DB_STORAGE = path.join(work, 'synthetic.sqlite');
const test = require('node:test'); const assert = require('node:assert/strict');
const m = require('../src/models');
const { executeDraft } = require('../src/services/agentExecutorService');
const { revertDraft } = require('../src/services/agentRollbackService');
const identity = require('../src/services/agentIdentityService');
const user = { id: 1, name: 'Synthetic', role: 'admin', roleLevel: 0, dept_id: 1 };
test.beforeEach(async () => {
  await m.sequelize.sync({ force: true });
  await m.Department.bulkCreate([{ id: 1, name: 'Synthetic A' }, { id: 2, name: 'Synthetic B' }]);
  await m.User.bulkCreate([{ ...user, username: 'synthetic-a', password_hash: 'not-a-real-hash' }, { ...user, id: 2, username: 'synthetic-b', password_hash: 'not-a-real-hash' }]);
});
test.after(async () => { await m.sequelize.close(); fs.rmSync(work, { recursive: true, force: true }); });
async function draft(operation_type = 'action_item.create', more = {}) {
  const request = await m.AgentRequest.create({ provider: 'test', external_user_id: 'synthetic', raw_text: 'synthetic', user_id: 1 });
  return m.AgentOperationDraft.create({ request_id: request.id, user_id: 1, operation_type, payload: { title: 'Synthetic action' }, preview_text: 'synthetic', confirm_code: '1234', expires_at: new Date(Date.now() + 60000), ...more });
}
test('two preloaded confirmations commit exactly one action and effect', async () => {
  const d = await draft(); const copies = await Promise.all([m.AgentOperationDraft.findByPk(d.id), m.AgentOperationDraft.findByPk(d.id)]);
  const results = await Promise.allSettled(copies.map(copy => executeDraft(copy, user)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1, results.map(r => r.reason?.message).join('; '));
  assert.equal(await m.ActionItem.count(), 1); assert.equal(await m.AgentOperationEffect.count(), 1);
  assert.equal((await d.reload()).status, 'executed');
});
test('effect persistence failure rolls back business write and pending claim', async (t) => {
  const d = await draft();
  t.mock.method(m.AgentOperationEffect, 'create', async () => { throw new Error('synthetic effect failure'); });
  await assert.rejects(executeDraft(d, user), /synthetic effect failure/);
  assert.equal(await m.ActionItem.count(), 0); assert.equal((await d.reload()).status, 'pending');
});
test('downgraded users cannot undo an old write', async () => {
  const d = await draft(); await executeDraft(d, user);
  await assert.rejects(revertDraft(d, { ...user, role: 'supervisor', roleLevel: 2 }), /权限/);
  assert.equal((await m.ActionItem.findOne()).status, 'pending');
});
test('undo refuses to erase a later human edit and keeps its effect unclaimed', async () => {
  const d = await draft(); const item = await executeDraft(d, user);
  await item.update({ title: 'Human edit must survive' });
  await assert.rejects(revertDraft(d, user), /修改|变化/);
  assert.equal((await item.reload()).title, 'Human edit must survive');
  assert.equal(item.status, 'pending'); assert.equal((await m.AgentOperationEffect.findOne()).reverted_at, null);
});
test('project undo rechecks current department/ownership scope', async () => {
  const project = await m.Project.create({ dept_id: 1, management_mode: 'delivery', name: 'Synthetic project', type: 'test', owner_name: 'Synthetic', owner_user_id: 1, creator_id: 1, quarter: 'Q4', year: 2026 });
  const d = await draft('project.quick_update', { target_type: 'project', target_id: project.id, payload: { progress_pct: 25 } });
  await executeDraft(d, user); await project.reload(); await project.update({ dept_id: 2 });
  await assert.rejects(revertDraft(d, { ...user, role: 'dept_staff', roleLevel: 2, dept_id: 1 }), /无权|范围|修改/);
  assert.equal((await project.reload()).progress_pct, 25);
});
test('concurrent undo commits once', async () => {
  const d = await draft(); await executeDraft(d, user);
  const copies = await Promise.all([m.AgentOperationDraft.findByPk(d.id), m.AgentOperationDraft.findByPk(d.id)]);
  const results = await Promise.allSettled(copies.map(copy => revertDraft(copy, user)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1, results.map(r => r.reason?.message).join('; '));
  assert.equal((await d.reload()).status, 'reverted');
  assert.equal(await m.AuditLog.count({ where: { table_name: 'action_items', action: 'delete' } }), 1);
});
test('project completion and undo preserve the closure timestamp with the same effect transaction', async () => {
  const project = await m.Project.create({ dept_id: 1, name: 'Synthetic carryover', type: 'test', owner_name: 'Synthetic', owner_user_id: 1, creator_id: 1, quarter: 'Q3', year: 2026, status: '进行中' });
  const d = await draft('project.quick_update', { target_type: 'project', target_id: project.id, payload: { status: '完成' } });
  await executeDraft(d, user); await project.reload();
  assert.ok(project.closed_at); assert.equal(project.closed_by, user.id);
  const achievement = await m.Achievement.findOne({ where: { project_id: project.id } });
  assert.ok(achievement); assert.equal(achievement.year, new Date().getFullYear());
  assert.equal(achievement.quarter, `Q${Math.floor(new Date().getMonth() / 3) + 1}`);
  await revertDraft(d, user); await project.reload();
  assert.equal(project.status, '进行中'); assert.equal(project.closed_at, null); assert.equal(project.closed_by, null);
  assert.equal(await m.Achievement.count({ where: { project_id: project.id } }), 0);
});
test('two valid codes cannot concurrently take over the same disabled identity', async (t) => {
  const row = await m.AgentIdentity.create({ provider: 'test', external_user_id: 'shared', user_id: 1, status: 'disabled', agent_token_hash: 'synthetic-old' });
  let arrived = 0; let release; const barrier = new Promise(r => { release = r; });
  t.mock.method(m.AgentIdentity, 'findOrCreate', async () => { const stale = await m.AgentIdentity.findByPk(row.id); if (++arrived === 2) release(); await barrier; return [stale, false]; });
  const codes = [identity.createBindCode({ id: 1 }).code, identity.createBindCode({ id: 2 }).code];
  const results = await Promise.allSettled(codes.map(code => identity.completeBind({ code, provider: 'test', externalUserId: 'shared' })));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1, results.map(r => r.reason?.message).join('; '));
});

test('completion undo cannot erase an achievement edited by a human', async () => {
  const project = await m.Project.create({ dept_id: 1, name: 'Synthetic protected completion', type: 'test', owner_name: 'Synthetic', owner_user_id: 1, quarter: 'Q3', year: 2026, status: '进行中' });
  const d = await draft('project.quick_update', { target_type: 'project', target_id: project.id, payload: { status: '完成' } });
  await executeDraft(d, user);
  const achievement = await m.Achievement.findOne({ where: { project_id: project.id } });
  await achievement.update({ description: 'Human edit must survive' });
  await assert.rejects(revertDraft(d, user), /修改/);
  assert.equal((await project.reload()).status, '完成');
  assert.equal((await achievement.reload()).description, 'Human edit must survive');
  assert.equal((await d.reload()).status, 'executed');
});

test('completion undo preserves a pre-existing achievement', async () => {
  const project = await m.Project.create({ dept_id: 1, name: 'Synthetic existing achievement', type: 'test', owner_name: 'Synthetic', owner_user_id: 1, quarter: 'Q3', year: 2026, status: '进行中' });
  const achievement = await m.Achievement.create({ dept_id: 1, project_id: project.id, project_name: project.name, owner_name: 'Synthetic', achievement_type: '其他', quarter: `Q${Math.floor(new Date().getMonth() / 3) + 1}`, year: new Date().getFullYear() });
  const d = await draft('project.quick_update', { target_type: 'project', target_id: project.id, payload: { status: '完成' } });
  await executeDraft(d, user); await revertDraft(d, user);
  assert.ok(await m.Achievement.findByPk(achievement.id));
  assert.equal((await project.reload()).status, '进行中');
});

test('completion effect failure rolls back project closure, achievement, audit and both effects', async t => {
  const project = await m.Project.create({ dept_id: 1, name: 'Synthetic failure', type: 'test', owner_name: 'Synthetic', owner_user_id: 1, quarter: 'Q3', year: 2026, status: '进行中' });
  const d = await draft('project.quick_update', { target_type: 'project', target_id: project.id, payload: { status: '完成' } });
  const createEffect = m.AgentOperationEffect.create.bind(m.AgentOperationEffect);
  t.mock.method(m.AgentOperationEffect, 'create', async (values, options) => {
    if (values.table_name === 'achievements') throw new Error('synthetic completion effect failure');
    return createEffect(values, options);
  });
  await assert.rejects(executeDraft(d, user), /synthetic completion effect failure/);
  await project.reload(); assert.equal(project.status, '进行中'); assert.equal(project.closed_at, null);
  assert.equal(await m.Achievement.count(), 0); assert.equal(await m.AgentOperationEffect.count(), 0);
  assert.equal(await m.AuditLog.count(), 0); assert.equal((await d.reload()).status, 'pending');
});
