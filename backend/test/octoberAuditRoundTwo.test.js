process.env.NODE_ENV = 'test'; process.env.DB_DIALECT = 'sqlite'; process.env.DB_STORAGE = ':memory:';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const models = require('../src/models');
const identity = require('../src/services/agentIdentityService');
test.after(() => models.sequelize.close());

test('one-time Agent binding code cannot authorize two simultaneous identities', async (t) => {
  t.mock.method(models.User, 'findByPk', async () => { await new Promise(r => setTimeout(r, 5)); return { id: 12, role: 'admin', status: 'active' }; });
  let created = 0;
  t.mock.method(models.AgentIdentity, 'findOrCreate', async () => { created++; return [{ isNewRecord: true }, true]; });
  const code = identity.createBindCode({ id: 12 }).code;
  const result = await Promise.allSettled(['a', 'b'].map(externalUserId => identity.completeBind({ code, provider: 'synthetic', externalUserId })));
  assert.equal(result.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(created, 1);
});

test('binding rechecks current permission and password reset status', async (t) => {
  let created = 0;
  t.mock.method(models.AgentIdentity, 'findOrCreate', async () => { created++; return [{ isNewRecord: true }, true]; });
  for (const user of [{ id: 12, role: 'admin', status: 'active', must_change_password: true }, { id: 12, role: 'cps_channel_viewer', status: 'active' }]) {
    const stub = t.mock.method(models.User, 'findByPk', async () => user);
    const code = identity.createBindCode(user).code;
    await assert.rejects(identity.completeBind({ code, provider: 'synthetic', externalUserId: 'readonly' }));
    stub.mock.restore();
  }
  assert.equal(created, 0);
});

test('health cannot use a permanently true startup frontend flag', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/app.js'), 'utf8');
  const expression = source.match(/const frontendOk = ([^;]+);/)[1];
  const actual = new Function('indexHtmlExists', 'frontendReadyNow', `return ${expression}`)(true, () => false);
  assert.equal(actual, false, 'removed frontend must fail readiness after the TTL');
});
