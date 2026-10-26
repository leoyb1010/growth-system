/**
 * 周报模板数据适配层测试
 * ------------------------------------------------------------------
 * 适配层是纯映射，出错时不会抛异常、只会在图上显示错值，因此锁死关键不变量：
 *  1. 语义色/差值文案统一按「完成率 − 时间进度」判定。
 *  2. 缺失口径一律降级为「—」，绝不拿别的数顶替（曾经的口径事故都源于此）。
 *  3. 部门 GMV 总计口径与 gmvComposition 现行口径一致：只取 total_gmv，不叠加独立指标。
 */

const test = require('node:test');
const assert = require('node:assert');

const { buildReportData, _internal } = require('../src/services/reportDataAdapter');
const { toneOf, gapText, channelAbbr, weekIndexInQuarter } = _internal;

// 贴近真实 content_json 的最小样本（取自 2026-08-03 那周的真实形状）
function sampleContent() {
  return {
    week_start: '2026-08-03',
    week_end: '2026-08-09',
    generated_at: '2026-08-14 18:00:03',
    week_conclusion: '本周部门GMV合计1357万元，完成率61%。\n\n第二段不应进入摘要。',
    key_changes: [{ type: 'deviation', text: '拓展组 GMV 完成率 41%，低于时间进度' }],
    kpi_summary: [
      { dept_id: 3, dept_name: '袁博', indicator: '净利润', target: 369, actual: 264, completion_rate: 72, unit: '万元' },
      { dept_id: 2, dept_name: '运营组', indicator: 'CPS GMV', target: 1666, actual: 787, completion_rate: 47, unit: '万元' },
      { dept_id: 2, dept_name: '运营组', indicator: '新订单量', target: 16, actual: 6.94, completion_rate: 43, unit: '万单' },
    ],
    kpi_summary_grouped: {
      time_progress: 49,
      row1: [{ label: '部门 GMV', rate: 61, target: 2216, actual: 1357, unit: '万元', indicator: 'GMV' }],
      row2: [
        { label: '拓展组 GMV', dept_id: 1, dept_name: '拓展组', indicator: 'GMV', target: 1976, actual: 817, completion_rate: 41, unit: '万元' },
        { label: '运营组 GMV', dept_id: 2, dept_name: '运营组', indicator: 'GMV', target: 240, actual: 540, completion_rate: 225, unit: '万元' },
      ],
      row3: [
        { label: '运营组 · 学习会员GMV', dept_id: 2, dept_name: '运营组', indicator: '学习会员GMV', target: 800, actual: 535, completion_rate: 67, unit: '万元' },
      ],
    },
    kpi_dept_summary: {
      time_progress: 49,
      total_gmv: { actual: 1357, target: 2216, rate: 61, wow_actual_delta: 164 },
      departments: [
        { dept_id: 1, dept_name: '拓展组', gmv: { actual: 817, target: 1976, rate: 41, wow_actual_delta: 105 }, others: [] },
        {
          dept_id: 2, dept_name: '运营组', gmv: { actual: 540, target: 240, rate: 225, wow_actual_delta: 59 },
          others: [{ indicator: '学习会员GMV', actual: 535, target: 800, rate: 67, unit: '万元', wow_actual_delta: 54 }],
        },
      ],
    },
    project_progress: [
      { id: 1, name: '无下周安排项目', owner_name: '甲', status: '进行中', progress_pct: 30, weekly_progress: '等待反馈' },
      { id: 2, name: '学习会员平台化', owner_name: '袁博', status: '进行中', progress_pct: 60, weekly_progress: '1、尚未上线' },
    ],
    next_week_key_work: [{ id: 2, name: '学习会员平台化', next_week_focus: '确认支付方式' }],
    cps_summary: {
      has_data: true,
      period: { start: '2026-08-03', end: '2026-08-09' },
      current: { actual_amount: 1825053, actual_count: 43956, complaints: 0, refund_rate: 0.0301, effective_amount: 2315000 },
      compare: { actual_amount: 1883426.47 },
      delta: { actual_amount: -58373.47 },
      trend_7d: [{ amount: 281000 }, { amount: 198000 }],
      top_channels: [
        { channel_name: '山东谷本', amount: 986679.46 },
        { channel_name: '深圳指尖', amount: 773061.84 },
      ],
    },
  };
}

