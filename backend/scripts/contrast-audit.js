/**
 * 全站对比度审计（WCAG AA）。两个主题各扫一遍。
 * 用法：node scripts/contrast-audit.js
 * 半透明背景会逐层合成，见 scripts/lib/contrast.js —— 不合成会报出一堆假阳性。
 */
const { open } = require('./lib/probe');
const { contrast, required, COLLECT_FN } = require('./lib/contrast');

const PAGES = ['/', '/projects', '/kpis', '/monthly-tasks', '/achievements', '/weekly-reports',
  '/today', '/week', '/forecast', '/cps', '/aso', '/data-entry', '/departments', '/users', '/audit-logs'];

(async () => {
  const { b, p, sleep } = await open('/');
  const report = {};
  for (const theme of ['light', 'dark']) {
    await p.evaluate((t) => localStorage.setItem('leobms_theme', t), theme);
    await p.reload({ waitUntil: 'networkidle2' }); await sleep(2000);
    const bad = new Map();
    let checked = 0;
    for (const route of PAGES) {
      await p.goto('http://localhost:3000' + route, { waitUntil: 'domcontentloaded' });
      await sleep(2800);
      const rows = await p.evaluate(COLLECT_FN);
      for (const x of rows) {
        checked++;
        const c = contrast(x.fg, x.bg);
        const need = required(x.fs, x.fw);
        if (c >= need) continue;
        const key = `${x.cls}|${need}`;
        const prev = bad.get(key);
        if (!prev || c < prev.c) bad.set(key, { c, need, fs: x.fs, cls: x.cls, txt: x.txt, route });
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
  await b.close();
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
