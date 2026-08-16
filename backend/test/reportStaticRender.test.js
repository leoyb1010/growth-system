/**
 * 周报静态渲染测试
 * ------------------------------------------------------------------
 * 页面预览曾整块空白：模板靠内联 <script> 渲染，而站点 CSP 是 script-src 'self'，
 * iframe 继承父页 CSP → 内联脚本被拦 → #report 永远为空。
 * 现改为服务端用 vm 跑模板自带脚本、产出纯静态 HTML。锁死：
 *   1. 产物不含任何 <script>（含则会被 CSP 拦，页面必空白）；
 *   2. #report 已填充真实内容；
 *   3. 区块开关/自定义在静态渲染路径上同样生效。
 */
const test = require('node:test');
const assert = require('node:assert');
const { renderTemplateStatic } = require('../src/services/reportScreenshotService');

function content() {
  return {
    week_start: '2026-08-03', week_end: '2026-08-09', generated_at: '2026-08-14 18:00',
    week_conclusion: '本周部门GMV合计1357万元。',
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
    project_progress: [{ id: 1, name: '示例项目', owner_name: '甲', status: '进行中', progress_pct: 60, weekly_progress: '进展说明' }],
    next_week_key_work: [{ id: 1, name: '示例项目', next_week_focus: '下周安排' }],
    cps_summary: { has_data: false },
  };
}

test('静态产物不含 <script>：含则会被站点 CSP 拦截导致页面空白', () => {
  const html = renderTemplateStatic(content(), { reportId: 1 });
  assert.ok(!/<script/i.test(html), '静态 HTML 不得残留任何 script 标签');
  assert.ok(!/__REPORT_DATA__/.test(html), '不应再依赖运行时数据注入');
});

test('#report 已在服务端填充真实内容，不是空壳', () => {
  const html = renderTemplateStatic(content(), { reportId: 1 });
  const m = html.match(/<div id="report">([\s\S]*)<\/div>\s*<\/body>/);
  assert.ok(m, '应能取到 #report 区块');
  assert.ok(m[1].length > 1000, `#report 内容过短(${m[1].length})，疑似空白`);
  assert.ok(html.includes('1,357'), '应渲染出季度累计');
  assert.ok(html.includes('部门 GMV'), '应渲染出主要指标');
  assert.ok(html.includes('示例项目'), '应渲染出重点工作');
});

test('区块开关在静态渲染下生效', () => {
  const on = renderTemplateStatic(content(), { reportId: 1 });
  assert.ok(on.includes('其他业务指标'));
  const off = renderTemplateStatic({ ...content(), png_sections: { secondary: false } }, { reportId: 1 });
  assert.ok(!off.includes('其他业务指标'), '关闭后该区块不应出现');
  assert.ok(off.length < on.length, '关闭区块后产物应变短');
});

test('内容自定义在静态渲染下生效', () => {
  const html = renderTemplateStatic(
    { ...content(), png_overrides: { meta: { title: '自定义周报标题' } } },
    { reportId: 1 }
  );
  assert.ok(html.includes('自定义周报标题'));
});

test('模板渲染异常时抛错而非产出空白页（宁可报错也不给空图）', () => {
  // 数据结构被破坏时不得静默产出空 #report
  assert.throws(() => {
    const bad = { ...content() };
    Object.defineProperty(bad, 'kpi_summary_grouped', { get() { throw new Error('boom'); } });
    renderTemplateStatic(bad, { reportId: 1 });
  });
});
