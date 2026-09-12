#!/usr/bin/env node
/**
 * 移动端验收（响应式保底 · 方案 A）
 * ------------------------------------------------------------------
 * 在 375 / 390 / 430 三档宽度 + iOS UA + 触屏下检查：
 *   · 横向溢出必须为 0（顶栏撑破是最常见的一条）
 *   · 可见正文字号不得 < 12.5px（11.5 在桌面是单位专用，手机上看不清）
 *   · 主内容可点目标 < 44px 的比例不得超过 12%（拇指点不准）
 *   · .dl 列表不得内部横滚（卡片式行之后应为 0；antd 表格页豁免）
 * 用法：DOTENV_PATH=<隔离 env> node scripts/mobile-acceptance.js http://localhost:3000
 */
const { probeBaseOrigin, assertProbeClean } = require('./lib/audit-browser-policy');
const VERIFY_ENV = '/private/tmp/growth-verify/verify.env';
if (process.env.DOTENV_PATH && process.env.DOTENV_PATH !== VERIFY_ENV) throw new Error('Mobile audit requires the isolated verify.env');
require('dotenv').config({ path: VERIFY_ENV, override: true });
const BASE = probeBaseOrigin(process.argv[2] || 'http://localhost:3000');
const { open } = require('./lib/probe.js');

const ROUTES = ['/', '/week', '/today', '/forecast', '/projects', '/kpis', '/monthly-tasks',
  '/achievements', '/weekly-reports', '/cps', '/aso', '/data-entry', '/users', '/audit-logs'];
// antd 表格页允许横滑（列多且是管理后台场景），但要有提示条
const TABLE_PAGES = new Set(['/users', '/audit-logs', '/agent-admin', '/archives']);
const WIDTHS = [375, 390, 430];

(async () => {
  const { b, p, sleep, traffic } = await open('/', { width: 390, height: 844, dpr: 2 });
  try {
  let fails = 0;
  const chk = (ok, msg) => { console.log(`  ${ok ? '✓' : '✗'} ${msg}`); if (!ok) fails += 1; };

  for (const w of WIDTHS) {
    await p.emulate({
      viewport: { width: w, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    });
    const bad = [];
    for (const r of ROUTES) {
      await p.goto(BASE + r, { waitUntil: 'networkidle2', timeout: 40000 }).catch(() => {});
      await sleep(1600);
      await p.evaluate(() => document.querySelectorAll('.ant-modal-close').forEach((x) => x.click()));
      await sleep(150);
      const m = await p.evaluate(() => {
        const de = document.documentElement;
        const over = de.scrollWidth - de.clientWidth;
        const wide = [...document.querySelectorAll('body *')]
          .filter((e) => { const q = e.getBoundingClientRect(); return q.width > 0 && q.right > de.clientWidth + 2 && getComputedStyle(e).position !== 'fixed'; })
          .slice(0, 2).map((e) => (String(e.className).slice(0, 20) || e.tagName));
        let tiny = 0;
        for (const e of document.querySelectorAll('.app-main *, .topbar *')) {
          if (e.children.length === 0 && (e.innerText || '').trim() && parseFloat(getComputedStyle(e).fontSize) < 12.5) tiny += 1;
        }
        const tappable = [...document.querySelectorAll('.app-main button,.app-main a,.app-main [role=button],.app-main input,.app-main select')].filter((e) => e.offsetParent);
        const small = tappable.filter((e) => { const q = e.getBoundingClientRect(); return q.width > 0 && (q.height < 44 || q.width < 44); }).length;
        const dl = document.querySelector('.dl');
        return { over, wide, tiny, small, tap: tappable.length, dlOver: dl ? dl.scrollWidth - dl.clientWidth : 0 };
      });
      const issues = [];
      if (m.over > 2) issues.push(`溢出${m.over}px[${m.wide.join(',')}]`);
      if (m.tiny > 0) issues.push(`小字${m.tiny}`);
      if (m.tap > 0 && m.small / m.tap > 0.12) issues.push(`小触点${m.small}/${m.tap}`);
      if (m.dlOver > 2 && !TABLE_PAGES.has(r)) issues.push(`列表横滚${m.dlOver}px`);
      if (issues.length) bad.push(`${r} ${issues.join(' ')}`);
    }
    chk(bad.length === 0, `${w}px  ${bad.length ? bad.join('  ‖  ') : '14 路由全部达标'}`);
  }

  console.log(fails ? `\n❌ 移动端验收 ${fails} 档未通过` : '\n✅ 移动端验收全部通过');
  process.exitCode = fails ? 1 : 0;
  assertProbeClean(traffic);
  } finally {
    await b.close();
  }
})().catch((e) => { console.error('ERR', e.message); process.exitCode = 1; });
