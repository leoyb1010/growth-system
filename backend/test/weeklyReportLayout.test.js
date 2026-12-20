// 在 backend 下设置 WEEKLY_VERIFY_PNG=1 运行本文件，使用项目专用 Chrome 导出示例并验收六种布局。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { renderTemplateStatic, generateReportPng, closeBrowser } = require('../src/services/reportScreenshotService');

const opts = { reportId: 148, title: '增长业务周报（示例数据）' };
function fixture() {
  const row = (dept_id, indicator, actual, target, unit = '万元') => ({
    dept_id, dept_name: dept_id === 1 ? '拓展组' : '私域组', indicator, unit, actual, target,
    completion_rate: Math.round(actual / target * 100),
  });
  const row2 = [row(1, 'GMV', 1100, 2000), row(2, 'GMV', 1076, 1200)];
  const row3 = [row(1, 'CPS GMV', 624, 1200), row(2, '新订单量', 7.2, 15, '万单'), row(2, '客诉率', 2, 5, '%')];
  const delta = (wow_actual_delta, last_week_delta, month_to_date_delta) => ({ wow_actual_delta, last_week_delta, month_to_date_delta });
  const project = (id, name, owner_name, weekly_progress, goal) => ({
    id, name, owner_name, weekly_progress, dept_name: '拓展组',
    management_mode: 'continuous', operating_status: goal.actual_value >= goal.checkpoint_value ? '正常运营' : '需关注',
    cycle_goal: { ...goal, quarter: 'Q4', checkpoint_date: '2026-11-20' },
  });
  const projects = [
    project(31, '区域渠道拓展', '林沐', '1. 华东新增 4 家合作门店，累计签约 24 家。\n2. 首批门店完成收款核验，进入试运营。',
      { metric_name: '签约门店', actual_value: 24, target_value: 36, checkpoint_value: 20, unit: '家' }),
    project(32, '会员续费召回', '陈予', '本周完成首轮触达，累计召回 820 人。短信通道切换延迟，第二轮名单尚未发出。',
      { metric_name: '召回会员', actual_value: 820, target_value: 2000, checkpoint_value: 1000, unit: '人' }),
    { id: 33, name: '订单对账自动化', dept_name: '私域组', owner_name: '周宁', status: '联调中', progress_pct: 75,
      weekly_progress: '完成退款字段映射，联调覆盖 3 个结算场景。' },
  ];
  const focus = ['复核试运营门店的首周实收，确认下一批 6 家门店的签约排期。',
    '切换备用短信通道，补发第二轮名单，优先补齐 180 人的检查点缺口。', '用上周结算单回放退款流程，核对每日差异清单。'];
  return {
    week_start: '2026-11-16', week_end: '2026-11-22', generated_at: '2026-11-23 09:00',
    week_conclusion: '本季部门 GMV 累计 2,176 万元，完成目标的 68%，领先时间进度 10 个百分点。私域组贡献了本周过半增量。拓展组新增 4 家签约门店，已过检查点。新订单量仍落后时间进度 10 个百分点，下周优先恢复会员召回，补齐短信通道切换造成的缺口。',
    kpi_summary: [...row2, ...row3, row(1, '净利润', 86, 180), row(2, '净利润', 130, 120)],
    kpi_summary_grouped: { time_progress: 58, row2, row3 },
    kpi_dept_summary: {
      total_gmv: { target: 3200, actual: 2176, rate: 68, ...delta(213,188,536) },
      departments: [
        { dept_id: 1, gmv: delta(92,81,230), others: [{ indicator: 'CPS GMV', ...delta(68,72,193) }] },
        { dept_id: 2, gmv: delta(121,107,306), others: [{ indicator: '新订单量', ...delta(.68,.72,1.93) }] },
      ],
    },
    kpi_deltas: { '1|净利润': delta(8,6,26), '2|净利润': delta(15,13,39) },
    cps_summary: {
      enabled: true, has_data: true, current: { actual_amount: 1825000, actual_count: 43956, effective_amount: 2315000 },
      compare: { actual_amount: 1883000 }, delta: { actual_amount: -58000 },
      trend_7d: [281000,291000,276000,254000,267000,258000,198000].map(amount => ({ amount })),
      top_channels: ['腾讯科技','Apple','重庆银行','Baidu','Xiaomi'].map((channel_name, i) =>
        ({ channel_name, channel_id: i + 8, amount: [682000,453000,318000,226000,146000][i] })),
    },
    key_changes: [{ type: 'achieved', text: '区域渠道提前完成 20 家门店的阶段目标。' },
      { type: 'deviation', text: '会员召回距检查点仍差 180 人。' },
      { type: 'progress', text: '退款核对已覆盖 3 个结算场景。' },
      { type: 'achieved', text: '私域组本周新增 GMV 121 万元。' }],
    project_progress: projects,
    next_week_key_work: [ ...projects.map((p, i) => ({ ...p, next_week_focus: focus[i] })),
      { id: 34, name: '渠道结算复盘', owner_name: '林沐', dept_name: '拓展组', next_week_focus: '核对渠道分成，周三前提交下月结算方案。' } ],
    new_achievements: [{ id: 42, project_name: '门店首笔结算', owner_name: '林沐', achievement_type: '业务验证',
      quantified_result: '首批 8 家门店全部完成结算，实收与对账单一致。' }],
    week_attention: [{ id: 32, name: '会员续费召回', owner_name: '陈予', status: '风险', risk_desc: '若周二前未恢复短信通道，第二轮召回将延期。' },
      { id: 41, name: '试运营预算', owner_name: '林沐', decision_needed: true, next_action: '请确认是否将下月 2 万元预算前移至本周，用于新门店试运营。' }],
    risk_and_warnings: { risk_projects: [{ id: 32, name: '会员续费召回', status: '风险' }],
      severe_warnings: [{ indicator: '新订单量', dept_name: '私域组', text: '本季累计 7.2 万单，需在本周完成转化漏斗复盘。' }] },
  };
}

