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
