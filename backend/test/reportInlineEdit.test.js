/**
 * 周报就地编辑测试
 * ------------------------------------------------------------------
 * 编辑方式是「在报告上直接点文字改」：模板给可改文案打 data-edit="<数据路径>"，
 * 页面从 iframe 外部开启 contentEditable 并按路径回传（不注入脚本，规避 CSP）。
 * 锁死：标记齐全、路径与数据契约一致、改写只影响被改的那一条。
 */
const test = require('node:test');
const assert = require('node:assert');
const { renderTemplateStatic } = require('../src/services/reportScreenshotService');
const { buildReportData } = require('../src/services/reportDataAdapter');

function content() {
  return {
    week_start: '2026-08-03', week_end: '2026-08-09', generated_at: '2026-08-14 18:00',
    week_conclusion: '本周结论。',
    key_changes: [{ type: 'achieved', text: '变化一' }],
    kpi_summary: [{ dept_id: 1, dept_name: '拓展组', indicator: 'GMV', target: 1976, actual: 817, completion_rate: 41, unit: '万元' }],
    kpi_summary_grouped: {
      time_progress: 49,
      row1: [{ label: '部门 GMV', rate: 61, target: 2216, actual: 1357, unit: '万元', indicator: 'GMV' }],
      row2: [{ label: '拓展组 GMV', dept_id: 1, dept_name: '拓展组', indicator: 'GMV', target: 1976, actual: 817, completion_rate: 41, unit: '万元' }],
      row3: [],
    },
    kpi_dept_summary: {
      total_gmv: { actual: 1357, target: 2216, rate: 61, wow_actual_delta: 164 },
      departments: [{ dept_id: 1, dept_name: '拓展组', gmv: { actual: 817, target: 1976, rate: 41, wow_actual_delta: 105 }, others: [] }],
    },
    project_progress: [
      { id: 1, name: '项目甲', owner_name: '甲', status: '进行中', progress_pct: 30, weekly_progress: '进展甲' },
      { id: 2, name: '项目乙', owner_name: '乙', status: '进行中', progress_pct: 60, weekly_progress: '进展乙' },
    ],
    next_week_key_work: [
      { id: 1, name: '项目甲', next_week_focus: '安排甲' },
      { id: 2, name: '项目乙', next_week_focus: '安排乙' },
    ],
    week_attention: [{ id: 3, name: '关注项', owner_name: '丙', status: '风险', risk_desc: '风险说明' }],
    new_achievements: [{ id: 4, project_name: '成果项', owner_name: '丁', quantified_result: '成果说明' }],
    cps_summary: { has_data: false },
  };
}

const editPaths = (html) => [...html.matchAll(/data-edit="([^"]+)"/g)].map(m => m[1]);

test('所有可改文案都带 data-edit 标记，覆盖各内容区块', () => {
  const paths = editPaths(renderTemplateStatic(content(), { reportId: 1 }));
  ['meta.title', 'meta.footnoteRight', 'summary.text', 'nextFocus'].forEach(p =>
    assert.ok(paths.includes(p), `缺少可编辑标记：${p}`));
  ['works', 'nextWeekItems', 'attentionItems', 'achievementItems', 'keyChanges'].forEach(prefix =>
    assert.ok(paths.some(p => p.startsWith(prefix + '.')), `${prefix} 区块应可编辑`));
});

test('data-edit 的路径必须能在渲染数据里取到值（路径写错会导致改了不生效）', () => {
  const data = buildReportData(content(), { reportId: 1 });
  const paths = editPaths(renderTemplateStatic(content(), { reportId: 1 }));
  const getAt = (o, path) => path.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);
  paths.forEach(p => {
    assert.notStrictEqual(getAt(data, p), undefined, `路径 ${p} 在数据契约里不存在`);
  });
});

test('数值类内容不得可编辑（数值只能改源数据）', () => {
  const paths = editPaths(renderTemplateStatic(content(), { reportId: 1 }));
  ['headline', 'primary', 'secondary', 'cps'].forEach(prefix =>
    assert.ok(!paths.some(p => p.startsWith(prefix)), `${prefix} 属数值区，不应开放就地编辑`));
});

test('按路径改写只影响那一条，其它条目与数值不受影响', () => {
  const base = buildReportData(content(), { reportId: 1 });
  const c = { ...content(), png_overrides: { works: [undefined, { now: '改写乙' }] } };
  const d = buildReportData(c, { reportId: 1 });
  assert.strictEqual(d.works[1].now, '改写乙');
  assert.strictEqual(d.works[0].now, base.works[0].now, '其它条目不受影响');
  assert.strictEqual(d.works[1].name, base.works[1].name, '同条目其它字段保持派生');
  assert.deepStrictEqual(d.primary, base.primary, '数值区不受文案改写影响');
});

