/**
 * 项目机会引擎 & 指标归档 & 已完成项目泄漏 —— 回归测试
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');

// ---------- 指标归档 ----------
const { isArchivedIndicator, excludeArchived, ARCHIVED_INDICATORS } = require('../src/utils/indicatorLifecycle');

test('已归档指标：私域（语培）GMV 与 高意向客户', () => {
  assert.ok(isArchivedIndicator('私域（语培）GMV'));
  assert.ok(isArchivedIndicator('高意向客户'));
  assert.ok(!isArchivedIndicator('GMV'), '在用指标不得被误归档');
  assert.ok(!isArchivedIndicator('CPS GMV'));
});

test('归档过滤兼容三种字段名，且不误伤在用指标', () => {
  const rows = [
    { indicator_name: 'GMV', v: 1 },
    { indicator: '私域（语培）GMV', v: 2 },
    { name: '高意向客户', v: 3 },
    { indicator_name: '净利润', v: 4 },
  ];
  const kept = excludeArchived(rows).map((r) => r.v);
  assert.deepStrictEqual(kept, [1, 4]);
});

test('归档清单是显式白名单，不靠模糊匹配（避免误伤同名前缀指标）', () => {
  assert.ok(Array.isArray(ARCHIVED_INDICATORS));
  assert.ok(!isArchivedIndicator('私域GMV'), '名称不完全一致的不应被归档');
});

test('预测引擎与周报都接入了归档过滤', () => {
  assert.ok(/excludeArchived/.test(read('services/dashboardForecastService.js')), '预测引擎须排除归档指标');
  assert.ok(/excludeArchived/.test(read('services/weeklyReportService.js')), '周报须排除归档指标');
});

// ---------- 已完成项目泄漏 ----------
test('周报三处筛选都排除已完成项目', () => {
  const src = read('services/weeklyReportService.js');
  const attn = src.slice(src.indexOf('const attentionWhere'), src.indexOf('const attentionWhere') + 260);
  assert.ok(/status:\s*\{\s*\[Op\.ne\]:\s*'完成'\s*\}/.test(attn), '本周关注须排除已完成');
  const focus = src.slice(src.indexOf('const focusWhere'), src.indexOf('const focusWhere') + 260);
  assert.ok(/status:\s*\{\s*\[Op\.ne\]:\s*'完成'\s*\}/.test(focus), '下周重点工作须排除已完成');
  const fb = src.slice(src.indexOf('const fallbackWhere'), src.indexOf('const fallbackWhere') + 320);
  assert.ok(/status:\s*\{\s*\[Op\.ne\]:\s*'完成'\s*\}/.test(fb), '本周进展兜底须排除已完成');
});

// ---------- 机会引擎 ----------
const oppSrc = read('ai/services/aiOpportunityService.js');

test('机会引擎的提示词禁止编造，且要求每条带依据', () => {
  assert.ok(/不许编造|不许引入我没提供/.test(oppSrc), '须明确禁止编造外部事实');
  assert.ok(/依据/.test(oppSrc), '须要求给出依据');
  assert.ok(/insufficient/.test(oppSrc), '须支持"信息不足"的诚实返回');
});

test('无依据的机会条目会被过滤掉', () => {
  assert.ok(/rationale.*trim\(\)\.length\s*>=\s*8/s.test(oppSrc), '须过滤掉没有实质依据的条目');
});

test('机会引擎沿用部门数据范围，不跨部门泄漏', () => {
  assert.ok(/projectWhere\(scope\)/.test(oppSrc), '须复用统一权限范围');
  assert.ok(/无权分析/.test(oppSrc));
  assert.ok(/\[Op\.and\]: \[authorized,/.test(oppSrc), '同伴项目同样必须与权限范围取交集');
});

test('机会引擎结果有缓存，控制 LLM 用量', () => {
  assert.ok(/getCached|setCached/.test(oppSrc));
  assert.ok(/CACHE_TTL\s*=\s*24\s*\*\s*3600/.test(oppSrc), '按天缓存');
});

test('机会引擎是手动触发，不进周报也不主动推送', () => {
  const weekly = read('services/weeklyReportService.js');
  assert.ok(!/aiOpportunityService/.test(weekly), '周报不得引用机会引擎');
  const reminder = read('services/workReminderService.js');
  assert.ok(!/aiOpportunityService/.test(reminder), '日报不得引用机会引擎');
});
