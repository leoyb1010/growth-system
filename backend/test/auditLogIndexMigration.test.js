/**
 * 017_audit_logs_record_index（2026-09-23 v1.101.0）
 * 「某条记录的变更历史」按 table_name + record_id 取、按 created_at 排；补复合索引后查询计划应走索引。
 * 纯新增索引：已有数据原样保留、重复执行零变更。
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Sequelize } = require('sequelize');
const { runMigrations } = require('../src/migrations/run');

test('audit_logs 复合索引：建出来、查询走索引、数据不动、可重放', async () => {
  const dbp = path.join(os.tmpdir(), `mig017_${Date.now()}_${process.hrtime()[1]}.sqlite`);
  const sequelize = new Sequelize({ dialect: 'sqlite', storage: dbp, logging: false });
  try {
    await sequelize.query(`CREATE TABLE audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, table_name VARCHAR(50) NOT NULL,
      record_id INTEGER NOT NULL, action TEXT NOT NULL, operator_id INTEGER NOT NULL, operator_name VARCHAR(50) NOT NULL,
      changed_fields TEXT, old_values TEXT, new_values TEXT, created_at DATETIME NOT NULL)`);
    await sequelize.query(`INSERT INTO audit_logs (table_name, record_id, action, operator_id, operator_name, created_at)
      VALUES ('projects', 7, 'update', 1, 'a', '2026-09-01 10:00:00'), ('kpis', 7, 'update', 1, 'a', '2026-09-02 10:00:00')`);

    await runMigrations(sequelize);
    const [idx] = await sequelize.query("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_audit_logs_table_record'");
    assert.strictEqual(idx.length, 1, '应建出 idx_audit_logs_table_record');

    const [plan] = await sequelize.query("EXPLAIN QUERY PLAN SELECT * FROM audit_logs WHERE table_name='projects' AND record_id=7 ORDER BY created_at DESC");
    assert.ok(plan.some((r) => /idx_audit_logs_table_record/.test(r.detail)), `查询计划应走复合索引：${JSON.stringify(plan)}`);

    const [[{ n }]] = await sequelize.query('SELECT COUNT(*) AS n FROM audit_logs');
    assert.strictEqual(n, 2, '已有数据原样保留');

    const again = await runMigrations(sequelize);
    assert.ok(!again.applied.includes('017_audit_logs_record_index'), '第二次不再应用');
  } finally {
    await sequelize.close();
    fs.rmSync(dbp, { force: true });
  }
});

test('全新库：表还不存在时不记已执行，建表后的下一次启动补上索引', async () => {
  const dbp = path.join(os.tmpdir(), `mig017_fresh_${Date.now()}_${process.hrtime()[1]}.sqlite`);
  const sequelize = new Sequelize({ dialect: 'sqlite', storage: dbp, logging: false });
  try {
    const first = await runMigrations(sequelize);
    assert.ok(!first.applied.includes('017_audit_logs_record_index'), '表不存在时不应记为已执行');
    await sequelize.query(`CREATE TABLE audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, table_name VARCHAR(50) NOT NULL,
      record_id INTEGER NOT NULL, action TEXT NOT NULL, operator_id INTEGER NOT NULL, operator_name VARCHAR(50) NOT NULL,
      changed_fields TEXT, old_values TEXT, new_values TEXT, created_at DATETIME NOT NULL)`);
    const second = await runMigrations(sequelize);
    assert.ok(second.applied.includes('017_audit_logs_record_index'), '建表后的下一次应执行');
    const [idx] = await sequelize.query("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_audit_logs_table_record'");
    assert.strictEqual(idx.length, 1);
  } finally {
    await sequelize.close();
    fs.rmSync(dbp, { force: true });
  }
});
