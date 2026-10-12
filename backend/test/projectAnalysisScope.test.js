process.env.NODE_ENV = 'test';
process.env.DB_STORAGE = ':memory:';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Department, User, Project, ProjectUpdateLog, AiResultCache } = require('../src/models');
const llm = require('../src/ai/services/aiLLMProvider');
const engine = require('../src/ai/services/aiOpportunityService');
const radar = require('../src/services/opportunitySearchService');
const web = require('../src/services/search/webSearchAdapter');
const { scopeFromRequest, projectWhere } = require('../src/utils/projectAnalysisScope');
let own, peer, remote, dept, user, prompts = [];
const original = llm.chatJSON;
const fakeOutput = { opportunities: [{ title: 'Synthetic opportunity', rationale: 'Synthetic source supplied in project input', action: 'Synthetic next step', related_projects: ['Synthetic peer'] }] };
test.before(async () => {
  await sequelize.sync({ force: true });
  dept = await Department.create({ name: 'Synthetic scoped department' });
  const second = await Department.create({ name: 'Synthetic other department' });
  user = await User.create({ username: 'scope_test', name: 'Scope User', password_hash: 'synthetic', status: 'active', role: 'dept_staff', dept_id: dept.id });
  const base = { type: '渠道合作', quarter: 'Q3', goal: 'Synthetic source supplied in project input' };
  own = await Project.create({ ...base, name: 'Synthetic own', dept_id: dept.id, owner_user_id: user.id, creator_id: user.id, owner_name: user.name });
  peer = await Project.create({ ...base, name: 'Synthetic peer', dept_id: dept.id, owner_name: 'Other Owner', goal: 'FORBIDDEN_PEER_MARKER' });
  remote = await Project.create({ ...base, name: 'Synthetic remote', dept_id: second.id, owner_name: 'Remote Owner', goal: 'FORBIDDEN_REMOTE_MARKER' });
  // 2026-10：延展机会改走 chatJSON（进调用日志 + schema 规范化），mock 同步换口
  llm.chatJSON = async ({ userPrompt, normalize }) => { prompts.push(userPrompt); return normalize ? normalize(fakeOutput) : fakeOutput; };
});
test.after(async () => { llm.chatJSON = original; await sequelize.close(); });
const selfScope = () => ({ type: 'self', value: null, deptId: dept.id, userId: user.id, userName: user.name });
test('scope is resolved from authorization context and missing/unknown scope fails closed', () => {
  assert.throws(() => scopeFromRequest({ user: { role: 'admin' } }), /范围/);
  assert.throws(() => projectWhere({ type: 'invalid' }), /范围/);
  assert.deepEqual(scopeFromRequest({ dataScope: selfScope(), access: { dataScopeType: 'all' }, user: user.toJSON() }), selfScope());
});
test('self target and peers are authorized before supplier use, department and all remain useful', async () => {
  const denied = await engine.suggestOpportunities(peer.id, selfScope());
  assert.equal(denied.ok, false); assert.equal(prompts.length, 0);
  const ownResult = await engine.suggestOpportunities(own.id, selfScope());
  assert.equal(ownResult.ok, true); assert.deepEqual(ownResult.context_project_ids, [own.id]);
  assert.ok(!prompts.at(-1).includes('FORBIDDEN_PEER_MARKER'));
  const department = await engine.suggestOpportunities(own.id, { ...selfScope(), type: 'department' });
  assert.ok(department.context_project_ids.includes(peer.id)); assert.ok(!department.context_project_ids.includes(remote.id));
  assert.ok(prompts.at(-1).includes('FORBIDDEN_PEER_MARKER')); assert.ok(!prompts.at(-1).includes('FORBIDDEN_REMOTE_MARKER'));
  const all = await engine.suggestOpportunities(own.id, { ...selfScope(), type: 'all' });
  assert.ok(all.context_project_ids.includes(remote.id));
});
test('cache reuses identical input but invalidates same-count peer edits and progress log changes', async () => {
  const scope = { ...selfScope(), type: 'department' };
  const start = prompts.length;
  assert.equal((await engine.suggestOpportunities(own.id, scope)).cached, true);
  assert.equal(prompts.length, start);
  await peer.update({ goal: 'Changed synthetic peer content' });
  assert.equal((await engine.suggestOpportunities(own.id, scope)).cached, false);
  assert.ok(prompts.at(-1).includes('Changed synthetic peer content'));
  await ProjectUpdateLog.create({ project_id: own.id, update_date: '2026-09-20', progress_content: 'Fresh synthetic log', created_by: user.id });
  assert.equal((await engine.suggestOpportunities(own.id, scope)).cached, false);
  assert.ok(prompts.at(-1).includes('Fresh synthetic log'));
});
test('reassignment prevents a previously cached target from being read', async () => {
  await engine.suggestOpportunities(own.id, selfScope());
  const before = prompts.length;
  await own.update({ owner_user_id: null, creator_id: null, owner_name: 'Different Owner' });
  assert.equal((await engine.suggestOpportunities(own.id, selfScope())).ok, false);
  assert.equal(prompts.length, before);
  await own.update({ owner_user_id: user.id, creator_id: user.id, owner_name: user.name });
});
test('radar denies unauthorized target before any web call and resolves related names only inside context', async () => {
  const originalConfig = web.isConfigured;
  let calls = 0;
  web.isConfigured = () => { calls++; return false; };
  try {
    await assert.rejects(radar.searchForProject({ project: peer, user, scope: selfScope() }), /无权分析/);
    assert.equal(calls, 0);
    const out = { sources: {}, errors: [] };
    const rows = await radar._internal.collectInternal(own, selfScope(), out);
    assert.equal(rows.length, 1); assert.equal(rows[0].related_project_id, null);
    assert.deepEqual(rows[0].context_project_ids, [own.id]);
    const allowed = await radar._internal.collectInternal(own, { ...selfScope(), type: 'department' }, { sources: {}, errors: [] });
    assert.equal(allowed[0].related_project_id, peer.id);
  } finally { web.isConfigured = originalConfig; }
});
