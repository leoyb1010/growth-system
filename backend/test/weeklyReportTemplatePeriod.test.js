const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { renderTemplateStatic } = require('../src/services/reportScreenshotService');
const template = fs.readFileSync(path.join(__dirname, '../src/templates/weekly-report.html'), 'utf8');
const script = template.match(/<script>([\s\S]*?)<\/script>/)[1];
function render(meta) {
  const element = { innerHTML: '' };
  const sandbox = { window: { __REPORT_DATA__: {
    meta: { title: 'Synthetic report', range: 'Synthetic period', issue: 'Synthetic', generatedAt: 'Synthetic date', ...meta },
    headline: { quarterLabel: 'Synthetic metric', quarterValue: '1', quarterUnit: '万', completion: '1%', completionValue: 1, gapTone: 'muted', gapText: 'Synthetic', kpis: [] },
    primary: [{ name: 'Synthetic metric', value: 1, pct: '1%', tone: 'muted' }],
    secondary: [{ name: 'Synthetic secondary', value: 1, pct: '1%', tone: 'muted' }], nextFocus: '',
  } }, document: { getElementById: () => element, body: { dataset: {} } } };
  vm.runInNewContext(script, sandbox, { timeout: 1000 });
  return { html: element.innerHTML, tp: sandbox.TP };
}
test('the actual PNG static renderer labels Q4 instead of the template sample quarter', () => {
  const html = renderTemplateStatic({ week_start: '2026-10-05', week_end: '2026-10-11', kpi_summary_grouped: { time_progress: 12 } });
  assert.match(html, /Q4 时间进度 12%/);
  assert.doesNotMatch(html, /Q3 时间进度/);
  assert.doesNotMatch(html, /<script>/, 'PNG and preview consume static content without browser scripting');
});
test('quarter labels accept strict Q1-Q4, prefer explicit quarter and never guess an unknown quarter', () => {
  for (const quarter of ['Q1', 'Q2', 'Q3', 'Q4']) {
    assert.match(render({ quarterWeek: `${quarter} 第 1 周`, timeProgress: 12 }).html, new RegExp(`${quarter} 时间进度 12%`));
  }
  assert.match(render({ quarter: 'Q2', quarterWeek: 'Q4 第 1 周', timeProgress: 12 }).html, /Q2 时间进度 12%/);
  for (const quarterWeek of ['Q5 第 1 周', 'Q10 第 1 周', 'AQ4 第 1 周', 'Q? 第 1 周', '']) {
    const html = render({ quarterWeek, timeProgress: 12 }).html;
    assert.match(html, /本季度时间进度 12%/);
    assert.doesNotMatch(html, /Q3 时间进度/);
  }
});
test('zero progress is retained both in direct template and actual adapter-renderer chain', () => {
  const result = render({ quarterWeek: 'Q4 第 1 周', timeProgress: 0 });
  assert.equal(result.tp, 0); assert.match(result.html, /时间进度 0%/);
  assert.match(result.html, /data-time-reference/);
  const real = renderTemplateStatic({ week_start: '2026-10-01', week_end: '2026-10-01', kpi_summary_grouped: { time_progress: 0 } });
  assert.match(real, /时间进度 0%/); assert.doesNotMatch(real, /时间进度 49%/);
});
test('missing or invalid progress stays unknown and every time reference line is absent', () => {
  for (const timeProgress of [undefined, null, '', 'bad', Infinity, -1, 101]) {
    const result = render({ quarterWeek: 'Q4 第 1 周', timeProgress });
    assert.equal(result.tp, null); assert.match(result.html, /时间进度未知/);
    assert.doesNotMatch(result.html, /data-time-reference|left:null|时间进度 (?:0|49)%/);
  }
  for (const time_progress of [undefined, null, '', 'bad']) {
    const real = renderTemplateStatic({ week_end: '2026-10-11', kpi_summary_grouped: { time_progress } });
    assert.match(real, /时间进度未知/); assert.doesNotMatch(real, /data-time-reference|时间进度 (?:0|49)%/);
  }
});
