import { describe, expect, it } from 'vitest';
import { addRowSpan, docEsc, generateDocHtml, generateMarkdown, getConclusion } from './weeklyReportExport';

// 周报导出移出组件后的独立单测（合成数据；与搬迁前逐字节一致已在隔离环境用真实周报比对过）
const content = {
  week_start: '2026-09-14',
  week_end: '2026-09-20',
  week_conclusion: '本周 GMV 领先进度',
  management_comment: '注意 <b>客诉</b>',
  kpi_summary: [{ indicator: 'GMV' }],
  kpi_summary_grouped: { time_progress: 92, row1: [{ label: '部门 GMV', rate: 107, target: 2216, actual: 2368, unit: '万元' }] },
  project_progress: [
    { dept_name: '拓展组', name: 'A|项目', progress_pct: 90, status: '进行中', weekly_progress: '推进\n签约' },
    { dept_name: '拓展组', name: 'B', progress_pct: 40, status: '风险', weekly_progress: '<script>x</script>' },
    { dept_name: '运营组', name: 'C', progress_pct: 100, status: '已完成', weekly_progress: '' },
  ],
  risk_and_warnings: { risk_projects: [], severe_warnings: [] },
  new_achievements: [],
};

describe('weeklyReportExport', () => {
  it('合并部门行：同部门连续行只在第一行给 rowspan', () => {
    const rows = addRowSpan(content.project_progress);
    expect(rows.map((r) => r.deptRowSpan)).toEqual([2, 0, 1]);
  });

  it('结论合并旧的管理评语', () => {
    expect(getConclusion(content)).toBe('本周 GMV 领先进度\n\n✍注意 <b>客诉</b>');
    expect(getConclusion({})).toBe('');
  });

  it('Markdown：标题、周期、时间进度；表格单元格里的竖线被转义', () => {
    const md = generateMarkdown(content);
    expect(md.startsWith('# 增长组业务周报\n\n**周期**：2026-09-14 至 2026-09-20')).toBe(true);
    expect(md).toContain('> 季度时间进度：92%');
    expect(md).toContain('| 部门 GMV | 107% | 2216 | 2368 | 万元 |');
    expect(md).toContain('A\\|项目');
  });

  it('Word：用户可编辑文本一律转义，不会把 <script> 原样写进文档', () => {
    const html = generateDocHtml(content);
    expect(html).toContain('<h1>增长组业务周报</h1>');
    expect(html).not.toContain('<script>x</script>');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(docEsc(`a<b>&"'`)).toBe('a&lt;b&gt;&amp;&quot;&#39;');
  });

  it('上月回顾：GMV 新增缺失写「—」，不写「+null万」；有值照旧', () => {
    const md = generateMarkdown({
      ...content,
      monthly_recap: {
        label: '9 月', period: { start: '2026-09-01', end: '2026-09-30' }, compare_period: { start: '2026-08-01' },
        kpi: { has_data: true, total_gmv_inc: null, total_gmv_inc_mom: null,
          departments: [{ dept_name: '拓展组', gmv_inc: 12.5, gmv_inc_mom: -3 }, { dept_name: '运营组', gmv_inc: null, gmv_inc_mom: null }],
          groups: [{ label: 'A 组', inc: undefined, inc_mom: null }] },
      },
    });
    expect(md).not.toContain('null万');
    expect(md).not.toContain('undefined万');
    expect(md).toContain('| **合计** | **—** |');
    expect(md).toContain('| 拓展组 | +12.5万 | -3万 |');
    expect(md).toContain('| 运营组 | — |');
    expect(md).toContain('| A 组 | — |');
  });
});

it('持续运营按周报目标快照导出，历史总体百分比不再充当真实完成率', () => {
  const row = { dept_name: '拓展组', name: '长期渠道', management_mode: 'continuous', progress_pct: 99,
    operating_status: '需关注', status: '进行中', project_progress_text: '有效渠道 3 / 20 家（达成 15%）', weekly_progress: '试运营', next_week_focus: '回访' };
  const input = { ...content, project_progress: [row], next_week_key_work: [row] };
  const original = JSON.stringify(input);
  const md = generateMarkdown(input);
  const word = generateDocHtml(input);
  for (const output of [md, word]) {
    expect(output).toContain('有效渠道 3 / 20 家（达成 15%）');
    expect(output).toContain('需关注');
    expect(output).not.toContain('99%');
  }
  expect(JSON.stringify(input)).toBe(original);
  const historical = { ...input, project_progress: [{ ...row, project_progress_text: '历史口径，未记录周期目标', operating_status: '待评估' }] };
  expect(generateMarkdown(historical)).toContain('历史口径，未记录周期目标');
  expect(generateDocHtml(historical)).toContain('待评估');
});
