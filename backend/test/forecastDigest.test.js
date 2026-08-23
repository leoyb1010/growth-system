/**
 * 经营预测周报测试
 * ------------------------------------------------------------------
 * 业务方反馈周报「太乱」：11 个指标平铺、同一问题的告警重复四遍、POPO 收到无格式纯文本。
 * 锁死收敛后的规则：
 *  1. 主版面只有指定的三个核心指标，其余压成一行小字；
 *  2. 告警按指标去重（同一问题不得重复出现）；
 *  3. 比率型指标不做万元换算、不说富余/缺口；
 *  4. POPO 文案是分段结构，不是把邮件行原样拼接。
 */
const test = require('node:test');
const assert = require('node:assert');
const { _internal } = require('../src/services/forecastDigestService');
const { digestLines, renderImText, splitIndicators, splitAlerts, restSummary, CORE_INDICATORS } = _internal;

function digest() {
  return {
    date: '2026-08-17',
    indicators: [
      { indicator: 'CPS GMV', unit: '元', p50_year: 93240000, prob_year: 100, gap_year: -76580000, wow_pct: -0.53 },
      { indicator: 'GMV', unit: '元', p50_year: 85100000, prob_year: 78, gap_year: -16850000, wow_pct: -19.82 },
      { indicator: '净利润', unit: '元', p50_year: 16410000, prob_year: 86, gap_year: -4470000, wow_pct: 0.56 },
      { indicator: '学习会员GMV', unit: '元', p50_year: 36130000, prob_year: 100, gap_year: -25470000, wow_pct: -0.56 },
      { indicator: '其他新形态GMV', unit: '元', p50_year: 3070000, prob_year: 74, gap_year: -500000, wow_pct: -40.21 },
      { indicator: '私域（语培）GMV', unit: '元', p50_year: 220000, prob_year: 0, gap_year: 2390000, wow_pct: 0 },
      { indicator: '客诉率', unit: '百分比', p50_year: 5, prob_year: 50, gap_year: 0, wow_pct: 0 },
    ],
    cps: { as_of: '2026-08-16', renewal_daily: 222000, newsign_daily: 2421 },
    open_alerts: [
      { indicator: '私域（语培）GMV', level: 'critical', title: '[全年达成概率告急] 公司 · 私域（语培）GMV', snapshot_date: '2026-08-15' },
      { indicator: '高意向客户', level: 'critical', title: '[全年达成概率告急] 公司 · 高意向客户', snapshot_date: '2026-08-15' },
      { indicator: '客诉率', level: 'warning', title: '[全年达成概率偏低] 公司 · 客诉率', snapshot_date: '2026-08-16' },
    ],
  };
}

test('主版面只出三个核心指标：部门 GMV / 部门利润 / CPS GMV', () => {
  assert.deepStrictEqual(CORE_INDICATORS, ['GMV', '净利润', 'CPS GMV']);
  const { core, rest } = splitIndicators(digest());
  assert.deepStrictEqual(core.map(i => i.indicator), ['GMV', '净利润', 'CPS GMV'], '顺序固定，不按数值大小排');
  assert.ok(rest.length > 0, '其余指标应进小字');
  assert.ok(!rest.some(i => CORE_INDICATORS.includes(i.indicator)));
});

test('主版面正文行数受控：三条核心 + CPS 流速，不再平铺 11 条', () => {
  const lines = digestLines(digest());
  assert.strictEqual(lines.length, 4, `应为 3 核心 + 1 CPS，实际 ${lines.length}`);
  assert.ok(lines[0].startsWith('部门 GMV：'), '核心指标应用业务称呼');
  assert.ok(lines[1].startsWith('部门利润：'));
  assert.ok(!lines.join('').includes('客诉率'), '非核心指标不得进主版面');
});

test('其余指标压成一行，只点名有风险的，其余仅给数量', () => {
  const { rest } = splitIndicators(digest());
  const s = restSummary(rest);
  assert.ok(/其余 \d+ 项/.test(s));
  assert.ok(s.includes('其他新形态GMV'), '大幅下修应被点名');
  assert.ok(s.includes('私域（语培）GMV'), '达成概率过低应被点名');
  assert.ok(!s.includes('学习会员GMV'), '无异常的不点名');
});

test('比率型指标不做万元换算、不说富余/缺口', () => {
  const d = digest();
  const ratio = d.indicators.find(i => i.indicator === '客诉率');
  const line = _internal.coreLine(ratio);
  assert.ok(line.includes('5%'), `应输出百分比，实际：${line}`);
  assert.ok(!line.includes('百分比'), '不得出现「5百分比」这种拼接');
  assert.ok(!/富余|缺口/.test(line), '比率型不适用富余/缺口');
});

test('告警按核心/非核心分流：非核心不占主版面', () => {
  const { primary, secondary } = splitAlerts(digest());
  assert.strictEqual(primary.length, 0, '样例里三条告警都不是核心指标');
  assert.strictEqual(secondary.length, 3);
});

test('POPO 文案是分段结构，不是邮件行的原样拼接', () => {
  const t = renderImText(digest());
  assert.ok(t.includes('▍核心指标'), '应有分段标题');
  assert.ok(t.includes('▍CPS 流速'));
  assert.ok(t.includes('· 部门 GMV'), '核心指标应逐条列出');
  assert.ok(t.includes('    全年 P50 推算'), '应有缩进层次与明确分位');
  assert.ok(t.includes('推算、非对账数字'), '主动推送必须带口径声明');
  assert.ok(!t.includes('学习会员GMV：全年 P50 推算'), '非核心指标不得平铺进正文');
  assert.ok(t.includes('由各指标负责人跟进'), '其余指标应收进尾注');
});

test('环比小于 1% 不提示（避免 +0% 这类噪音）', () => {
  const line = _internal.coreLine({ indicator: 'GMV', unit: '元', p50_year: 100, prob_year: 90, gap_year: -1, wow_pct: 0 });
  assert.ok(!line.includes('较上周'), '0% 环比不应展示');
});
