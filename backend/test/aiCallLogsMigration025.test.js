/**
 * 025_ai_call_logs_structured_trace：老表补三列、历史行不动、可重放；全新库不记已执行。
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Sequelize } = require('sequelize');
const { runMigrations } = require('../src/migrations/run');

const OLD_TABLE = `CREATE TABLE ai_call_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, task_type VARCHAR(50) NOT NULL,
  provider VARCHAR(20) NOT NULL, success TINYINT NOT NULL DEFAULT 0, latency_ms INTEGER, prompt_tokens INTEGER,
  completion_tokens INTEGER, total_tokens INTEGER, error_message TEXT, request_hash VARCHAR(64), created_at DATETIME NOT NULL)`;

test('老表补 structured_status / trace_id / prompt_version，历史行原样，重放零变更', async () => {
  const dbp = path.join(os.tmpdir(), `mig025_${Date.now()}_${process.hrtime()[1]}.sqlite`);
  const sequelize = new Sequelize({ dialect: 'sqlite', storage: dbp, logging: false });
  try {
    await sequelize.query(OLD_TABLE);
    await sequelize.query("INSERT INTO ai_call_logs (task_type, provider, success, total_tokens, created_at) VALUES ('personal_digest', 'deepseek', 1, NULL, '2026-06-01 10:00:00')");
    const r1 = await runMigrations(sequelize);
    assert.ok(r1.applied.includes('025_ai_call_logs_structured_trace'));
    const [cols] = await sequelize.query('PRAGMA table_info(ai_call_logs)');
    const names = cols.map((c) => c.name);
    for (const c of ['structured_status', 'trace_id', 'prompt_version']) assert.ok(names.includes(c), `缺 ${c}`);
    const [[row]] = await sequelize.query('SELECT task_type, structured_status, trace_id FROM ai_call_logs');
    assert.deepStrictEqual(row, { task_type: 'personal_digest', structured_status: null, trace_id: null });
    const r2 = await runMigrations(sequelize);
    assert.ok(!r2.applied.includes('025_ai_call_logs_structured_trace'));
  } finally {
    await sequelize.close();
    fs.rmSync(dbp, { force: true });
  }
});

test('全新库：表不存在时不记已执行', async () => {
  const dbp = path.join(os.tmpdir(), `mig025_fresh_${Date.now()}_${process.hrtime()[1]}.sqlite`);
  const sequelize = new Sequelize({ dialect: 'sqlite', storage: dbp, logging: false });
  try {
    const first = await runMigrations(sequelize);
    assert.ok(!first.applied.includes('025_ai_call_logs_structured_trace'));
  } finally {
    await sequelize.close();
    fs.rmSync(dbp, { force: true });
  }
});
