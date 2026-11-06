/**
 * 迁移 029（CPS 活系统一期）：在「传进来的那个实例」上建三张新表；幂等；不碰任何既有表。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Sequelize } = require('sequelize');

process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';

const { runMigrations } = require('../src/migrations/run');
const { CPS_LIVING_DEFS } = require('../src/models');

const mig = require('../src/migrations/migrations').find((m) => m.id === '029_cps_living_system');
const tmp = () => path.join(os.tmpdir(), `mig029_${Date.now()}_${process.hrtime()[1]}.sqlite`);

test('029 单独执行：建出的三张表与模型定义逐列一致；重放无副作用；既有 CPS 表结构与数据不动', async () => {
  assert.ok(mig, '迁移 029 必须注册');
  const dbp = tmp();
  const sq = new Sequelize({ dialect: 'sqlite', storage: dbp, logging: false });
  try {
    await sq.query('CREATE TABLE cps_daily_metrics (id INTEGER PRIMARY KEY, stat_date DATE, channel_id INTEGER, actual_amount DECIMAL(15,2))');
    await sq.query("INSERT INTO cps_daily_metrics VALUES (1, '2026-11-05', 1, 100.5)");
    const [colsBefore] = await sq.query('PRAGMA table_info(cps_daily_metrics)');
    const [tablesBefore] = await sq.query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");

    await mig.up(sq);
    for (const [name, table] of [['CpsInsight', 'cps_insights'], ['CpsDailyBrief', 'cps_daily_briefs'], ['CpsAction', 'cps_actions']]) {
      // eslint-disable-next-line no-await-in-loop
      const [cols] = await sq.query(`PRAGMA table_info(${table})`);
      const expected = Object.keys(CPS_LIVING_DEFS[name]()[0]).concat(['created_at', 'updated_at']).sort();
      assert.deepEqual(cols.map((c) => c.name).sort(), expected, `${table} 列与模型不一致`);
    }
    const [idx] = await sq.query("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='cps_insights'");
    assert.ok(idx.length >= 3, 'cps_insights 的索引要建出来');
    const [tablesAfter] = await sq.query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
    // sqlite_sequence 是 SQLite 第一次遇到 AUTOINCREMENT 时自建的内部表，不算业务表
    const added = tablesAfter.map((t) => t.name).filter((n) => n !== 'sqlite_sequence' && !tablesBefore.some((b) => b.name === n));
    assert.deepEqual(added.sort(), ['cps_actions', 'cps_daily_briefs', 'cps_insights'], '只新增这三张表');

    await mig.up(sq); // 重放
    const [colsAfter] = await sq.query('PRAGMA table_info(cps_daily_metrics)');
    assert.deepEqual(colsAfter, colsBefore, '既有表结构不变');
    const [[row]] = await sq.query('SELECT * FROM cps_daily_metrics');
    assert.equal(Number(row.actual_amount), 100.5);
  } finally {
    await sq.close();
    fs.rmSync(dbp, { force: true });
  }
});

test('完整 runner：029 被记账；第二次零应用', async () => {
  const dbp = tmp();
  const sq = new Sequelize({ dialect: 'sqlite', storage: dbp, logging: false });
  try {
    const r1 = await runMigrations(sq);
    assert.ok(r1.applied.includes('029_cps_living_system'));
    const r2 = await runMigrations(sq);
    assert.equal(r2.applied.length, 0);
  } finally {
    await sq.close();
    fs.rmSync(dbp, { force: true });
  }
});
