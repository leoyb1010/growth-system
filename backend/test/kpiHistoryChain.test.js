/**
 * KPI 历史值回放的链条连续性（2026-09-04 S2）
 * ------------------------------------------------------------------
 * getKpiActualsAsOf 以当前值为起点、按 audit_logs 倒序回退 old_values.actual。
 * 若中间有一次**没记审计**的写入（gmvComposition 曾直接 Kpi.update），链条就断了：
 * 继续回退得到的是系统性偏低的数（127 号周报 8 月「本月累计」555 万，真值 955 万）。
 * 锁死：回放每一步前校验「当前推算值 == 该日志 new_values.actual」，不等 → 该时点 null。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { sequelize, Department, Kpi, AuditLog } = require('../src/models');
const { getKpiActualsAsOf } = require('../src/services/kpiHistoryService');

const daysAgo = (n) => new Date(Date.now() - n * 86400000);
let dept;

test.before(async () => {
  await sequelize.sync({ force: true });
  dept = await Department.create({ name: '拓展组-链条测试' });
});
test.after(async () => { await sequelize.close(); });

function log(kpiId, at, from, to) {
  return AuditLog.create({
    table_name: 'kpis', record_id: kpiId, action: 'update', operator_id: 1, operator_name: 't',
    old_values: { actual: from }, new_values: { actual: to }, created_at: at,
  });
}
function kpi(actual) {
  return Kpi.create({ dept_id: dept.id, quarter: 'Q3', year: 2026, indicator_name: 'GMV', target: 2000, actual });
}

test('S2 链条连续：逐条回退得到各时点的真值', async () => {
  const k = await kpi(955);
  await log(k.id, daysAgo(20), 300, 555);
  await log(k.id, daysAgo(10), 555, 955);
  assert.equal((await getKpiActualsAsOf(daysAgo(30))).get(k.id), 300);
  assert.equal((await getKpiActualsAsOf(daysAgo(15))).get(k.id), 555);
  assert.equal((await getKpiActualsAsOf(daysAgo(5))).get(k.id), 955);
});

test('S2 链条断裂（555→955 那次写入没记审计）：该时点返回 null，不给 300 这个错数', async () => {
  const k = await kpi(955);
  await log(k.id, daysAgo(20), 300, 555);   // 之后 555 → 955 的写入无日志
  const m = await getKpiActualsAsOf(daysAgo(30));
  assert.ok(m.has(k.id));
  assert.equal(m.get(k.id), null, '断链必须显示「—」而不是继续回退');
  // 同一批里其它 KPI 的链条不受影响
  const other = await kpi(100);
  await log(other.id, daysAgo(20), 40, 100);
  const m2 = await getKpiActualsAsOf(daysAgo(30));
  assert.equal(m2.get(k.id), null);
  assert.equal(m2.get(other.id), 40);
});

test('S2 容差 0.005：两位小数以内的浮点尾巴不算断链；new_values 缺失时不做校验（保持旧行为）', async () => {
  const k = await kpi(955.004);
  await log(k.id, daysAgo(20), 300, 955);
  assert.equal((await getKpiActualsAsOf(daysAgo(30))).get(k.id), 300);

  const k2 = await kpi(955);
  await AuditLog.create({
    table_name: 'kpis', record_id: k2.id, action: 'update', operator_id: 1, operator_name: 't',
    old_values: { actual: 300 }, new_values: null, created_at: daysAgo(20),
  });
  assert.equal((await getKpiActualsAsOf(daysAgo(30))).get(k2.id), 300);
});

test('S2 create 日志之后的时点不存在该指标 → null（与断链判定共存）', async () => {
  const k = await kpi(955);
  await AuditLog.create({
    table_name: 'kpis', record_id: k.id, action: 'create', operator_id: 1, operator_name: 't',
    old_values: null, new_values: { actual: 0 }, created_at: daysAgo(25),
  });
  await log(k.id, daysAgo(20), 0, 555);   // 555 → 955 无日志（断链）
  assert.equal((await getKpiActualsAsOf(daysAgo(30))).get(k.id), null);
  assert.equal((await getKpiActualsAsOf(daysAgo(22))).get(k.id), null);
});

test('S2 gmvComposition 的派生 GMV 写入必须记审计（它曾是唯一不落 logAudit 的 Kpi 写入路径）', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/utils/gmvComposition.js'), 'utf8');
  const seg = src.slice(src.indexOf('async function recomputeDeptGmvRollup'), src.indexOf('function isDerivedGmvRow'));
  assert.match(seg, /gmvRow\.update\(/);
  assert.match(seg, /logAudit\('kpis',\s*gmvRow\.id/, '派生写入后必须 logAudit，否则 kpiHistoryService 的回放链条会断');
});
