const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReportData, channelLabel, keyListOverrides, SECTION_KEYS, SECTION_LABELS, _internal } = require('../src/services/reportDataAdapter');
const { renderTemplateStatic, buildReportHtml } = require('../src/services/reportScreenshotService');

const body = content => renderTemplateStatic(content).split('<div id="report">')[1];
const withRate = (rate, time = 60) => ({
  week_end: '2026-11-22', kpi_summary_grouped: { time_progress: time },
  kpi_dept_summary: { total_gmv: { actual: rate, target: 100, rate } },
});

test('MF-01 七个百分点以内为石墨灰，持平为墨色，数值、轨道与标签一致', () => {
  for (const [rate, tone] of [[61, 'ahead'], [60, 'ink'], [59, 'near'], [53, 'near'], [52, 'behind']]) {
    const c = withRate(rate);
    const html = body(c);
    assert.equal(buildReportData(c).headline.gapTone, tone);
    assert.ok(html.includes(`class="rate" style="color:var(--${tone})"`));
    assert.ok(html.includes(`width:${rate}%;color:var(--${tone})`));
  }
  const html = renderTemplateStatic(withRate(61));
  for (const token of ['--ahead:#B32619', '--near:#505863', '--behind:#196945', '--ink:#121417',
    '--track:#C8CFD8', '--fine:#D4D9E0', '#DDEEE5', '#0F4A30', '#EAECEF', '#FBF1F0']) assert.ok(html.includes(token), token);
  assert.doesNotMatch(html, /font-weight:(?:650|750)|--risk:/);
  assert.match(html, /class="badge ahead"/);
});

test('MF-01 运营目标与定性目标使用周末截止日，检查点当日纳入判断', () => {
  const c = withRate(50);
  for (const [target, actual, checkpoint, day, tone, text] of [
    [10, 10, 6, 21, 'ahead', '已达成本期目标'], [10, 6, 6, 21, 'ahead', '已过检查点'],
    [10, 4, 6, 22, 'behind', '落后检查点'], [10, 4, 6, 23, 'ink', '距检查点差 2'],
    [10, 4, null, 23, 'ink', '进行中'], [.01, 0, .01, 21, 'behind', '落后检查点'],
    [.01, 0, null, 23, 'ink', '推进中'], [.01, .01, .01, 21, 'ahead', '已达成本期目标'],
  ]) {
    c.project_progress = [{ management_mode: 'continuous', cycle_goal: { target_value: target, actual_value: actual,
      checkpoint_value: checkpoint, checkpoint_date: '2026-11-' + day } }];
    const html = body(c);
    assert.ok(html.includes(`color:var(--${tone})">${text}`), text);
    if (target === .01) assert.match(html, /class="qualitative"/);
  }
});

