/**
 * 全站对比度审计（WCAG AA）。两个主题各扫一遍。
 * 用法：node scripts/contrast-audit.js
 * 半透明背景会逐层合成，见 scripts/lib/contrast.js —— 不合成会报出一堆假阳性。
 */
const { open } = require('./lib/probe');
const { assertProbeClean } = require('./lib/audit-browser-policy');
const { contrast, required, COLLECT_FN } = require('./lib/contrast');

const PAGES = ['/', '/projects', '/kpis', '/monthly-tasks', '/achievements', '/weekly-reports',
  '/today', '/week', '/forecast', '/cps', '/aso', '/data-entry', '/departments', '/users', '/audit-logs', '/agent-admin'];

// 只扫默认页签是个真实盲区：研究台的「高」影响标签在深色下 3.98:1，
// 全站审计跑了三轮都没看见它——它藏在 /cps → 投流研究 → 情报流 两层页签后面。
// 每个条目=进入该页后依次点击的页签文字（外层 → 内层）。
const EXTRA_TABS = {
  '/cps': [['投流研究'], ['投流研究', '投流日表'], ['投流研究', '渠道记分卡'],
           ['投流研究', '客诉台账'], ['投流研究', '支付通道'], ['投流研究', '情报流'],
           ['投流研究', '续费概览'], ['明细数据'], ['预测'], ['预警'], ['字典管理']],
  '/aso': [['关键词明细'], ['关键词优化分析'], ['日报导入'], ['关键词覆盖'], ['关键词覆盖分析']],
  '/kpis': [['年度指标'], ['业务线业绩']],
  '/weekly-reports': [['历史周报']],
  '/agent-admin': [['写入记录 / 回退'], ['Agent 绑定']],
};

(async () => {
  const { b, p, sleep, traffic } = await open('/');
  try {
  const report = {};
  for (const theme of ['light', 'dark']) {
    await p.evaluate((t) => localStorage.setItem('leobms_theme', t), theme);
    await p.reload({ waitUntil: 'networkidle2' }); await sleep(2000);
    const bad = new Map();
    let checked = 0;
    for (const route of PAGES) {
      await p.goto('http://localhost:3000' + route, { waitUntil: 'domcontentloaded' });
      await sleep(2800);
      const scan = async (label) => {
        const rows = await p.evaluate(COLLECT_FN);
        for (const x of rows) {
          checked++;
          const c = contrast(x.fg, x.bg);
          const need = required(x.fs, x.fw);
          if (c >= need) continue;
          const key = `${x.cls}|${need}`;
          const prev = bad.get(key);
          if (!prev || c < prev.c) bad.set(key, { c, need, fs: x.fs, cls: x.cls, txt: x.txt, route: label });
        }
      };
      await scan(route);
      for (const chain of (EXTRA_TABS[route] || [])) {
        for (const t of chain) {
          const found = await p.evaluate((txt) => {
            const el = [...document.querySelectorAll('[role="tab"]')].find((x) => x.textContent.trim() === txt && x.getClientRects().length);
            el?.click(); return !!el;
          }, t);
          if (!found) throw new Error(`Missing required tab: ${route} / ${t}`);
          await sleep(1500);
        }
        await scan(`${route}»${chain.join('»')}`);
      }
    }
    report[theme] = { checked, bad: [...bad.values()].sort((a, b) => a.c - b.c) };
  }
  for (const [theme, r] of Object.entries(report)) {
    console.log(`\n=== ${theme}：检查 ${r.checked} 处文字，不达标 ${r.bad.length} 类 ===`);
    for (const x of r.bad) {
      console.log(`  ${x.c.toFixed(2)}:1 (需 ${x.need}) ${x.fs}px  .${x.cls}  「${x.txt}」  ${x.route}`);
    }
  }
  if (Object.values(report).some(r => r.bad.length)) process.exitCode = 1;
  assertProbeClean(traffic);
  } finally {
    await b.close();
  }
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
