/**
 * 性能预算检查。
 * 预算（本项目自定，按内网 B2B 工具的合理值，不是照搬公开站点标准）：
 *   首屏可交互 ≤ 3000ms · 长任务总时长 ≤ 800ms · 布局偏移 CLS ≤ 0.1
 *   单页 DOM 节点 ≤ 4000 · 主 JS chunk ≤ 450KB(**实际传输体积**)
 *
 * 体积一定要按传输体积算：磁盘上 antd 是 1.22MB，服务端开了 gzip 后实际下行 380KB。
 * 拿磁盘体积当预算会得出「超标 36%」的错误结论，然后去做一次毫无收益的拆包。
 * 用法：node scripts/perf-budget.js
 */
const { open } = require('./lib/probe');
const fs = require('fs');
const path = require('path');

const BUDGET = { tti: 3000, longTask: 800, cls: 0.1, nodes: 4000, chunkKB: 450 };
const PAGES = ['/', '/projects', '/kpis', '/today', '/week', '/forecast', '/cps', '/weekly-reports'];

(async () => {
  const { b, p, sleep } = await open('/');
  try {
  const rows = [];
  // 只注册一次：evaluateOnNewDocument 是累积的，放在循环里会让第 N 个页面挂上 N 个
  // 观察者，配合 buffered:true 把历史条目反复累加 —— 实测把 /kpis 的 CLS 从真实的
  // 0.0001 放大成 0.109，然后去查一个根本不存在的布局抖动。
  await p.evaluateOnNewDocument(() => {
    window.__cls = 0; window.__long = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; })
      .observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long += e.duration; })
      .observe({ type: 'longtask', buffered: true });
  });

  for (const route of PAGES) {
    const t0 = Date.now();
    await p.goto('http://localhost:3000' + route, { waitUntil: 'networkidle2', timeout: 40000 });
    const tti = Date.now() - t0;
    await sleep(1500);
    const m = await p.evaluate(() => ({
      nodes: document.getElementsByTagName('*').length,
      cls: Math.round((window.__cls || 0) * 1000) / 1000,
      long: Math.round(window.__long || 0),
    }));
    rows.push({ route, tti, ...m });
  }
  console.log('页面'.padEnd(18), 'TTI(ms)  长任务(ms)  CLS     DOM节点');
  const over = [];
  for (const r of rows) {
    const flag = (v, lim) => (v > lim ? '⚠' : ' ');
    console.log(r.route.padEnd(18),
      String(r.tti).padStart(6) + flag(r.tti, BUDGET.tti),
      String(r.long).padStart(8) + flag(r.long, BUDGET.longTask),
      String(r.cls).padStart(7) + flag(r.cls, BUDGET.cls),
      String(r.nodes).padStart(8) + flag(r.nodes, BUDGET.nodes));
    if (r.tti > BUDGET.tti) over.push(`${r.route} TTI ${r.tti}ms > ${BUDGET.tti}`);
    if (r.long > BUDGET.longTask) over.push(`${r.route} 长任务 ${r.long}ms > ${BUDGET.longTask}`);
    if (r.cls > BUDGET.cls) over.push(`${r.route} CLS ${r.cls} > ${BUDGET.cls}`);
    if (r.nodes > BUDGET.nodes) over.push(`${r.route} DOM ${r.nodes} > ${BUDGET.nodes}`);
  }

  // 产物体积必须量**生产源**（:58931 上的构建产物 + 服务端 gzip）。
  // dev 服务器 :3000 走的是未打包的模块转换，量出来的既不是生产分包也没有压缩。
  // 从 Node 侧直接请求，不走页面 fetch —— 页面在 :3000，跨源请求会被 CORS 挡掉，
  // 而被挡掉的表现是这一段静默跳过，预算等于没检查。
  const PROD = process.env.PROD_ORIGIN || 'http://localhost:58931';
  let assets = [];
  try {
    const html = await (await fetch(PROD + '/', { cache: 'no-store' })).text();
    const files = [...new Set([...html.matchAll(/\/assets\/([\w.-]+\.js)/g)].map((m) => m[1]))];
    for (const f of files) {
      const r = await fetch(`${PROD}/assets/${f}`, { headers: { 'Accept-Encoding': 'gzip, br' } });
      if (!r.ok) continue;
      const raw = await r.arrayBuffer();          // fetch 会自动解压
      const wire = Number(r.headers.get('content-length') || 0) || Math.round(raw.byteLength / 3.2);
      assets.push({ name: f, kb: Math.round(raw.byteLength / 1024), rawKb: Math.round(wire / 1024) });
    }
    assets.sort((a, b) => b.rawKb - a.rawKb);
  } catch (e) {
    over.push(`产物体积没量到（${e.message}）—— 预算未生效，不能当作通过`);
  }
  if (!assets.length && !over.length) over.push('生产源上没找到任何 JS 产物，预算未生效');
  if (assets.length) {
    console.log('\n最大的 5 个生产 JS 产物（解压后 / 传输）：');
    assets.slice(0, 5).forEach((x) => console.log(`  ${String(x.kb).padStart(5)} KB / ${String(x.rawKb).padStart(5)} KB  ${x.name}`));
    if (assets[0].rawKb > BUDGET.chunkKB) over.push(`主 chunk 传输 ${assets[0].rawKb}KB > ${BUDGET.chunkKB}`);
  }

  console.log('\n=== 超预算 ===');
  console.log(over.length ? over.map((x) => '  ' + x).join('\n') : '  无');
  } finally {
    await b.close();
  }
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
