const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReportData } = require('../src/services/reportDataAdapter');
const { renderTemplateStatic } = require('../src/services/reportScreenshotService');
const content = (total, timeProgress = 12) => ({ week_start: '2026-10-05', week_end: '2026-10-11', kpi_dept_summary: { total_gmv: total }, kpi_summary_grouped: { time_progress: timeProgress } });
test('missing aggregate, target, actual and invalid positive target cannot masquerade as zero completion', () => {
  for (const total of [{}, { actual: 0, rate: 0 }, { target: 100, rate: 0 }, { target: 100, actual: null, rate: 0 }, { target: 0, actual: 0, rate: 0 }, { target: '', actual: 0, rate: 0 }, { target: 100, actual: '', rate: 0 }]) {
    const input = content(total), data = buildReportData(input), html = renderTemplateStatic(input);
    assert.equal(data.headline.completion, '—', JSON.stringify(total));
    assert.equal(data.headline.gapTone, 'muted');
    assert.match(data.headline.gapText, /资料不足/);
    assert.match(data.highlights[0].title, /资料不足/);
    assert.doesNotMatch(html, /GMV 季度完成率 0%/);
    assert.ok(data.primary.every(row => row.name !== '部门 GMV' || row.pct === '—'));
  }
});
test('explicit actual zero with a valid positive target is truthful zero, not missing data', () => {
  const input = content({ target: 100, actual: 0, rate: 0 });
  const data = buildReportData(input), html = renderTemplateStatic(input);
  assert.equal(data.headline.completion, '0%'); assert.equal(data.headline.quarterValue, '0');
  assert.equal(data.headline.gapTone, 'behind'); assert.match(html, /GMV 季度完成率 0%/);
});
test('missing time progress cannot turn an existing completion rate into an ahead signal', () => {
  for (const timeProgress of [null, '', 'bad']) {
    const input = content({ target: 100, actual: 20, rate: 20 }, timeProgress);
    input.kpi_summary_grouped.row2 = [{ dept_id: 2, dept_name: 'Synthetic department', indicator: 'GMV', target: 100, actual: 20, completion_rate: 20 }];
    const data = buildReportData(input), html = renderTemplateStatic(input);
    assert.equal(data.headline.completion, '20%'); assert.equal(data.headline.gapTone, 'muted');
    assert.match(data.headline.gapText, /时间进度未知/);
    assert.ok(data.primary.every(row => row.tone === 'muted'));
    assert.ok(data.highlights.filter(row => ['总量表现', '结构表现'].includes(row.kind)).every(row => row.tone === 'muted'));
    assert.doesNotMatch(html, /领先时间进度 20%|贡献高位/);
  }
});
test('known progress and normal amounts keep existing rate and source totals unchanged', () => {
  const input = content({ target: 200, actual: 80, rate: 40, wow_actual_delta: 5 }, 30);
  const before = JSON.stringify(input), data = buildReportData(input), html = renderTemplateStatic(input);
  assert.equal(data.headline.completion, '40%'); assert.equal(data.headline.gapTone, 'ahead');
  assert.equal(data.headline.gapText, '领先时间进度 10%');
  assert.match(html, /GMV 季度完成率 40%/); assert.equal(JSON.stringify(input), before);
});
