const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Sequelize, DataTypes } = require('sequelize');
const source = fs.readFileSync(path.join(__dirname, '../src/services/popoDeliveryService.js'), 'utf8');

function loadDelivery(model, env = {}, text = source) {
  const module = { exports: {} };
  const safeRequire = name => {
    if (name === '../models') return { NotificationDelivery: model };
    if (['crypto', 'path'].includes(name)) return require(name);
    if (name === '../utils/cnHolidays') return require('../src/utils/cnHolidays');
    if (name === 'fs') return new Proxy({}, { get() { throw new Error('No file ledger permitted in this test'); } });
    throw new Error(`Unexpected dependency ${name}`);
  };
  vm.runInNewContext(text, { require: safeRequire, module, process: { env }, __dirname, Date });
  return module.exports;
}

async function withLedger(run) {
  const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  const Ledger = db.define('Claim', {
    key: { type: DataTypes.STRING, unique: true }, receiver_hash: DataTypes.STRING,
    category: DataTypes.STRING, status: DataTypes.STRING, error_code: DataTypes.STRING, message_id: DataTypes.STRING,
  });
  try { await Ledger.sync(); await run(Ledger); } finally { await db.close(); }
}
const args = { receiver: 'synthetic@example.invalid', policy: { kind: 'daily_summary', target: true }, now: new Date('2026-09-11T02:00:00Z') };

test('failed POPO retry is claimed atomically: two selected failed snapshots produce one delivery', { timeout: 5000 }, async () => {
  await withLedger(async Ledger => {
    const svc = loadDelivery(Ledger);
    await assert.rejects(svc.deliver({ ...args, transport: async () => { throw Object.assign(new Error('known failure'), { popoCode: 65611 }); } }));
    const findOne = Ledger.findOne.bind(Ledger);
    let reads = 0, release;
    const barrier = new Promise(resolve => { release = resolve; });
    Ledger.findOne = async options => {
      const row = await findOne(options);
      if (++reads <= 2) { if (reads === 2) release(); await barrier; }
      return row;
    };
    let sends = 0;
    const retry = { ...args, transport: async () => { sends++; return { messageId: 'synthetic-id' }; } };
    await Promise.all([svc.deliver(retry), svc.deliver(retry)]);
    assert.equal(sends, 1);
    assert.equal((await findOne()).status, 'sent');
  });
});

test('pending, sent and unknown deliveries never retry; audit mode never accesses ledger or transport', async () => {
  for (const status of ['pending', 'sent', 'unknown']) {
    const model = { create: async () => { throw Object.assign(new Error('duplicate'), { name: 'SequelizeUniqueConstraintError' }); },
      findOne: async () => ({ status }), update: async () => { throw new Error('Unexpected claim'); } };
    let sends = 0;
    const result = await loadDelivery(model).deliver({ ...args, transport: async () => { sends++; } });
    assert.equal(result.reason, 'deduplicated'); assert.equal(sends, 0);
  }
  const noAccess = new Proxy({}, { get() { throw new Error('Audit must not read ledger'); } });
  const result = await loadDelivery(noAccess, { AUDIT_MODE: '1' }).deliver({ ...args, transport: async () => { throw new Error('No network'); } });
  assert.equal(result.reason, 'notification_policy');
});