test('语义色按「完成率 − 时间进度」判定，边界稳定', () => {
  assert.strictEqual(toneOf(61, 49), 'ahead');
  assert.strictEqual(toneOf(49, 49), 'ahead', '恰好等于时间进度算达标');
  assert.strictEqual(toneOf(43, 49), 'near', '落后 6 个点属接近');
  assert.strictEqual(toneOf(41, 49), 'behind', '落后 8 个点属落后');
  assert.strictEqual(toneOf(null, 49), 'muted');
});

test('差值文案：主要指标用完整表述，次要指标用短表述', () => {
  assert.strictEqual(gapText(61, 49, { full: true }), '领先时间进度 12%');
  assert.strictEqual(gapText(41, 49), '落后 8%');
  assert.strictEqual(gapText(null, 49), '独立口径');
});

test('渠道名转首字母简称', () => {
  assert.strictEqual(channelAbbr('山东谷本'), 'SDGB');
  assert.strictEqual(channelAbbr('深圳指尖'), 'SZZJ');
  assert.strictEqual(channelAbbr('杭州普推'), 'HZPT');
});

test('季度周序按周结束日归属', () => {
  assert.strictEqual(weekIndexInQuarter('2026-08-09'), 6);
  assert.strictEqual(weekIndexInQuarter('2026-07-01'), 1);
});

test('headline 直接取 total_gmv，不叠加任何独立指标（与现行 GMV 口径一致）', () => {
  const d = buildReportData(sampleContent(), { reportId: 124 });
  assert.strictEqual(d.headline.quarterValue, '1,357');
  assert.strictEqual(d.headline.quarterGoal, '/ 目标 2,216万');
  assert.strictEqual(d.headline.completion, '61%');
  assert.strictEqual(d.headline.gapTone, 'ahead');
  // 学习会员 535 万绝不能被加进季度累计
  assert.ok(!d.headline.quarterValue.includes('1,892'), '独立指标不得并入部门 GMV 总计');
});

test('缺失口径降级为「—」，不编造数值', () => {
  const d = buildReportData(sampleContent(), { reportId: 124 });
  const gmv = d.primary.find(p => p.name === '部门 GMV');
  assert.strictEqual(gmv.last, '—', 'content_json 无上周增量，必须留空');
  assert.strictEqual(gmv.month, '—', 'content_json 无本月累计，必须留空');
  assert.strictEqual(gmv.wk, '+164万');
  assert.strictEqual(gmv.quarter, '1,357万');
});

test('次要指标的环比取自 departments 的 gmv / others，不应留空', () => {
  const d = buildReportData(sampleContent(), { reportId: 124 });
  const byName = Object.fromEntries(d.secondary.map(s => [s.name, s]));
  assert.strictEqual(byName['拓展组 GMV'].wk, '+105万');
  assert.strictEqual(byName['运营组 GMV'].wk, '+59万');
  assert.strictEqual(byName['运营组 · 学习会员GMV'].wk, '+54万', '独立指标环比来自 others[]');
});

test('CPS 投流实收单列且不参与完成率', () => {
  const d = buildReportData(sampleContent(), { reportId: 124 });
  const row = d.secondary.find(s => s.name === 'CPS 投流实收');
  assert.ok(row, 'CPS 投流实收应单独成行');
  assert.strictEqual(row.pct, '—');
  assert.strictEqual(row.gap, '独立口径');
  assert.strictEqual(row.tone, 'muted');
  assert.strictEqual(row.wk, '182.5万');
});

test('项目不超过 4 个时全部展示，保持原始顺序', () => {
  const d = buildReportData(sampleContent(), { reportId: 124 });
  assert.deepStrictEqual(d.works.map(w => w.name), ['无下周安排项目', '学习会员平台化']);
  const item = d.works.find(w => w.name === '学习会员平台化');
  assert.strictEqual(item.next, '确认支付方式');
  assert.strictEqual(item.now, '1、尚未上线', '正文全文输出，保留原编号');
  assert.strictEqual(d.works.find(w => w.name === '无下周安排项目').next, '—');
});

test('项目全量展示，不得截断（曾固定只出 4 条，把真实项目挡在报告外）', () => {
  const c = sampleContent();
  c.project_progress = Array.from({ length: 9 }, (_, i) => ({
    id: 100 + i, name: `项目${i + 1}`, owner_name: '甲', progress_pct: 10, weekly_progress: `进展${i + 1}`,
  }));
  const d = buildReportData(c, { reportId: 124 });
  assert.strictEqual(d.works.length, 9, '有几项就出几项');
  assert.deepStrictEqual(d.works.map(w => w.name), c.project_progress.map(p => p.name), '顺序与来源一致');
});

