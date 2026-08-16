/**
 * 周报「本周进展」取数窗口测试
 * ------------------------------------------------------------------
 * 团队实际是在周期结束后(通常下一个周五)才集中补写本周进展。
 * 若窗口只认 updated_at ∈ [周一, 周日]，这些补录条目会被整批漏掉——
 * 2026-08-03 那周就因此只出了 4 个项目，而真正写了进展的 11 个(08-14 补录)全部落选。
 * 此测试锁死「补录期」不被误删。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '../src/services/weeklyReportService.js'), 'utf8');

test('本周进展的兜底窗口必须包含补录期，不能只到 week_end', () => {
  assert.ok(/SETTLEMENT_DAYS/.test(SRC), '必须保留补录期常量');
  assert.ok(
    /updated_at:\s*\{\s*\[Op\.between\]:\s*\[weekStart,\s*settlementEnd\]/.test(SRC),
    '兜底窗口应为 [weekStart, settlementEnd]，改回 weekEnd 会重现「只出 4 个项目」'
  );
  assert.ok(
    !/updated_at:\s*\{\s*\[Op\.between\]:\s*\[weekStart,\s*weekEnd\]\s*\},\s*\n\s*weekly_progress/.test(SRC),
    '不得退回到只截到 week_end 的旧窗口'
  );
});

test('补录期不得超过当前时刻（避免把未来数据算进本期）', () => {
  assert.ok(/Math\.min\(/.test(SRC) && /Date\.now\(\)/.test(SRC), '窗口上界需与当前时刻取小');
});

test('下周重点工作 / 本周关注 不设时间窗（按内容取，全量）', () => {
  // 这两块取的是「当前填了 next_week_focus / 处于风险或待决策」的项目，与周期无关，
  // 一旦被加上 updated_at 窗口就会莫名少条目。
  const focusBlock = SRC.slice(SRC.indexOf('const focusWhere'), SRC.indexOf('const focusWhere') + 400);
  assert.ok(!/updated_at:\s*\{\s*\[Op\.between\]/.test(focusBlock), '下周重点工作不应加时间窗');
  const attnIdx = SRC.indexOf('const attentionWhere');
  const attnBlock = SRC.slice(attnIdx, attnIdx + 400);
  assert.ok(!/updated_at:\s*\{\s*\[Op\.between\]/.test(attnBlock), '本周关注不应加时间窗');
});
