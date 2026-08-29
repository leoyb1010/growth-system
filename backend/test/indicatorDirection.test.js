process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const { directionOf, effectiveRate } = require('../src/utils/indicatorDirection');

// 2026-08-29 审计 DT-N4 守卫：反向指标（客诉率）的判定完成率必须方向感知。
// 展示层保留原始 actual/target 比值，这里只锁「判定用的有效完成率」。

test('directionOf: 客诉率是 lower_better，其余默认 higher_better', () => {
  assert.equal(directionOf('客诉率'), 'lower_better');
  assert.equal(directionOf('GMV'), 'higher_better');
  assert.equal(directionOf(null), 'higher_better');
});

test('effectiveRate: 正向指标原样返回', () => {
  assert.equal(effectiveRate('GMV', 500, 1000, 50), 50);
});

test('effectiveRate: 客诉率健康（低于上限）折算为达标，不再被推进预警', () => {
  // target 5%、actual 2% —— 原始 rate 40 会被当「落后」；有效完成率 250 → 封顶 200
  assert.equal(effectiveRate('客诉率', 2, 5, 40), 200);
  // 恰好压线：actual = target → 100，与原始值一致
  assert.equal(effectiveRate('客诉率', 5, 5, 100), 100);
});

test('effectiveRate: 客诉率恶化（超上限 3 倍）折算为落后，不再显示「超前」', () => {
  // target 5%、actual 15% —— 原始 rate 300 会被当「超前」；有效完成率 33
  assert.equal(effectiveRate('客诉率', 15, 5, 300), 33);
});

test('effectiveRate: 边界——零发生视为满分，无目标回退原始值', () => {
  assert.equal(effectiveRate('客诉率', 0, 5, 0), 200);
  assert.equal(effectiveRate('客诉率', 2, 0, 0), 0); // target<=0 无从折算，原样返回
});