test('周报承载全部内容区块，不得整块丢失', () => {
  const c = sampleContent();
  c.next_week_key_work = Array.from({ length: 19 }, (_, i) => ({ id: i, name: `下周${i}`, next_week_focus: `安排${i}` }));
  c.week_attention = [{ id: 1, name: '关注项', owner_name: '甲', status: '风险', risk_desc: '说明' }];
  c.new_achievements = [{ id: 1, project_name: '成果项', owner_name: '甲', quantified_result: '结果' }];
  c.key_changes = [{ type: 'achieved', text: '变化一' }, { type: 'deviation', text: '变化二' }];
  const d = buildReportData(c, { reportId: 124 });
  assert.strictEqual(d.nextWeekItems.length, 19, '下周重点工作应全量承载');
  assert.strictEqual(d.attentionItems.length, 1, '本周关注不得丢失');
  assert.strictEqual(d.achievementItems.length, 1, '新增成果不得丢失');
  assert.strictEqual(d.keyChanges.length, 2, '关键变化不得丢失');
});

test('三个增量列(本周/上周/本月累计)全部来自 KPI 历史，不再固定留空', () => {
  const c = sampleContent();
  c.kpi_dept_summary.total_gmv.last_week_delta = 41.32;
  c.kpi_dept_summary.total_gmv.month_to_date_delta = 54.37;
  const d = buildReportData(c, { reportId: 124 });
  const gmv = d.primary.find(p => p.name === '部门 GMV');
  assert.strictEqual(gmv.wk, '+164万');
  assert.strictEqual(gmv.last, '+41万', '上周增量必须显示');
  assert.strictEqual(gmv.month, '+54万', '本月累计必须显示');
});

test('页脚口径说明不得声称学习会员计入部门 GMV 目标', () => {
  const d = buildReportData(sampleContent(), { reportId: 124 });
  assert.ok(!/目标含学习会员/.test(d.meta.footnoteRight), '与现行口径矛盾的旧文案不得复现');
  assert.ok(/不计入/.test(d.meta.footnoteRight));
  assert.strictEqual(d.meta.issue, '第 124 期');
});

test('空 content 不抛异常（导出链路不能因缺数据整体失败）', () => {
  const d = buildReportData({}, {});
  assert.ok(d.meta && d.headline && Array.isArray(d.secondary));
  assert.strictEqual(d.headline.quarterValue, '—');
});

// ==================== 区块显隐 & CPS 简化 ====================

test('默认全部区块都出，未配置时不受影响', () => {
  const d = buildReportData(sampleContent(), { reportId: 124 });
  assert.ok(d.secondary.length > 0);
  assert.ok(d.cps.stats1.length > 0);
  assert.ok(d.works.length > 0);
  assert.ok(d.nextFocus);
});

test('png_sections 关掉的区块不给数据（模板据此整块跳过）', () => {
  const c = sampleContent();
  c.png_sections = { secondary: false, cps: false, highlights: false };
  const d = buildReportData(c, { reportId: 124 });
  assert.deepStrictEqual(d.secondary, [], '其他业务指标应为空');
  assert.deepStrictEqual(d.cps.stats1, [], 'CPS 速览应为空');
  assert.deepStrictEqual(d.highlights, [], '本周业务表现应为空');
  // 未关的区块不受影响
  assert.ok(d.primary.length > 0, '主要指标应保留');
  assert.ok(d.works.length > 0, '重点工作应保留');
});

test('脏配置不会误关区块：未知 key 忽略，非 false 值视为开启', () => {
  const c = sampleContent();
  c.png_sections = { 不存在的区块: false, secondary: 'yes', works: 0 };
  const d = buildReportData(c, { reportId: 124 });
  assert.ok(d.secondary.length > 0, "非 false 值不应关闭区块");
  assert.ok(d.works.length > 0);
});

test('CPS 速览不再出现客诉与退款率（口径不可靠，已下线）', () => {
  const d = buildReportData(sampleContent(), { reportId: 124 });
  const labels = d.cps.stats2.map(s => s.label);
  assert.ok(!labels.includes('客诉'), '客诉字段全库未录入，不得展示');
  assert.ok(!labels.includes('退款率'), '退款率漏算售后退款，不得展示');
  assert.deepStrictEqual(labels, ['签约单数', '客单价', '日均实收', '首日 / 末日实收']);
  // 业务表现文案里同样不能出现
  const cpsHl = d.highlights.find(h => h.kind === '业务表现');
  assert.ok(!/客诉|退款率/.test(cpsHl.desc), '业务表现文案不得提及客诉/退款率');
});

