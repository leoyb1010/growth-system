/**
 * 预测因素归一化：显式 null 必须等价于"未调整"。
 * 曾因 Number(null) === 0 把 global_growth:null 当成"增速 0%"，预测页首屏比主控台乐观 6.6%。
 */
const test = require('node:test');
const assert = require('node:assert');
const svc = require('../src/services/dashboardForecastService');
const norm = svc._internal.normalizeFactors;

test('normalizeFactors 已导出', () => { assert.ok(typeof norm === 'function', '需导出 normalizeFactors 供测试'); });

test('global_growth: null / undefined / "" 都等价于未调整（null），不是 0', () => {
  for (const v of [null, undefined, '']) {
    assert.strictEqual(norm({ global_growth: v }).global_growth, null, `global_growth=${String(v)}`);
  }
  assert.strictEqual(norm({ global_growth: 0 }).global_growth, 0, '显式 0 应保留为 0');
  assert.strictEqual(norm({ global_growth: '15' }).global_growth, 15);
});

test('season_factor: null 等价于 1，不是 clamp(0)=0.2', () => {
  assert.strictEqual(norm({ season_factor: null }).season_factor, 1);
  assert.strictEqual(norm({}).season_factor, 1);
  assert.strictEqual(norm({ season_factor: 0.9 }).season_factor, 0.9);
});

test('前端"全部默认"的 factors 与空对象产生同一份归一化结果', () => {
  const ui = norm({ scenario: 'neutral', global_growth: null, season_factor: 1, event_pct: 0 });
  const empty = norm({});
  assert.deepStrictEqual(ui, empty);
});
