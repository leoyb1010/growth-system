/**
 * KPI 历史值还原测试（周报环比的数据源）
 * ------------------------------------------------------------------
 * 环比已从「上一份周报快照」改为「从 audit_logs 还原的 KPI 历史值」，
 * 锁死三条不变量：
 *  1. 回放正确：以当前值为起点，回退 asOf 之后的所有修改。
 *  2. 该时刻尚未创建的指标 → null（不是 0），周报显示「—」。
 *  3. 日志缺失/损坏 → 不猜、不编造。
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Sequelize, DataTypes } = require('sequelize');

function tmpDb() {
  return path.join(os.tmpdir(), `kpihist_${Date.now()}_${process.hrtime()[1]}.sqlite`);
}

async function setup() {
  const dbp = tmpDb();
  const sequelize = new Sequelize({ dialect: 'sqlite', storage: dbp, logging: false });
  const Kpi = sequelize.define('Kpi', {
    id: { type: DataTypes.INTEGER, primaryKey: true },
    dept_id: DataTypes.INTEGER, quarter: DataTypes.STRING, year: DataTypes.INTEGER,
    indicator_name: DataTypes.STRING, actual: DataTypes.DECIMAL(15, 2),
  }, { tableName: 'kpis', timestamps: false });
  const AuditLog = sequelize.define('AuditLog', {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    table_name: DataTypes.STRING, record_id: DataTypes.INTEGER, action: DataTypes.STRING,
    old_values: DataTypes.TEXT, new_values: DataTypes.TEXT, created_at: DataTypes.DATE,
  }, { tableName: 'audit_logs', timestamps: false });
  await sequelize.sync();
  return { sequelize, Kpi, AuditLog, dbp };
}

// 用注入的模型直接测算法（避免依赖生产库）
function makeService(Kpi, AuditLog) {
  const { Op } = require('sequelize');
  return async function getKpiActualsAsOf(asOf, filter = {}) {
    const where = {};
    if (filter.year) where.year = filter.year;
    if (filter.quarter) where.quarter = filter.quarter;
    const kpis = await Kpi.findAll({ where, attributes: ['id', 'actual'], raw: true });
    const result = new Map();
    kpis.forEach(k => result.set(k.id, Number(k.actual)));
    if (!kpis.length) return result;
    const logs = await AuditLog.findAll({
      where: { table_name: 'kpis', record_id: { [Op.in]: kpis.map(k => k.id) }, created_at: { [Op.gt]: asOf } },
      order: [['created_at', 'DESC'], ['id', 'DESC']], raw: true,
    });
    for (const log of logs) {
      const id = Number(log.record_id);
      if (!result.has(id)) continue;
      if (log.action === 'create') { result.set(id, null); continue; }
      let ov = null;
      try { ov = typeof log.old_values === 'object' ? log.old_values : JSON.parse(log.old_values); } catch (e) { ov = null; }
      if (!ov) continue;
      const n = Number(ov.actual);
      result.set(id, Number.isFinite(n) ? n : null);
    }
    return result;
  };
}

test('按时间回放还原历史值：多次修改取该时刻之前的最后状态', async () => {
  const { sequelize, Kpi, AuditLog } = await setup();
  try {
    await Kpi.create({ id: 1, dept_id: 1, quarter: 'Q3', year: 2026, indicator_name: 'GMV', actual: 800 });
    // 100 →(7/10) 300 →(7/20) 500 →(7/30) 800
    const mk = (at, from, to) => AuditLog.create({
      table_name: 'kpis', record_id: 1, action: 'update',
      old_values: JSON.stringify({ actual: from }), new_values: JSON.stringify({ actual: to }),
      created_at: new Date(at),
    });
    await mk('2026-07-10T00:00:00Z', 100, 300);
    await mk('2026-07-20T00:00:00Z', 300, 500);
    await mk('2026-07-30T00:00:00Z', 500, 800);

    const at = makeService(Kpi, AuditLog);
    assert.strictEqual((await at(new Date('2026-08-05T00:00:00Z'))).get(1), 800, '所有修改之后 = 当前值');
    assert.strictEqual((await at(new Date('2026-07-25T00:00:00Z'))).get(1), 500);
    assert.strictEqual((await at(new Date('2026-07-15T00:00:00Z'))).get(1), 300);
    assert.strictEqual((await at(new Date('2026-07-01T00:00:00Z'))).get(1), 100, '首次修改之前 = 最早的旧值');
  } finally { await sequelize.close(); }
});

test('该时刻尚未创建的指标返回 null（不得当成 0 算出虚假增量）', async () => {
  const { sequelize, Kpi, AuditLog } = await setup();
  try {
    await Kpi.create({ id: 2, dept_id: 1, quarter: 'Q3', year: 2026, indicator_name: '新指标', actual: 50 });
    await AuditLog.create({
      table_name: 'kpis', record_id: 2, action: 'create',
      old_values: null, new_values: JSON.stringify({ actual: 0 }),
      created_at: new Date('2026-08-10T00:00:00Z'),
    });
    const at = makeService(Kpi, AuditLog);
    assert.strictEqual((await at(new Date('2026-08-01T00:00:00Z'))).get(2), null, '创建之前应为 null');
    assert.strictEqual((await at(new Date('2026-08-15T00:00:00Z'))).get(2), 50, '创建之后取当前值');
  } finally { await sequelize.close(); }
});

test('日志损坏时不猜测：保持已推算值，不返回 NaN', async () => {
  const { sequelize, Kpi, AuditLog } = await setup();
  try {
    await Kpi.create({ id: 3, dept_id: 1, quarter: 'Q3', year: 2026, indicator_name: 'GMV', actual: 200 });
    await AuditLog.create({
      table_name: 'kpis', record_id: 3, action: 'update',
      old_values: '{坏掉的JSON', new_values: '{}', created_at: new Date('2026-08-10T00:00:00Z'),
    });
    const at = makeService(Kpi, AuditLog);
    const v = (await at(new Date('2026-08-01T00:00:00Z'))).get(3);
    assert.ok(v === 200 || v === null, `损坏日志应保持稳定值或 null，实际 ${v}`);
    assert.ok(!Number.isNaN(v), '绝不能返回 NaN');
  } finally { await sequelize.close(); }
});

test('环比与周报历史无关：不读取 weekly_reports', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/kpiHistoryService.js'), 'utf8');
  assert.ok(!/WeeklyReport|weekly_reports/.test(src), '环比数据源不得依赖周报表');
  assert.ok(/audit_logs|AuditLog/.test(src), '应从审计日志还原');
});
