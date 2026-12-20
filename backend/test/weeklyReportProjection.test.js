const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReportData, keyListOverrides, SECTION_KEYS } = require('../src/services/reportDataAdapter');
const { renderTemplateStatic } = require('../src/services/reportScreenshotService');

function sample() {
  const project = { id: 17, name: '渠道接入', progress_pct: 0, weekly_progress: '1. 首次验收\n2. 复测' };
  return {
    week_start: '2026-11-16', week_end: '2026-11-22', generated_at: '2026-11-23 09:00',
    week_conclusion: '本周新增 213 万元。',
    kpi_summary_grouped: { time_progress: 58, row2: [{ dept_id: 2, dept_name: '私域组', indicator: 'GMV', target: 100, actual: 83, completion_rate: 83 }] },
    kpi_dept_summary: { total_gmv: { target: 3200, actual: 2184, rate: 68, wow_actual_delta: 213 } },
    project_progress: [project], next_week_key_work: [{ ...project, next_week_focus: '全量开通' }],
    key_changes: [{ type: 'progress', text: '首次验收' }],
    new_achievements: [{ project_name: '接入', quantified_result: '完成联调' }],
    week_attention: [{ id: 21, name: '预算', decision_needed: true, next_action: '确认额度' }],
    cps_summary: { has_data: true, current: { actual_amount: 100000 }, compare: { actual_amount: 90000 } },
  };
}

