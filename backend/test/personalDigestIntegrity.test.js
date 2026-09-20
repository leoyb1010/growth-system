const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createRequire } = require('node:module');
const filename = path.resolve(__dirname, '../src/ai/services/aiPersonalDigestService.js');
const source = fs.readFileSync(filename, 'utf8');
function harness(aiResult) {
  const realRequire = createRequire(filename), cache = new Map();
  let owned = true, contextCalls = 0, aiCalls = 0;
  const saved = [], module = { exports: {} };
  const mocks = {
    '../../models': { ActionItem: { findAll: async () => [] }, AiUserDigest: { create: async row => { saved.push(row); return { id: saved.length }; } }, AiUserDigestItem: { bulkCreate: async () => [] } },
    './aiContextService': { assembleContext: async ({ currentUser }) => {
      contextCalls++;
      const visible = owned && currentUser.dataScopeType === 'all';
      return { pageData: { projects: visible ? [{ id: 42, name: 'Authentic synthetic project', due_date: '2026-10-01' }] : [] }, derivedSignals: { projectSignals: visible ? [{ projectId: 42, riskLevel: 'high', riskSources: [{ desc: 'Authentic synthetic risk' }] }] : [] } };
    } },
    './aiLLMProvider': { isAvailable: () => aiResult !== undefined, chatJSON: async () => { aiCalls++; return aiResult; } },
    '../../services/aiCacheService': { createCacheKey: (task, input) => JSON.stringify({ task, input }), getCached: async key => cache.get(key), setCached: async (key, task, result) => cache.set(key, result), TASK_CACHE_TTL: { personal_digest: 300 } },
  };
  vm.runInThisContext(`(function(require,module,exports){${source}\n})`, { filename })(id => Object.hasOwn(mocks, id) ? mocks[id] : realRequire(id), module, module.exports);
  return { service: module.exports, saved, stats: () => ({ contextCalls, aiCalls }), revoke: () => { owned = false; } };
}
const person = { id: 1, role: 'dept_manager', deptId: 2, dataScopeType: 'all', dataScopeValue: null };
test('invented sources fall back to authentic rules and never persist an invented summary', async () => {
  const h = harness({ summary: 'Unsupported summary', items: [{ type: 'project_risk', source_type: 'project', source_id: 99999, title: 'Invented project' }] });
  const result = await h.service.generateForUser(person);
  assert.equal(result.items.length, 1); assert.equal(result.items[0].source_id, 42);
  assert.equal(result.generated_by, 'rule'); assert.ok(!result.summary.includes('Unsupported'));
  assert.equal(h.saved[0].generated_by, 'rule');
});
test('valid rewriting keeps authentic identity, deadline and priority; duplicate/unknown identities are discarded', async () => {
  const item = { type: 'project_risk', source_type: 'project', source_id: 42, title: 'Clearer project title', description: 'Clearer wording', due_date: '2099-01-01', priority: 'low' };
  const h = harness({ summary: 'There are 99 items', items: [null, item, item, { ...item, source_id: 77 }, { ...item, type: 'kpi' }] });
  const result = await h.service.generateForUser(person);
  assert.equal(result.items.length, 1); assert.equal(result.items[0].title, item.title);
  assert.equal(result.items[0].due_date, '2026-10-01'); assert.equal(result.items[0].priority, 'high');
  assert.equal(result.generated_by, 'ai'); assert.equal(result.risk_count, 1);
  assert.ok(!result.summary.includes('99'));
});
test('scope narrowing and ownership changes invalidate cache while identical inputs reuse polished results', async () => {
  const h = harness({ items: [{ type: 'project_risk', source_type: 'project', source_id: 42, title: 'Valid' }] });
  assert.equal((await h.service.generateForUser(person)).items.length, 1);
  await h.service.generateForUser(person);
  assert.deepEqual(h.stats(), { contextCalls: 2, aiCalls: 1 });
  assert.equal((await h.service.generateForUser({ ...person, dataScopeType: 'self' })).items.length, 0);
  h.revoke();
  assert.equal((await h.service.generateForUser(person)).items.length, 0);
  assert.equal(h.stats().contextCalls, 4);
});
test('empty valid rules remain a truthful rule-based empty state without supplier calls', async () => {
  const h = harness({ items: [] }); h.revoke();
  const result = await h.service.generateForUser(person);
  assert.equal(result.items.length, 0); assert.equal(result.generated_by, 'rule');
  assert.equal(h.stats().aiCalls, 0);
});