test('MF-01 关键变化点、风险状态条及标签按当前文案着色', () => {
  const c = {
    key_changes: ['achieved', 'progress', 'deviation'].map(type => ({ type, text: type })),
    week_attention: [{ id: 1, status: '风险' }, { id: 2, status: '阻塞中' }, { id: 3, decision_needed: true }],
    risk_and_warnings: { severe_warnings: [{ id: 1, indicator: '指标' }] },
  };
  const html = body(c);
  assert.deepEqual([...html.matchAll(/class="dot" style="background:var\(--(\w+)\)/g)].map(m => m[1]), ['ahead', 'ink', 'behind']);
  assert.equal((html.match(/attn warning" style="--signal:var\(--behind\)/g) || []).length, 2);
  assert.match(html, /attn neutral" style="--signal:var\(--ink\)/);
  assert.match(html, /attn severe" style="--signal:var\(--behind\)/);
  c.png_overrides = { attentionItems: { 'week_attention#1': { tag: '已复核' } } };
  assert.equal(buildReportData(c).attentionItems[0].tone, 'ink');
  assert.match(body(c), /attn neutral" style="--signal:var\(--ink\)" data-item="week_attention#1"/);
});

test('MF-02 拼音、多音字及单词缩写，主模板与旧版插图路径均不泄露全名', () => {
  for (const [name, abbr] of Object.entries({ 重庆银行: 'CQYH', 长沙银行: 'CSYH', 腾讯科技: 'TXKJ', 北京字节跳动: 'BJZJTD',
    阿里巴巴: 'ALBB', 小米集团: 'XMJT', 深圳指尖: 'SZZJ', Apple: 'AP', Baidu: 'BD', Xiaomi: 'XM', JD: 'JD', aia: 'AA' })) {
    assert.equal(_internal.channelAbbr(name), abbr);
  }
  const cps = { enabled: true, has_data: true, top_channels: ['Apple', 'Baidu', '重庆银行'].map(channel_name => ({ channel_name, amount: 123 })) };
  const c = { business_summary: { cps } };
  for (const html of [body(c), buildReportHtml(c)]) {
    assert.doesNotMatch(html, /Apple|Baidu|重庆银行/i);
    assert.match(html, /CQYH-/);
  }
});

test('MF-02 同简称渠道换位、替换、独自上榜及无 id 时均保持身份', () => {
  const a = { channel_name: 'Channel Apple', channel_id: '2', amount: 20 };
  const b = { channel_name: 'Channel Alpha', channel_id: '10', amount: 30 };
  const d = { channel_name: 'Channel Agent', channel_id: 9, amount: 40 };
  const rows = top_channels => buildReportData({ cps_summary: { has_data: true, top_channels } }).cps.channels.map(r => r.name);
  assert.deepEqual(rows([a,b]), ['CA-10','CA-2']);
  assert.deepEqual(rows([b,{ ...a, amount: b.amount }]), ['CA-2','CA-10']);
  assert.deepEqual(rows([d,b]), ['CA-9','CA-10']);
  assert.deepEqual(rows([b]), ['CA-10']);
  delete a.channel_id; delete b.channel_id;
  assert.notEqual(channelLabel(a), channelLabel(b));
  assert.equal(rows([a,b])[0], rows([b])[0]);
});

test('MF-03 双单位均缩小，序数、版本号和复合量词不能半截加粗', () => {
  const phrases = ['推进 1 个月', '第 1 次灰度', '第   23 次灰度', '对接 2 个人力', 'V2-3个版本', '延期 1 个季度', '3 个星期', '5 个礼拜'];
  const c = { week_conclusion: phrases.join('，') + '，新增 2 家，增长 3 个百分点。',
    cps_summary: { has_data: true, trend_7d: [{ amount: 281000 }, { amount: 198000 }] } };
  const html = body(c);
  for (const phrase of phrases) assert.ok(html.includes(phrase), phrase);
  assert.match(html, /class="emph short">2 家<\/strong>/);
  assert.match(html, /class="emph short">3 个百分点<\/strong>/);
  assert.match(html, /28\.1<span class="u">万<\/span><span class="sep">\/<\/span>19\.8<span class="u">万<\/span>/);
});

test('MF-03 先四舍五入再判环比，三处读数同步，不出现负零', () => {
  for (const [delta, value, tag, tone] of [[-4, '0.0%', '环比持平', 'ink'], [4, '0.0%', '环比持平', 'ink'],
    [-6, '−0.1%', '环比回落', 'behind'], [6, '+0.1%', '环比回升', 'ahead']]) {
    const c = { cps_summary: { has_data: true, compare: { actual_amount: 10000 }, delta: { actual_amount: delta } } };
    const d = buildReportData(c);
    assert.equal(d.headline.kpis[1].sub, '环比 ' + value);
    assert.equal(d.cps.stats1[2].value, value);
    assert.equal(d.cps.stats1[2].tone, tone);
    assert.equal(d.highlights.at(-1).tag, tag);
    assert.doesNotMatch(body(c), /[−-]0\.0%/);
  }
});

test('MF-04 90/91/92 天季度最后一格吸收余数，未知季度不构造周轴', () => {
  for (const [date, days] of [['2026-03-31',90], ['2024-03-31',91], ['2026-12-30',92], ['2026-12-31',92]]) {
    assert.equal(_internal.weekIndexInQuarter(date), 13);
    const html = body({ week_end: date });
    const cells = [...html.matchAll(/left:([\d.]+)%;width:([\d.]+)%">W(\d\d)<\/span>/g)];
    assert.equal(cells.length, 13);
    assert.equal(Number(cells[12][2]), (days - 84) / days * 100);
    assert.ok(Math.abs(cells.reduce((s, m) => s + Number(m[2]), 0) - 100) < 1e-8);
    assert.match(html, /class="current" [^>]+>W13/);
    assert.doesNotMatch(html, /W14|第 14 周/);
  }
  assert.equal(_internal.weekIndexInQuarter('2026-02-30'), null);
  assert.doesNotMatch(body({}), /class="weeks"|>W01/);
});

test('MF-04 时间未知保留墨色实绩，负号和进度条兼容', () => {
  for (const rate of [32,-12]) {
    const html = body(withRate(rate, null));
    assert.match(html, /class="rate" style="color:var\(--ink\)/);
    assert.ok(html.includes(`width:${Math.max(rate, 0)}%;color:var(--ink)`));
    assert.match(html, /color:var\(--muted2\)">时间进度未知/);
    assert.doesNotMatch(html, /data-time-reference|>-12/);
    if (rate < 0) assert.match(html, /−12%/);
  }
});

test('MF-04 多部门净利润和历史增量合并后重算，排除利润率，缺一部门的周期留空', () => {
  const c = { kpi_summary: [
    { dept_id: 1, indicator: '净利润', actual: '15.4', target: '50', completion_rate: 31 },
    { dept_id: 2, indicator: '净利润', actual: 44.3, target: 100, completion_rate: 44 },
    { dept_id: 2, indicator: '净利润率', actual: 999, target: 1000 },
  ], kpi_dept_summary: { departments: [{ dept_id: 1, others: [
    { indicator: '净利润', wow_actual_delta: 4, last_week_delta: 2, month_to_date_delta: 15 },
  ] }] }, kpi_deltas: { '2|净利润': { wow_actual_delta: -6, last_week_delta: 3, month_to_date_delta: 23 } } };
  const d = buildReportData(c), p = d.primary[0];
  assert.deepEqual([p.goal, p.quarter, p.pct, p.wk, p.last, p.month], ['150万','60万','40%','−2万','+5万','+38万']);
  assert.equal(d.summary.stats[0].value, p.pct);
  delete c.kpi_deltas['2|净利润'].last_week_delta;
  assert.equal(buildReportData(c).primary[0].last, '—');
});

test('MF-04 反向超标不画条，净退费只使该渠道占比失效，显式无数据不展示旧渠道', () => {
  const c = { kpi_summary_grouped: { row3: [{ indicator: '损耗率', inverse: true, actual: 4, target: 2, completion_rate: 200, unit: '%' }] },
    cps_summary: { has_data: true, top_channels: [30000,10000,-20000].map((amount, channel_id) => ({ channel_id, amount })) } };
  const d = buildReportData(c);
  assert.deepEqual(d.cps.channels.map(x => x.share), ['75%','25%','—']);
  assert.equal(d.cps.channels.at(-1).v, '−2.0万');
  assert.equal(d.secondary[0].gap, '+2pt');
  assert.equal(d.secondary[0].tone, 'behind');
  assert.match(body(c), /class="status" style="color:var\(--behind\)">超标/);
  c.cps_summary.has_data = false;
  assert.doesNotMatch(body(c), /data-section="cps"|Top 渠道|CPS 本周实收/);
});

test('MF-05 空字段真实为空，多行占位和三类负责人可编辑，摘要无需宿主按钮', () => {
  const c = { project_progress: [{ id: 9 }], week_attention: [{}], new_achievements: [{}], next_week_key_work: [{ id: 8 }] };
  const html = body(c);
  assert.match(html, /class="summary no-lede"/);
  for (const path of ['summary.text','works.0.now','works.0.next','nextWeekItems.0.focus','attentionItems.0.desc','achievementItems.0.desc']) {
    assert.ok(html.includes(`data-edit="${path}" data-editable="${path}" data-multiline="1" data-placeholder="点击补充…"></div>`), path);
  }
  for (const list of ['nextWeekItems','attentionItems','achievementItems']) {
    assert.ok(html.includes(`data-edit="${list}.0.owner"`));
    c.png_overrides = { [list]: [{ owner: '负责人乙' }] };
    assert.ok(body(c).includes('负责人乙'));
  }
  assert.doesNotMatch(html, /data-editable="[^"]+"[^>]*>—</);
});

test('MF-05 业务表现按语义键保存，结构行消失时仍指向 CPS，手改中性标签清除旧色', () => {
  const c = withRate(70);
  c.cps_summary = { has_data: true, compare: { actual_amount: 100 }, delta: { actual_amount: -5 } };
  c.kpi_summary_grouped.row2 = [{ dept_name: '私域组', completion_rate: 22 }];
  const view = buildReportData(c);
  assert.equal(new Set(view.highlights.map(h => h._key)).size, 3);
  c.png_overrides = keyListOverrides({ highlights: { 2: { tag: '已确认', desc: '本周已对账' } } }, view);
  delete c.kpi_summary_grouped.row2;
  const changed = buildReportData(c).highlights[1];
  assert.equal(changed._key, 'highlights#cps');
  assert.equal(changed.desc, '本周已对账');
  assert.equal(changed.tone, 'ink');
});

test('MF-05 按项目合并关注和风险，保留说明，隐藏后不从风险列表复现', () => {
  const c = { week_attention: [{ id: 8, name: '验收' }, { name: '无编号' }],
    risk_and_warnings: { risk_projects: [{ id: '8', name: '验收', risk_desc: '延期' }, { name: '无编号' }],
      severe_warnings: [{ id: 8, indicator: '订单量' }] } };
  const d = buildReportData(c);
  assert.equal(d.attentionItems.length, 4);
  assert.equal(d.attentionItems[0]._key, 'week_attention#8');
  assert.equal(d.attentionItems[0].desc, '延期');
  assert.equal(d.attentionItems[0].tag, '风险');
  c.week_attention[0]._hidden = true;
  assert.doesNotMatch(body(c), /延期|验收/);
});

test('MF-05 新增成果在第二章收尾，安排简写对改写和整栏隐藏敏感', () => {
  const c = { project_progress: [{ id: 1, name: '商务项目' }], week_attention: [{ status: '风险' }],
    new_achievements: [{ id: 9, name: '合作签约' }], next_week_key_work: [{ id: 1, name: '商务项目', next_week_focus: '联调文本仅出现一次' }] };
  const html = body(c);
  assert.ok(html.indexOf('data-section="works"') < html.indexOf('data-section="achievementItems"'));
  assert.ok(html.indexOf('data-section="achievementItems"') < html.indexOf('风险决策与下周计划'));
  assert.equal(html.split('联调文本仅出现一次').length, 2);
  assert.match(html, /data-repeat-of="works.0.next"/);
  c.png_overrides = { works: [{ next: '第二章独立文案' }] };
  assert.match(body(c), /第二章独立文案.*联调文本仅出现一次/s);
  delete c.png_overrides;
  c.png_sections = { works: false };
  assert.match(body(c), /联调文本仅出现一次/);
  assert.doesNotMatch(body(c), /data-repeat-of/);
});

test('MF-05 /preview 追加全量 sectionDefs，部门过滤同时作用于 HTML 和数据', async (t) => {
  process.env.DB_DIALECT = 'sqlite';
  process.env.DB_STORAGE = ':memory:';
  const { WeeklyReport, Department } = require('../src/models');
  const { previewReport } = require('../src/controllers/weeklyReportController');
  const content = { ...withRate(70), png_sections: { cps: false }, project_progress: [
    { id: 1, dept_id: 1, name: '本部门项目' }, { id: 2, dept_id: 2, name: '其他部门保密文案' },
  ] };
  t.mock.method(WeeklyReport, 'findOne', async () => ({ id: 9, content_json: content }));
  t.mock.method(Department, 'findByPk', async () => ({ name: '测试部门' }));
  const res = { status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; } };
  await previewReport({ params: { id: 9 }, deptFilter: 1 }, res);
  assert.equal(res.body.code, 0);
  const { data, html, sectionDefs } = res.body.data;
  assert.equal(sectionDefs.length, 12);
  assert.deepEqual(sectionDefs, SECTION_KEYS.map(key => ({ key, label: SECTION_LABELS[key] })));
  assert.ok(sectionDefs.every(x => /[\u4e00-\u9fff]/.test(x.label)));
  assert.equal(data.works.length, 1);
  assert.equal(res.body.data.baseData.works.length, 1);
  assert.equal(res.body.data.editSource, undefined);
  assert.match(html, /本部门项目/);
  assert.doesNotMatch(JSON.stringify(res.body), /其他部门保密文案/);
  await previewReport({ params: { id: 9 }, deptFilter: 3 }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.data, null);
});

test('改写业务角标按最终语义上色，负面提示优先，超标完成属于正向', () => {
  for (const [tone, tags] of [
    ['ahead', ['领先', '已达成', '超额', '回升', '增长', '高位', '新高', '达标', '超标完成', '超标达成']],
    ['behind', ['风险', '预警', '阻塞', '落后', '回落', '下降', '下跌', '未达标', '未达成', '客诉超标', '增长风险']],
    ['ink', ['待决策', '正常交付']],
  ]) {
    for (const tag of tags) {
      const c = { ...withRate(45), png_overrides: { highlights: { 'highlights#gmv': { tag } } } };
      assert.equal(buildReportData(c).highlights[0].tone, tone, tag);
      assert.ok(body(c).includes('style="color:var(--' + tone + ')">' + tag + '</div>'), tag);
    }
  }
});

test('带符号百分比先舍入，量词整词强调，时间单位不拆字', () => {
  for (const n of [-0.01, 0, 0.01]) assert.equal(_internal.signedPct(n), '0.0%');
  assert.equal(_internal.signedPct(-0.06), '−0.1%');
  const whole = ['2 亿元','3 亿','4 万人次','5 人次'];
  const skip = ['半月','工作日','自然周','自然日','自然月','自然年'].map(unit => '1 个' + unit);
  const html = body({ week_conclusion: [...whole,...skip].join('，') });
  for (const phrase of whole) assert.ok(html.includes('class="emph short">' + phrase + '</strong>'), phrase);
  for (const phrase of skip) assert.ok(html.includes(phrase), phrase);
});

test('数字渠道使用 C 前缀，两个匿名渠道在两份模板中都能区分', () => {
  const top_channels = [{ channel_name: '12345', channel_id: 8, amount: 3 }, { amount: 2 }, { amount: 1 }];
  const c = { business_summary: { cps: { enabled: true, has_data: true, top_channels } } };
  for (const html of [body(c), buildReportHtml(c)]) {
    for (const label of ['C45-8', 'CH-N2', 'CH-N3']) assert.ok(html.includes(label), label);
  }
});

test('预览另附同一周报原文，移除文案改写仍遵循隐藏设置', async t => {
  process.env.DB_DIALECT = 'sqlite';
  process.env.DB_STORAGE = ':memory:';
  const { WeeklyReport } = require('../src/models');
  const { previewReport } = require('../src/controllers/weeklyReportController');
  const content = { ...withRate(70), week_conclusion: '原文', png_sections: { primary: false },
    png_overrides: { summary: { text: '已改写' } } };
  t.mock.method(WeeklyReport, 'findOne', async () => ({ id: 9, content_json: content }));
  const res = { json(value) { this.body = value; } };
  await previewReport({ params: { id: 9 } }, res);
  const { data, baseData, html } = res.body.data;
  assert.equal(data.summary.text, '已改写');
  assert.match(html, /已改写/);
  assert.equal(baseData.summary.text, '原文');
  assert.deepEqual(baseData.primary, []);
  assert.deepEqual(data.meta, baseData.meta);
  assert.equal(res.body.data.editSource, undefined);
  content.project_progress = [{ id: 1, name: '已隐藏', _hidden: true }, { id: 2, name: '可见' }];
  content.png_overrides.works = [{ now: '第二行改写' }];
  await previewReport({ params: { id: 9 }, user: { roleLevel: 0 } }, res);
  const updated = res.body.data;
  assert.doesNotMatch(updated.html, /已隐藏/);
  assert.equal(updated.data.works.length, 1);
  assert.equal(updated.baseData.works.length, 1);
  assert.equal(updated.editSource.data.works[1].now, '第二行改写');
  assert.equal(updated.editSource.baseData.works[0].name, '已隐藏');
  assert.equal(updated.editSource.baseData.primary.length, 1);
  assert.equal(content.project_progress[0]._hidden, true);
});