test('周报投屏保留全部栏目与成对编辑锚点，禁止导出脚本和编辑控件', () => {
  const input = sample(), html = renderTemplateStatic(input), data = buildReportData(input);
  assert.deepEqual([...html.matchAll(/data-section="([^"]+)"/g)].map(m => m[1]).sort(), [...SECTION_KEYS].sort());
  const edits = [...html.matchAll(/data-edit="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(edits, [...html.matchAll(/data-editable="([^"]+)"/g)].map(m => m[1]));
  for (const path of edits) {
    assert.notEqual(path.split('.').reduce((v, k) => v?.[k], data), undefined);
    assert.doesNotMatch(path, /^(primary|secondary|headline|cps)\./);
  }
  assert.match(html, /数据截至 2026-11-22/);
  assert.match(html, /生成时间 2026-11-23/);
  assert.doesNotMatch(html, /<script|__hidebtn|__secbtn|contenteditable|gradient\(/i);
  assert.match(html, /\.rail \.mark\{width:2px;box-shadow:0 0 0 2px var\(--cut,var\(--paper\)\)/);
  assert.equal((html.match(/box-shadow/g) || []).length, 1, '只允许时间锚针切口');
});

test('季度标尺采用周末归属和自然季度天数，真实零值与季度末端均保留锚点', () => {
  for (const [date, days, time] of [['2026-01-01', 90, 0], ['2024-03-31', 91, 100], ['2026-12-31', 92, 100]]) {
    const c = sample();
    c.week_end = date;
    c.kpi_summary_grouped.time_progress = time;
    Object.assign(c.kpi_dept_summary.total_gmv, { actual: time, target: 100, rate: time });
    assert.equal(buildReportData(c).meta.quarterDays, days);
    const html = renderTemplateStatic(c);
    assert.ok(html.includes('data-time-reference style="left:' + time + '%"'));
    assert.match(html, /W01.*W13/);
    assert.match(html, /持平/);
    assert.doesNotMatch(html, /领先 0 个百分点/);
  }
});

test('中英文重名仍有可区分的脱敏简称，排名调换不改变标识，条长使用所列渠道合计', () => {
  const c = sample();
  const names = ['Channel Alpha', 'Channel Apple', 'Channel North', '山东谷本', '山東新谷本', '未登记甲', '未登记乙'];
  c.cps_summary.top_channels = names.map((channel_name, i) => ({ channel_name, channel_id: i + 10, amount: (i + 1) * 10000 }));
  const before = JSON.stringify(c);
  const rows = buildReportData(c).cps.channels;
  assert.equal(JSON.stringify(c), before);
  assert.equal(new Set(rows.map(r => r.name)).size, names.length);
  assert.ok(rows.every(r => /^[A-Z0-9-]{1,8}$/.test(r.name) && r.name !== 'CHANNE'));
  assert.equal(rows[0].w, 25);
  assert.equal(rows[0].share, '25%');
  assert.ok(Math.abs(rows.reduce((sum, r) => sum + r.w, 0) - 100) < 1e-8);
  c.cps_summary.top_channels[0].amount = 90000;
  assert.equal(buildReportData(c).cps.channels[0].name, rows.at(-1).name);
});

test('缺失环比、渠道分母和时间进度都不绘制虚假涨跌', () => {
  const c = sample();
  c.kpi_summary_grouped.time_progress = null;
  c.cps_summary.top_channels = [{ channel_name: '渠道', amount: 0 }];
  const d = buildReportData(c);
  assert.equal(d.cps.stats1[2].value, '—');
  assert.equal(d.cps.channels[0].share, '—');
  assert.equal(d.summary.stats[0].note, '时间进度未知');
  assert.doesNotMatch(renderTemplateStatic(c), /data-time-reference|环比回升|环比持平/);
});

test('隐藏后无 id 列表仍按原始下标保存，栏目改写无法重新打开隐藏栏', () => {
  const c = sample();
  for (const list of ['project_progress', 'week_attention', 'new_achievements', 'next_week_key_work', 'key_changes']) {
    c[list] = [{ _hidden: true }, { ...c[list][0], id: undefined }];
  }
  c.risk_and_warnings = { severe_warnings: [{ _hidden: true }, { indicator: '订单量', completion_rate: 20 }] };
  const data = buildReportData(c);
  for (const list of ['works', 'attentionItems', 'achievementItems', 'nextWeekItems', 'keyChanges']) {
    assert.ok(data[list].every(r => r._key.endsWith('@1')), list);
  }
  c.png_overrides = keyListOverrides({ works: [{ now: '改写已定位' }], summary: { text: '不应复现' }, nextFocus: '不应复现' }, data);
  c.png_sections = { summary: false, nextFocus: false, cps: false };
  const html = renderTemplateStatic(c);
  assert.match(html, /改写已定位/);
  assert.doesNotMatch(html, /不应复现|data-section="(?:summary|nextFocus|cps)"/);
  assert.match(html, /data-section="highlights"/);
});

test('无持续运营项目就不显示检查点，旧实绩缺失、未填交付进度和真实零值有区别', () => {
  const c = sample();
  assert.doesNotMatch(renderTemplateStatic(c), /检查点/);
  assert.equal(buildReportData(c).works[0].progressValue, 0);
  delete c.project_progress[0].progress_pct;
  assert.match(renderTemplateStatic(c), /交付进度　—/);
  const goal = { target_value: 12, actual_value: null, checkpoint_value: 6, checkpoint_date: '2026-11-20', unit: '家' };
  Object.assign(c.project_progress[0], { management_mode: 'continuous', cycle_goal: goal });
  assert.match(renderTemplateStatic(c), /暂无实绩/);
  goal.actual_value = 4;
  const html = renderTemplateStatic(c);
  assert.match(html, /运营项目按目标检查点评估/);
  assert.match(html, /落后检查点/);
  assert.match(html, /data-checkpoint style="left:50%"/);
});

test('风险、阻塞及预警使用深松绿，待决策用墨色，严重预警无描述时展示真实完成率', () => {
  const c = sample();
  c.week_attention.push({ status: '阻塞中', block_reason: '等待对账' }, { status: '风险' });
  c.risk_and_warnings = { severe_warnings: [{ indicator: '签约', completion_rate: 25 }] };
  const html = renderTemplateStatic(c);
  assert.equal((html.match(/--signal:var\(--behind\)/g) || []).length, 3);
  assert.match(html, /--signal:var\(--ink\)" data-item="week_attention#21"/);
  assert.match(html, /阻塞<\/div>.*等待对账/);
  assert.match(html, /严重预警<\/div>.*完成率 .*25%/);
});

test('超长项目、预警及成果保留原文，超大数字启用宽账本并保留所有位', () => {
  const c = sample(), long = '跨部门专项复盘'.repeat(30) + '全文结尾';
  c.project_progress[0].name = c.week_attention[0].risk_desc = c.new_achievements[0].quantified_result = long;
  c.kpi_dept_summary.total_gmv.actual = c.kpi_summary_grouped.row2[0].actual = 98765432101234;
  const html = renderTemplateStatic(c);
  assert.equal(html.split(long).length - 1, 3);
  assert.match(html, /class="prim wide"/);
  assert.match(html, /class="tbl wide"/);
  assert.match(html, /98,765,432,101,234/);
});

test('编辑中的美元替换符和双引号保持原意，静态模板仅回填一次', () => {
  const c = sample();
  c.project_progress[0].id = 'a"b';
  c.png_overrides = { meta: { title: "$& $' $$ <标题>" } };
  const html = renderTemplateStatic(c);
  assert.ok(html.includes("$&amp; $' $$ &lt;标题&gt;"));
  assert.equal(html.split('id="report"').length, 2);
  assert.match(html, /data-item="project_progress#a&quot;b"/);
});

test('反向业务指标省略完成率，显示实绩、达标状态与相对上限差值，不画有效率满条', () => {
  const c = sample();
  c.kpi_summary_grouped.row3 = [{ indicator: '客诉率', target: 5, actual: 2, completion_rate: 40, unit: '%' }];
  const row = buildReportData(c).secondary[1];
  assert.equal(row.pct, '—');
  assert.deepEqual([row.quarter, row.goal], ['2%', '5%']);
  assert.equal(row.value, 200);
  assert.equal(row.tone, 'ahead');
  assert.equal(row.status, '达标');
  assert.equal(row.gap, '−3pt');
  const html = renderTemplateStatic(c);
  assert.match(html, /反向指标不计完成率/);
  const inverseRow = html.split('客诉率</div>')[1].split('class="tr td"')[0];
  assert.match(inverseRow, /data-label="完成率"><span[^>]*>—<\/span>/);
  assert.match(inverseRow, /data-label="目标上限"/);
  assert.doesNotMatch(inverseRow, /原始比率|>40</);
  const cell = html.split('客诉率</div>')[1].split('class="c-pct')[0];
  assert.match(cell, /达标/);
  assert.doesNotMatch(cell, /rail|fill/);
});
