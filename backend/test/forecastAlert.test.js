/**
 * 预测告警与快照:纯函数层测试(不触库)
 *  - computeMetric 各 metric 的计算与"不适用"边界
 *  - indicatorToRow 快照行映射
 *  - addDaysStr 日期工具
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { _internal: alertInternal, DEFAULT_RULES, INVERSE_INDICATORS } = require('../src/services/forecastAlertService');
const { _internal: snapInternal, CPS_INDICATOR } = require('../src/services/forecastSnapshotService');
const { shouldTrigger } = require('../src/services/cpsAlertService');

const { computeMetric, addDaysStr } = alertInternal;
const { indicatorToRow } = snapInternal;

test('addDaysStr 跨月跨年', () => {
  assert.equal(addDaysStr('2026-08-07', -7), '2026-07-31');
  assert.equal(addDaysStr('2026-01-03', -7), '2025-12-27');
});

test('computeMetric prob_year 直读快照,空值不适用', () => {
  assert.equal(computeMetric('prob_year', { prob_year: 55.2, horizons_json: '{}' }, null).value, 55.2);
  assert.equal(computeMetric('prob_year', { prob_year: null, horizons_json: '{}' }, null), null);
});

test('computeMetric p50_year_drop_pct 需要 7 日前快照且旧值>0', () => {
  const snap = { p50_year: 95, horizons_json: '{}' };
  const prev = { p50_year: 100, snapshot_date: '2026-07-31', horizons_json: '{}' };
  const m = computeMetric('p50_year_drop_pct', snap, prev);
  assert.ok(Math.abs(m.value - 5) < 1e-9, '100→95 应为下修 5%');
  assert.equal(computeMetric('p50_year_drop_pct', snap, null), null, '无对比快照 → 不适用');
  assert.equal(computeMetric('p50_year_drop_pct', snap, { p50_year: 0, horizons_json: '{}' }), null, '旧值为 0 → 不适用');
});

test('computeMetric gap_widen_pct 以回推的全年目标为分母', () => {
  // target = gap + p50 = 130 + 870 = 1000;扩大 30 → 3%
  const snap = { gap_year: 130, p50_year: 870, horizons_json: '{}' };
  const prev = { gap_year: 100, snapshot_date: '2026-07-31', horizons_json: '{}' };
  const m = computeMetric('gap_widen_pct', snap, prev);
  assert.ok(Math.abs(m.value - 3) < 1e-9);
  assert.equal(m.extra.target, 1000);
  // 缺口收窄时值为负,不会触发 >=3 的默认规则
  const shrink = computeMetric('gap_widen_pct', { gap_year: 80, p50_year: 920, horizons_json: '{}' }, prev);
  assert.ok(shrink.value < 0);
});

test('computeMetric cps_renewal_drop_pct 仅作用于 CPS 快照行', () => {
  const snap = { indicator: CPS_INDICATOR, horizons_json: JSON.stringify({ model: { renewal_daily: 85 } }) };
  const prev = { snapshot_date: '2026-07-31', horizons_json: JSON.stringify({ model: { renewal_daily: 100 } }) };
  const m = computeMetric('cps_renewal_drop_pct', snap, prev);
  assert.ok(Math.abs(m.value - 15) < 1e-9, '100→85 应为下滑 15%');
  assert.equal(computeMetric('cps_renewal_drop_pct', { indicator: 'GMV', horizons_json: '{}' }, prev), null, '非 CPS 行不适用');
});

test('computeMetric data_stale_days 按快照日与数据日差值', () => {
  const snap = { indicator: CPS_INDICATOR, snapshot_date: '2026-08-07', horizons_json: JSON.stringify({ as_of: '2026-08-03' }) };
  assert.equal(computeMetric('data_stale_days', snap, null).value, 4);
  assert.equal(computeMetric('data_stale_days', { indicator: CPS_INDICATOR, snapshot_date: '2026-08-07', horizons_json: '{}' }, null), null, '无 as_of 不适用');
});

test('computeMetric 口径护栏:model_version 跨世代时对比类指标不适用', () => {
  // v4 → v5 是口径切换（学习会员移出公司 GMV / 部门白名单），跨世代不可比
  const snap = { p50_year: 90, model_version: 'v5', horizons_json: '{}' };
  const prev = { p50_year: 100, model_version: 'v4', snapshot_date: '2026-07-31', horizons_json: '{}' };
  assert.equal(computeMetric('p50_year_drop_pct', snap, prev), null, '跨口径版本不得误报下修');
  assert.equal(computeMetric('gap_widen_pct', { gap_year: 50, p50_year: 90, model_version: 'v5', horizons_json: '{}' }, { gap_year: 10, model_version: 'v4', horizons_json: '{}' }), null);
  // 同版本正常计算
  const same = computeMetric('p50_year_drop_pct', { p50_year: 95, model_version: 'v4', horizons_json: '{}' }, prev);
  assert.ok(Math.abs(same.value - 5) < 1e-9);
});

test('反向指标(客诉率)不参与告警评估——越低越好,概率模型方向不适用', () => {
  assert.ok(INVERSE_INDICATORS.includes('客诉率'), '客诉率必须在反向指标清单内(上线首日曾误报 2 条)');
});

test('computeMetric 容忍损坏的 horizons_json', () => {
  const snap = { indicator: CPS_INDICATOR, snapshot_date: '2026-08-07', horizons_json: '{not-json' };
  assert.equal(computeMetric('data_stale_days', snap, null), null);
});

test('默认规则与 shouldTrigger 协作:概率 39 触发 critical 与 warning 两级阈值', () => {
  const crit = DEFAULT_RULES.find((r) => r.code === 'FC_PROB_YEAR_CRIT');
  const low = DEFAULT_RULES.find((r) => r.code === 'FC_PROB_YEAR_LOW');
  assert.ok(shouldTrigger(39, crit.operator, crit.threshold_value));
  assert.ok(shouldTrigger(39, low.operator, low.threshold_value));
  assert.ok(!shouldTrigger(65, low.operator, low.threshold_value));
  // evaluateForDate 内按 level 从高到低仅取第一条(此处仅验证阈值方向配置正确)
  assert.ok((crit.threshold_value) < (low.threshold_value));
});

test('indicatorToRow 提取本季/全年 P50、达成概率与缺口', () => {
  const ind = {
    name: 'GMV', unit: '万元',
    basis: { current_quarter: 'Q3' },
    horizons: [
      { key: 'current_quarter', p50: 100.5, confidence: 'medium' },
      { key: 'next_quarter', p50: 110 },
      { key: 'half_year', p50: 200 },
      { key: 'full_year', p50: 400.25, confidence: 'low' },
    ],
    achievement: {
      current_quarter: { target: 90, prob_pct: 70.1, gap: -10.5 },
      full_year: { target: 450, prob_pct: 55.5, gap: 49.75 },
    },
  };
  const row = indicatorToRow(ind, { date: '2026-08-07', scopeType: 'company', scopeId: 0, year: 2026 });
  assert.equal(row.indicator, 'GMV');
  assert.equal(row.scope_type, 'company');
  assert.equal(row.scope_id, 0);
  assert.equal(row.p50_quarter, 100.5);
  assert.equal(row.p50_year, 400.25);
  assert.equal(row.prob_year, 55.5);
  assert.equal(row.gap_year, 49.75);
  assert.equal(row.confidence, 'low');
  const parsed = JSON.parse(row.horizons_json);
  assert.equal(parsed.horizons.length, 4);
});

test('indicatorToRow 无目标(achievement 空)时概率/缺口为 null 而非 NaN', () => {
  const ind = { name: '净利润', unit: '万元', horizons: [{ key: 'current_quarter', p50: 10 }, { key: 'full_year', p50: 40 }], achievement: {} };
  const row = indicatorToRow(ind, { date: '2026-08-07', scopeType: 'dept', scopeId: 3, year: 2026 });
  assert.equal(row.prob_year, null);
  assert.equal(row.gap_year, null);
  assert.equal(row.scope_id, 3);
});