test('改写后的文案会出现在最终产物里（预览与 PNG 同源）', () => {
  const html = renderTemplateStatic(
    { ...content(), png_overrides: { summary: { text: '改写后的摘要' } } }, { reportId: 1 });
  assert.ok(html.includes('改写后的摘要'));
});

// ==================== 单条隐藏 & 区块顺序 ====================

test('每个可隐藏条目都带 data-item 定位键，覆盖五个列表区块', () => {
  const html = renderTemplateStatic(content(), { reportId: 1 });
  const keys = [...html.matchAll(/data-item="([^"]+)"/g)].map(m => m[1]);
  ['project_progress', 'next_week_key_work', 'week_attention', 'new_achievements', 'key_changes']
    .forEach(list => assert.ok(keys.some(k => k.startsWith(list)), `${list} 应可逐条隐藏`));
});

test('定位键优先用业务 id，无 id 才退化为下标（避免重排后隐藏错条）', () => {
  const html = renderTemplateStatic(content(), { reportId: 1 });
  const keys = [...html.matchAll(/data-item="([^"]+)"/g)].map(m => m[1]);
  assert.ok(keys.some(k => /^project_progress#\d+$/.test(k)), '有 id 的应用 # 形式');
  assert.ok(keys.some(k => /^key_changes@\d+$/.test(k)), '无 id 的用 @ 下标形式');
});

test('源条目标记 _hidden 后，该条不再进入报告与导出产物', () => {
  const base = buildReportData(content(), { reportId: 1 });
  const c = JSON.parse(JSON.stringify(content()));
  const hiddenName = base.works[0].name;
  c.project_progress[0]._hidden = true;
  c.next_week_key_work[0]._hidden = true;
  c.week_attention[0]._hidden = true;
  c.new_achievements[0]._hidden = true;
  c.key_changes[0]._hidden = true;

  const d = buildReportData(c, { reportId: 1 });
  assert.strictEqual(d.works.length, base.works.length - 1);
  assert.strictEqual(d.nextWeekItems.length, base.nextWeekItems.length - 1);
  assert.strictEqual(d.attentionItems.length, base.attentionItems.length - 1);
  assert.strictEqual(d.achievementItems.length, base.achievementItems.length - 1);
  assert.strictEqual(d.keyChanges.length, base.keyChanges.length - 1);
  assert.ok(!d.works.some(w => w.name === hiddenName), '被隐藏的条目不得出现');

  const html = renderTemplateStatic(c, { reportId: 1 });
  assert.ok(!html.includes(hiddenName), '导出产物同样不得包含被隐藏条目');
});

test('隐藏按钮只属于页面编辑态，绝不进导出产物', () => {
  const html = renderTemplateStatic(content(), { reportId: 1 });
  assert.ok(!html.includes('__hidebtn'), '导出 HTML 不得含隐藏按钮');
  assert.ok(!html.includes('contenteditable'), '导出 HTML 不得带可编辑属性');
});

test('区块顺序：本周关注与风险 在 下周重点工作 之前', () => {
  const html = renderTemplateStatic(content(), { reportId: 1 });
  const a = html.indexOf('本周关注与风险');
  const n = html.indexOf('下周重点工作');
  assert.ok(a > -1 && n > -1, '两个区块都应存在');
  assert.ok(a < n, '本周关注与风险应排在下周重点工作之前');
});

// ==================== 整栏隐藏 ====================

test('每个栏目都带 data-section 锚点，可整栏隐藏', () => {
  const html = renderTemplateStatic(content(), { reportId: 1 });
  const secs = [...html.matchAll(/data-section="([^"]+)"/g)].map(m => m[1]);
  ['summary', 'primary', 'secondary', 'works', 'nextWeekItems', 'attentionItems', 'achievementItems', 'keyChanges']
    .forEach(k => assert.ok(secs.includes(k), `栏目 ${k} 应可整栏隐藏`));
});

test('隐藏「其他业务指标」整栏：标题与全部行一起消失，其他栏不受影响', () => {
  const on = renderTemplateStatic(content(), { reportId: 1 });
  assert.ok(on.includes('其他业务指标'), '默认应展示');

  const off = renderTemplateStatic({ ...content(), png_sections: { secondary: false } }, { reportId: 1 });
  assert.ok(!off.includes('其他业务指标'), '隐藏后整栏标题不得残留');
  assert.ok(off.length < on.length, '产物应变短');
  assert.ok(off.includes('重点工作汇报'), '其他栏目不受影响');
  const d = buildReportData({ ...content(), png_sections: { secondary: false } }, { reportId: 1 });
  assert.deepStrictEqual(d.secondary, [], '该栏数据应为空');
});

test('整栏隐藏按钮只属于页面编辑态，不进导出产物', () => {
  const html = renderTemplateStatic(content(), { reportId: 1 });
  assert.ok(!html.includes('__secbtn'), '导出 HTML 不得含整栏隐藏按钮');
});
