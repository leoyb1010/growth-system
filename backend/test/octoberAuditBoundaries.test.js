process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.AUDIT_MODE = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../src/models');
const identity = require('../src/services/agentIdentityService');
const controller = require('../src/controllers/agentController');
const { validatePasswordStrength } = require('../src/utils/passwordPolicy');
test.after(() => models.sequelize.close());

function response() {
  return { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}
function request() {
  return { body: { provider: 'manual', external_user_id: 'synthetic-user', message_id: 'synthetic-known-id', text: 'retry', agent_token: 'invalid' }, ip: '127.0.0.1', get: () => 'audit-test' };
}

test('anonymous Agent retry cannot read a cached draft or create request records', async (t) => {
  let read = 0; let writes = 0;
  t.mock.method(identity, 'resolveIdentity', async () => null);
  t.mock.method(models.AgentRequest, 'findOne', async () => { read++; return { status: 'pending_confirm', Drafts: [{ id: 1, payload: { title: 'private synthetic draft' } }] }; });
  t.mock.method(models.AgentRequest, 'create', async () => { writes++; return { update: async () => {} }; });
  const res = response(); await controller.inbound(request(), res);
  assert.equal(res.statusCode, 401);
  assert.equal(read, 0); assert.equal(writes, 0);
  assert.equal(res.body.data, null);
});

test('disabled and password-reset Agent identities cannot retrieve cached drafts', async (t) => {
  let reads = 0;
  t.mock.method(models.AgentRequest, 'findOne', async () => { reads++; return { status: 'executed', Drafts: [] }; });
  for (const user of [{ id: 12, role: 'admin', status: 'disabled' }, { id: 12, role: 'admin', status: 'active', must_change_password: true }]) {
    const stub = t.mock.method(identity, 'resolveIdentity', async () => ({ User: user }));
    const res = response(); await controller.inbound(request(), res);
    assert.equal(res.statusCode, 403); stub.mock.restore();
  }
  assert.equal(reads, 0);
});

test('authenticated Agent deduplication is scoped to its current user', async (t) => {
  const user = { id: 12, role: 'admin', status: 'active' };
  const fingerprint = require('../src/utils/accessFingerprint').accessFingerprint(user);
  t.mock.method(identity, 'resolveIdentity', async () => ({ User: user }));
  t.mock.method(models.AgentRequest, 'findOne', async ({ where }) => {
    assert.equal(where.user_id, 12);
    return { status: 'pending_confirm', access_fingerprint: fingerprint,
      Drafts: [{ id: 9, operation_type: 'action_item.create', payload: { title: 'own synthetic draft' } }] };
  });
  const res = response(); await controller.inbound(request(), res);
  assert.equal(res.statusCode, 200); assert.equal(res.body.data.duplicate, true);
  assert.equal(res.body.data.draft.id, 9);
  user.role = 'dept_manager';
  user.dept_id = 2;
  const changed = response(); await controller.inbound(request(), changed);
  assert.equal(changed.statusCode, 403);
  assert.equal(changed.body.data, null);
});

test('legacy weekly report file requires global data scope before filesystem access', async () => {
  const router = require('../src/routes/fileRoutes');
  const handler = router.stack.find((layer) => layer.route?.path === '/weekly-reports/:filename').route.stack.at(-1).handle;
  for (const dataScopeType of ['department', 'self', 'cps_channel', undefined]) {
    const res = response(); handler({ params: { filename: 'synthetic-company.pdf' }, access: { dataScopeType } }, res);
    assert.equal(res.statusCode, 403, String(dataScopeType));
  }
  const mixed = response();
  handler({ params: { filename: 'synthetic-company.pdf' }, access: { dataScopeType: 'all', cpsDataScopeType: 'cps_channel' } }, mixed);
  assert.equal(mixed.statusCode, 403);
});

test('new bcrypt passwords reject silently truncated suffixes including UTF-8 boundaries', () => {
  assert.equal(validatePasswordStrength('A1' + 'x'.repeat(70)), null);
  assert.match(validatePasswordStrength('A1' + 'x'.repeat(71)), /72/);
  assert.match(validatePasswordStrength('A1' + '界'.repeat(24)), /72/);
});
