const test = require('node:test');
const assert = require('node:assert/strict');
const { getProjectTimeProgress, getQuarterTimeProgress } = require('../src/utils/timeProgress');

const NOW = new Date(2026, 9, 12, 12, 0, 0); // 2026-10-12

test('本季项目沿用季度时间进度', () => {
  assert.equal(getProjectTimeProgress({ quarter: 'Q4', year: 2026, status: '进行中', due_date: '2026-11-30' }, NOW),
    getQuarterTimeProgress('Q4', 2026, NOW));
});

test('Q3 承接、未到期的项目按「所属季度起点 → 到期日」算，不再恒为 100%', () => {
  const tp = getProjectTimeProgress({ quarter: 'Q3', year: 2026, status: '进行中', due_date: '2026-11-30' }, NOW);
  // 7/1 → 11/30（含当天）共 153 天，已过 103.5 天
  assert.ok(tp > 60 && tp < 75, `tp=${tp}`);
});

test('承接项目已逾期 → 100%', () => {
  assert.equal(getProjectTimeProgress({ quarter: 'Q3', year: 2026, status: '进行中', due_date: '2026-09-30' }, NOW), 100);
});

test('承接项目没有到期日 → 按当前季度', () => {
  assert.equal(getProjectTimeProgress({ quarter: 'Q3', year: 2026, status: '进行中' }, NOW),
    getQuarterTimeProgress('Q4', 2026, NOW));
});

test('已完成的往季项目保持 100%', () => {
  assert.equal(getProjectTimeProgress({ quarter: 'Q3', year: 2026, status: '完成', due_date: '2026-11-30' }, NOW), 100);
});