test('客单价与日均实收按可用天数计算', () => {
  const d = buildReportData(sampleContent(), { reportId: 124 });
  const byLabel = Object.fromEntries(d.cps.stats2.map(s => [s.label, s.value]));
  // 1825053 / 43956 ≈ 41.5 元
  assert.strictEqual(byLabel['客单价'], '41.5元');
  // trend_7d 只有 2 天有效 → 按 2 天摊：1825053/2 = 91.25 万
  assert.strictEqual(byLabel['日均实收'], '91.3万');
  assert.strictEqual(byLabel['首日 / 末日实收'], '28.1万 / 19.8万');
});

test('周报页隐藏的条目(_hidden)不进导出图', () => {
  const c = sampleContent();
  c.project_progress = c.project_progress.map(p =>
    p.name === '学习会员平台化' ? { ...p, _hidden: true } : p);
  const d = buildReportData(c, { reportId: 124 });
  assert.ok(!d.works.some(w => w.name === '学习会员平台化'), '被隐藏的项目不得出现');
  assert.strictEqual(d.works.length, 1);
});

// ==================== 内容自定义（png_overrides）====================

test('自定义只覆盖显式指定的字段，其余保持派生值', () => {
  const c = sampleContent();
  c.png_overrides = {
    meta: { title: '自定义标题' },
    summary: { text: '自定义摘要' },
  };
  const d = buildReportData(c, { reportId: 124 });
  assert.strictEqual(d.meta.title, '自定义标题');
  assert.strictEqual(d.summary.text, '自定义摘要');
  // 同对象内未改写的字段必须保留
  assert.strictEqual(d.meta.issue, '第 124 期');
  assert.ok(d.summary.stats.length > 0, '摘要小指标不应被改写清空');
});

test('数组自定义按下标合并，不影响其它条目，也不截断列表', () => {
  const c = sampleContent();
  const before = buildReportData(c, { reportId: 124 });
  c.png_overrides = { works: [{ now: '改写第一条' }] };
  const d = buildReportData(c, { reportId: 124 });
  assert.strictEqual(d.works.length, before.works.length, '不得因只写一条就截断列表');
  assert.strictEqual(d.works[0].now, '改写第一条');
  assert.strictEqual(d.works[0].next, before.works[0].next, '同条目其它字段保持派生');
  assert.strictEqual(d.works[1].now, before.works[1].now, '其它条目不受影响');
});

test('自定义不得改动指标数值（数值只能改源数据）', () => {
  const c = sampleContent();
  const before = buildReportData(c, { reportId: 124 });
  c.png_overrides = { summary: { text: 'x' }, works: [{ now: 'y' }] };
  const d = buildReportData(c, { reportId: 124 });
  assert.strictEqual(d.headline.quarterValue, before.headline.quarterValue);
  assert.deepStrictEqual(d.secondary, before.secondary);
  assert.deepStrictEqual(d.primary, before.primary);
});

test('空或脏的 png_overrides 不影响派生结果', () => {
  const base = buildReportData(sampleContent(), { reportId: 124 });
  for (const ov of [null, undefined, {}, 'not-an-object', 123]) {
    const c = { ...sampleContent(), png_overrides: ov };
    assert.deepStrictEqual(buildReportData(c, { reportId: 124 }), base, `png_overrides=${JSON.stringify(ov)} 不应改变结果`);
  }
});

test('自定义与区块开关可叠加：关掉的区块即便有改写也不出现', () => {
  const c = sampleContent();
  c.png_sections = { works: false };
  c.png_overrides = { works: [{ now: '改写但该区块已关闭' }] };
  const d = buildReportData(c, { reportId: 124 });
  assert.deepStrictEqual(d.works, [], '区块关闭优先于内容改写');
});

test('本周进展 / 下周安排全文输出：不截断、保留换行编号', () => {
  const c = sampleContent();
  const long = ['1. ' + '甲'.repeat(80), '2. 第二条进展', '3. 第三条进展'].join('\n');
  c.project_progress[1].weekly_progress = long;
  c.next_week_key_work[0].next_week_focus = '1. ' + '乙'.repeat(120);
  const d = buildReportData(c, { reportId: 1 });
  const w = d.works.find(x => x.name === '学习会员平台化');
  assert.strictEqual(w.now, long);
  assert.ok(!w.now.includes('…'));
  assert.strictEqual(w.next, '1. ' + '乙'.repeat(120));
  assert.strictEqual(d.nextWeekItems[0].focus, '1. ' + '乙'.repeat(120));
});
