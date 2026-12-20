/**
 * 审计 R4 P1-12：走势 / 周报的 KPI 历史回放批量取数；历史不可恢复时保留缺失（null），不画 0。
 */
process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Department, Kpi, AuditLog } = require('../src/models');
const { getDashboardTrend } = require('../src/services/dashboardTrendService');
const { getKpiActualsAsOf, getKpiActualsAtMany, getKpiWeeklyDeltas } = require('../src/services/kpiHistoryService');

let dept;
let gmv;
let cps;

const log = (kpi, oldV, newV, at) => AuditLog.create({
  table_name: 'kpis', record_id: kpi.id, action: 'update',
  old_values: oldV, new_values: newV, operator_id: 1, operator_name: '测试', created_at: new Date(at),
});

test.before(async () => {
  await sequelize.sync({ force: true });
  dept = await Department.create({ id: 1, name: '拓展组', type: 'team' });
  // GMV：链条完整（当前 100），11-25 20→40，12-10 40→100
  gmv = await Kpi.create({ dept_id: dept.id, quarter: 'Q4', year: 2026, indicator_name: 'GMV', target: 200, actual: 100, unit: '万元' });
  await log(gmv, { actual: 20 }, { actual: 40 }, '2026-11-25T10:00:00+08:00');
  await log(gmv, { actual: 40 }, { actual: 100 }, '2026-12-10T10:00:00+08:00');
  // CPS GMV：断链（日志记录 new=10，现值却是 30，中间有一次未记审计的写入）→ 之前时点不可判定
  cps = await Kpi.create({ dept_id: dept.id, quarter: 'Q4', year: 2026, indicator_name: 'CPS GMV', target: 100, actual: 30, unit: '万元' });
  await log(cps, { actual: 5 }, { actual: 10 }, '2026-12-10T10:00:00+08:00');
});
test.after(async () => { await sequelize.close(); });

function capture() {
  const queries = [];
  const logger = (sql) => { if (typeof sql === 'string') queries.push(sql); };
  const prevLogging = sequelize.options.logging;
  const prevQuery = { ...(sequelize.options.query || {}) };
  sequelize.options.logging = logger;
  sequelize.options.query = { ...prevQuery, logging: logger };
  return {
    queries,
    restore() {
      sequelize.options.logging = prevLogging;
      sequelize.options.query = prevQuery;
    },
  };
}
const tableHits = (queries, table) => queries.filter((q) => new RegExp(`from\\s+["\`]?${table}["\`]?`, 'i').test(q)).length;

test('getKpiActualsAtMany 与逐点 getKpiActualsAsOf 结果一致，且只查 1 次 kpis + 1 次 audit_logs', async () => {
  const times = [
    new Date('2026-11-22T23:59:59+08:00'),
    new Date('2026-11-29T23:59:59+08:00'),
    new Date('2026-12-06T23:59:59+08:00'),
    new Date('2026-12-10T12:00:00+08:00'),
  ];
  const cap = capture();
  let batch;
  try {
    batch = await getKpiActualsAtMany(times, { year: 2026, quarter: 'Q4' });
  } finally { cap.restore(); }
  assert.equal(tableHits(cap.queries, 'kpis'), 1);
  assert.equal(tableHits(cap.queries, 'audit_logs'), 1);
  assert.equal(batch.length, times.length);

  for (let i = 0; i < times.length; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const single = await getKpiActualsAsOf(times[i], { year: 2026, quarter: 'Q4' });
    assert.deepEqual([...batch[i].entries()].sort(), [...single.entries()].sort());
  }
  assert.equal(batch[0].get(gmv.id), 20);
  assert.equal(batch[0].get(cps.id), null, '断链 → null');
  assert.equal(batch[1].get(gmv.id), 40);
  assert.equal(batch[2].get(gmv.id), 40);
  assert.equal(batch[3].get(gmv.id), 100);
  assert.equal(batch[3].get(cps.id), 30, '断链日志之前为 null，日志之后无待回放变更 → 当前值');
});

test('断链区间保持 null，日志之后时点回到数值；早于保留窗的时点全为 null', async () => {
  // 12-10 09:00（日志 10:00 之前）回放该日志：当前 30 ≠ 日志 new 10 → 断链 null；12-10 12:00 之后无日志 → 30
  const [beforeLog, afterLog] = await getKpiActualsAtMany([
    new Date('2026-12-10T09:00:00+08:00'),
    new Date('2026-12-10T12:00:00+08:00'),
  ], { year: 2026, quarter: 'Q4' });
  assert.equal(beforeLog.get(cps.id), null);
  assert.equal(afterLog.get(cps.id), 30);

  const [old] = await getKpiActualsAtMany([new Date('2025-01-01T00:00:00+08:00')], { year: 2026, quarter: 'Q4' });
  assert.equal(old.get(gmv.id), null);
});

test('走势批量回放：只查 1 次 audit_logs；缺失点为 null（不画 0），末点仍为当前值', async () => {
  const cap = capture();
  let trend;
  try {
    trend = await getDashboardTrend({
      weeks: 4, year: 2026, quarter: 'Q4', deptId: null,
      now: new Date('2026-12-13T12:00:00+08:00'),
    });
  } finally { cap.restore(); }

  assert.equal(trend.points.length, 4);
  assert.equal(tableHits(cap.queries, 'audit_logs'), 1, 'audit_logs 只查一次（原来每点一次）');
  assert.equal(tableHits(cap.queries, 'kpis'), 2, 'Kpi 当前值 1 次 + 历史回放 1 次');
  assert.deepEqual(trend.gmv, [20, 40, 40, 100]);
  assert.deepEqual(trend.by_dept_gmv[dept.id], [20, 40, 40, 100]);
  // CPS GMV 在 12-10 断链前不可判定 → null；末点用当前值 30
  assert.deepEqual(trend.by_indicator['CPS GMV'], [null, null, null, 30]);
  // 无净利润指标时保持原口径 0
  assert.deepEqual(trend.profit, [0, 0, 0, 0]);
});

test('getKpiWeeklyDeltas 批量回放：任一端不可判定 → delta 为 null', async () => {
  const cap = capture();
  let deltas;
  try {
    deltas = await getKpiWeeklyDeltas('2026-11-29', '2026-12-06', { year: 2026, quarter: 'Q4' });
  } finally { cap.restore(); }
  assert.equal(tableHits(cap.queries, 'kpis'), 1);
  assert.equal(tableHits(cap.queries, 'audit_logs'), 1);
  assert.deepEqual(deltas.get(gmv.id), { start: 40, end: 40, delta: 0 });
  assert.deepEqual(deltas.get(cps.id), { start: null, end: null, delta: null });
});