function scenarios() {
  const end = fixture(), unknown = fixture(), dense = fixture(), sparse = fixture(), edit = fixture();
  end.week_end = '2026-12-31';
  end.kpi_summary_grouped.time_progress = 100;
  end.project_progress[1].cycle_goal = { metric_name: '完成试点验收', target_value: .01, actual_value: 0, checkpoint_date: '2026-12-30' };
  end.cps_summary.top_channels[1].amount = -30000;
  delete unknown.week_end;
  delete unknown.week_start;
  unknown.kpi_summary_grouped.time_progress = null;
  unknown.cps_summary.has_data = false;
  unknown.kpi_dept_summary.total_gmv.rate = -12;
  const long = '跨部门渠道联调与结算异常复核'.repeat(20) + '完整结尾';
  dense.project_progress[0].name = dense.week_attention[0].risk_desc = dense.new_achievements[0].quantified_result = long;
  dense.project_progress[0].weekly_progress = '跨行内容\n' + 'ABC'.repeat(140);
  dense.kpi_dept_summary.total_gmv.actual = dense.kpi_summary_grouped.row2[0].actual = 98765432101234;
  dense.cps_summary.trend_7d[0].amount = 98765432101234;
  dense.cps_summary.current.actual_amount = 98765432101234;
  sparse.week_end = '2024-03-31';
  sparse.kpi_summary_grouped.time_progress = 0;
  sparse.week_conclusion = '';
  sparse.png_sections = { primary: false, highlights: false, works: false, attentionItems: false };
  edit.week_conclusion = '';
  edit.project_progress[0].weekly_progress = '';
  edit.week_attention[0].risk_desc = '';
  edit.new_achievements[0].quantified_result = '';
  return [['W08 全栏目',fixture()], ['W13 季末与定性逾期',end], ['未知时点与负完成率',unknown],
    ['长文和宽账本',dense], ['零进度与隐藏栏',sparse], ['空字段与编辑工具条',edit]];
}

// 在静态模板的真实布局中测量单元格、文本行以及编辑态注入的预留空间。
function measure(edit) {
  const all = s => Array.from(document.querySelectorAll(s));
  const report = document.querySelector('#report');
  if (edit) {
    for (const el of all('[data-repeat-of]')) {
      const source = document.querySelector(`[data-edit="${el.dataset.repeatOf}"]`);
      if (!source?.innerText) throw Error('下周安排引用无效');
      el.textContent = source.innerText;
    }
    for (const el of all('[data-edit]')) el.contentEditable = 'true';
    for (const el of all('[data-item],[data-section]')) {
      el.style.cssText += ';position:relative;padding-top:56px';
      const button = document.createElement('button');
      button.textContent = el.dataset.item ? '隐藏' : '隐藏本栏';
      button.style.cssText = 'position:absolute;right:0;top:5px;height:44px;padding:0 16px';
      el.appendChild(button);
    }
    const lede = document.querySelector('.lede');
    if (!lede.getBoundingClientRect().height || !getComputedStyle(lede, '::before').content.includes('点击补充')) throw Error('摘要不可编辑');
    const emphasis = document.querySelector('[data-edit] .emph');
    const field = emphasis.closest('[data-edit]');
    field.style.color = 'white';
    field.focus();
    if (getComputedStyle(emphasis).color !== 'rgb(255, 255, 255)') throw Error('编辑时强调文字未继承前景色');
  }
  const overflow = [], clipped = [], overlap = [], lines = [];
  const desc = el => el.dataset.edit || el.className || el.tagName;
  for (const el of [report, ...all('#report *')]) {
    const rect = el.getBoundingClientRect();
    if (!rect.height || !rect.width) continue;
    const style = getComputedStyle(el);
    const x = el.scrollWidth - el.clientWidth, y = el.scrollHeight - el.clientHeight;
    // 锚针按设计超出轨道，不是内容溢出。文字与相邻轨道另外检测。
    if (!el.matches('.rail,.mark,.tick') && (x > 1 || rect.left < -1 || rect.right > 1081)) overflow.push([desc(el),x,rect.left,rect.right]);
    if ((x > 1 && /hidden|clip/.test(style.overflowX)) || (y > 1 && /hidden|clip/.test(style.overflowY))
      || style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none') clipped.push(desc(el));
    if (el.matches('.rail:not(.missing),.mark')) lines.push({ rect, name: desc(el), graphic: true });
    for (const node of el.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE || !node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const box of range.getClientRects()) if (box.width && box.height) {
        if (box.left < 0 || box.right > 1080 || box.bottom > report.getBoundingClientRect().bottom) overflow.push(desc(el));
        lines.push({ rect: box, name: node.textContent.slice(0, 18) });
      }
    }
  }
  lines.sort((a,b) => a.rect.top - b.rect.top);
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i];
    for (let j = i + 1; j < lines.length && lines[j].rect.top < a.rect.bottom - 1; j++) {
      const b = lines[j];
      if (a.graphic && b.graphic) continue;
      if (Math.min(a.rect.right,b.rect.right) - Math.max(a.rect.left,b.rect.left) > 1) overlap.push([a.name,b.name]);
    }
  }
  const grids = all('.cpsgrid').map(grid => Array.from(grid.querySelectorAll('.amount'), el => ({
    font: getComputedStyle(el).fontSize, height: el.getBoundingClientRect().height,
    top: el.getBoundingClientRect().top, units: el.querySelectorAll('.u').length,
  })));
  return { overflow, clipped, overlap, grids, height: report.offsetHeight, width: report.offsetWidth,
    lines: lines.length, week: document.querySelector('.weeks .current')?.textContent, text: report.innerText };
}

if (process.env.WEEKLY_VERIFY_PNG === '1') {
  test('六组周报在专用 Chrome 中无溢出、截断和文本重叠，生成 2 倍 PNG', async t => {
    const puppeteer = require('puppeteer');
    const { automationLaunchOptions } = require('../src/utils/puppeteerRuntime');
    const browser = await puppeteer.launch(await automationLaunchOptions(puppeteer, { headless: true }));
    let height;
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 1080, height: 800, deviceScaleFactor: 2 });
      for (const [name, content] of scenarios()) {
        await page.setContent(renderTemplateStatic(content, opts), { waitUntil: 'domcontentloaded' });
        await page.evaluate(() => document.fonts.ready);
        const check = await page.evaluate(measure, name.startsWith('空字段'));
        t.diagnostic(`${name} ${check.width}×${check.height}，测量 ${check.lines} 处，溢出 ${check.overflow.length}，截断 ${check.clipped.length}，重叠 ${check.overlap.length}`);
        for (const key of ['overflow','clipped','overlap']) assert.deepEqual(check[key].slice(0,10), [], name + ' ' + key);
        assert.equal(check.width, 1080);
        if (name.startsWith('W08')) {
          height = check.height;
          assert.equal(check.week, 'W08');
          assert.match(check.text, /客诉率\s+达标\s+—\s+−3pt[\s—]+2%\s+5%/);
          assert.equal(check.text.split('复核试运营门店的首周实收').length, 2);
          for (const cells of check.grids) {
            assert.equal(cells.length, 4);
            for (const key of ['font','height','top']) assert.equal(new Set(cells.map(cell => cell[key])).size, 1, key);
          }
          assert.equal(check.grids[1][3].units, 2);
        }
        if (name.startsWith('W13')) assert.equal(check.week, 'W13');
        if (name.startsWith('长文')) assert.equal(check.text.split('完整结尾').length - 1, 3);
      }
    } finally { await browser.close(); }
    try {
      const png = Buffer.from(await generateReportPng(fixture(), null, opts));
      assert.equal(png.readUInt32BE(16), 2160);
      assert.equal(png.readUInt32BE(20), height * 2);
      const dir = path.join(__dirname, '../.verify');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'weekly-v4.png'), png);
    } finally { await closeBrowser(); }
  });
}
