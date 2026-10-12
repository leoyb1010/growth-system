#!/usr/bin/env node
/**
 * 界面重构 · 运行时验收
 * ------------------------------------------------------------------
 * 设计稿验收清单里必须在真实浏览器里跑的几条：
 *   · 1440 / 1280 / 914 三档宽度下 document.scrollWidth === clientWidth（无横向滚动）
 *   · 深浅色切换后仍无横向滚动、且根节点令牌确实换了
 *   · 页面无控制台报错
 *
 * 用法：node scripts/ui-acceptance.js [baseUrl]
 * 默认 http://localhost:3000 —— 开发服务器，跑的是工作区代码。
 *
 * 不要默认指向 58931：那是生产实例，会有两个后果——
 *   ① 验收测的是 frontend/build 里的「上一版」，改了什么都验不出来；
 *   ② 几十次整页加载会打满本机 IP 的全局配额(1000 次/15 分钟)，
 *      之后 /api/auth/me 直接 429、页面被踢到登录页，整轮验收假性全红。
 * dev 服务器需带 VITE_PROXY_TARGET=http://localhost:58941 起，让 API 落在
 * 隔离验收实例（独立库副本 + RATE_LIMIT_MAX=100000）上，不碰生产数据也不抢生产配额。
 */
const fs = require('fs');
const VERIFY_ENV = '/private/tmp/growth-verify/verify.env';
if (!fs.existsSync(VERIFY_ENV)) throw new Error(`隔离环境缺失：请先运行 ${__dirname}/verify/mkenv.sh`);
process.env.DOTENV_PATH = VERIFY_ENV;
require('dotenv').config({ path: VERIFY_ENV, override: true });
if (process.env.DB_STORAGE !== '/private/tmp/growth-verify/verify.sqlite' || process.env.AUDIT_MODE !== '1') {
  throw new Error('拒绝运行：ui-acceptance 必须使用 verify.sqlite 且 AUDIT_MODE=1');
}
const puppeteer = require('puppeteer');
const { automationLaunchOptions } = require('../src/utils/puppeteerRuntime');
const { shellDimensions } = require('./lib/ui-shell-contract');
const { allowedReadOnlyRequest, probeBaseOrigin, requestSummary } = require('./lib/audit-browser-policy');

const BASE = probeBaseOrigin(process.argv[2] || process.env.ACCEPTANCE_BASE || 'http://localhost:3000');
const WIDTHS = [1440, 1280, 914];
const ROUTES = [
  '/', '/week', '/today', '/forecast',
  // /action-items、/risks、/settlement 已改为重定向（内容并入重点工作详情与月度重点），
  // 不再是可渲染路由，从版式检查里移除；重定向本身由下面的交互检查覆盖。
  '/projects', '/kpis', '/monthly-tasks', '/achievements',
  '/weekly-reports',
  '/cps', '/aso',
  '/data-entry', '/departments', '/users', '/audit-logs',
];

async function main() {
  let browser = null;
  try {
  console.log(`  验收目标：${BASE}`);
  if (/:58931(\/|$)/.test(BASE)) {
    throw new Error('拒绝对生产 58931 运行浏览器验收');
  }
  const { User, sequelize } = require('../src/models');
  const { generateToken } = require('../src/utils/jwt');
  const admin = await User.findOne({ where: { username: 'yuanbo', status: 'active' } });
  if (!admin) throw new Error('未找到管理员账号');
  const token = generateToken({
    id: admin.id, username: admin.username, role: admin.role,
    dept_id: admin.dept_id, token_version: admin.token_version || 0,
  });
  await sequelize.close();

  browser = await puppeteer.launch(await automationLaunchOptions(puppeteer, {
    headless: 'new',
    args: ['--disable-dev-shm-usage', '--disable-gpu'],
  }));

  const failures = [];
  const page = await browser.newPage();
  const consoleErrors = [];
  const allConsoleIssues = [], blockedRequests = [];
  page.on('pageerror', (e) => consoleErrors.push(String(e.message).slice(0, 160)));
  page.on('console', (m) => { if (['error', 'warning', 'warn'].includes(m.type())) consoleErrors.push(m.text().slice(0, 160)); });
  page.on('pageerror', e => allConsoleIssues.push(String(e.message).slice(0, 160)));
  page.on('console', m => { if (['error','warning','warn'].includes(m.type())) allConsoleIssues.push(m.text().slice(0, 160)); });
  await page.setRequestInterception(true);
  page.on('request', request => {
    if (request.url().startsWith('data:') || allowedReadOnlyRequest(request.url(), request.method())) return request.continue();
    blockedRequests.push(requestSummary(request.url(), request.method()));
    return request.abort();
  });

  // 真实登录以拿到 HttpOnly refresh cookie —— 否则前端 bootstrap 会走 /auth/refresh 拿 400，
  // 页面停在登录页，验收的就不是真实业务页面了。
  // 账号口令从环境变量取，不写进仓库；未提供时降级为"未登录态验收"并明确标注。
  // 登录态：用后端自签的短期 token 注入 localStorage（前端 bootstrap 就是从这里读的）。
  // 注意 bootstrapAuth 成功后会 removeItem('token') 迁移到 Cookie 模式，token 只能用一次，
  // 因此用 evaluateOnNewDocument 在每个文档加载前重新写入，保证逐页都是登录态。
  // 全程只做 GET 浏览，不触发任何写入。
  const userJson = JSON.stringify({
    id: admin.id, username: admin.username, name: admin.name || admin.username,
    role: admin.role, dept_id: admin.dept_id,
  });
  await page.evaluateOnNewDocument((t, u) => {
    try {
      localStorage.setItem('token', t);
      localStorage.setItem('user', u);
    } catch (e) { /* 无痕模式忽略 */ }
  }, token, userJson);
  const loggedIn = true;
  console.log(`  登录态：每页注入自签 token（${admin.username} / ${admin.role}），只读浏览`);

  // Every page is authenticated against isolation; do not silently ignore failed requests.

  for (const width of WIDTHS) {
    await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
    for (const route of ROUTES) {
      consoleErrors.length = 0;
      try {
        await page.goto(`${BASE}${route}`, { waitUntil: 'networkidle2', timeout: 25000 });
      } catch (e) {
        failures.push(`${width}px ${route} 加载失败: ${e.message.slice(0, 80)}`);
        continue;
      }
      await new Promise((r) => setTimeout(r, 700));
      const m = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        theme: document.documentElement.getAttribute('data-theme'),
        up: getComputedStyle(document.documentElement).getPropertyValue('--up').trim(),
        // 找出真正撑宽页面的元素，便于定位
        shell: (() => {
          const shell = document.querySelector('.app-shell');
          if (!shell) return null;
          const tb = document.querySelector('.topbar');
          const rail = document.querySelector('.siderail');
          return {
            refined: shell.classList.contains('ui-refined'),
            topbarH: tb ? Math.round(tb.getBoundingClientRect().height) : 0,
            railW: rail ? Math.round(rail.getBoundingClientRect().width) : 0,
            hasLegend: !!document.querySelector('.siderail-legend'),
            navOn: !!document.querySelector('.navitem-on'),
          };
        })(),
        widest: (() => {
          let worst = null;
          document.querySelectorAll('*').forEach((el) => {
            const r = el.getBoundingClientRect();
            if (r.right > document.documentElement.clientWidth + 1) {
              if (!worst || r.right > worst.right) {
                worst = { right: Math.round(r.right), tag: el.tagName, cls: String(el.className || '').slice(0, 60) };
              }
            }
          });
          return worst;
        })(),
      }));
      const overflow = m.scrollWidth - m.clientWidth;
      if (!m.shell || !m.up) throw new Error(`页面未实际加载：${width}px ${route}；console=${JSON.stringify(consoleErrors.slice(0, 3))}；blocked=${JSON.stringify(blockedRequests.slice(0, 6))}`);
      if (overflow > 1) {
        failures.push(`${width}px ${route} 横向溢出 ${overflow}px` +
          (m.widest ? ` ← <${m.widest.tag} class="${m.widest.cls}"> 右边界 ${m.widest.right}` : ''));
      }
      if (!m.up) failures.push(`${width}px ${route} 令牌 --up 未注入`);
      if (m.shell) {
        const expected = shellDimensions(m.shell.refined, width);
        if (m.shell.topbarH && Math.abs(m.shell.topbarH - expected.topbar) > 1) {
          failures.push(`${width}px ${route} 顶栏高度应为 ${expected.topbar}px，实际 ${m.shell.topbarH}`);
        }
        if (width >= 1280 && m.shell.railW && Math.abs(m.shell.railW - expected.rail) > 1) {
          failures.push(`${width}px ${route} 侧栏宽度应为 ${expected.rail}px，实际 ${m.shell.railW}`);
        }
        if (!m.shell.hasLegend) failures.push(`${width}px ${route} 侧栏底部图例缺失`);
        if (!m.shell.navOn) failures.push(`${width}px ${route} 导航无选中态`);
      } else {
        failures.push(`${width}px ${route} 未渲染新骨架（.app-shell 缺失，可能停在登录页）`);
      }
      const realErrors = consoleErrors;
      if (realErrors.length) {
        failures.push(`${width}px ${route} 控制台报错: ${realErrors[0]}`);
      }
      console.log(`  ${overflow > 1 ? '✗' : '✓'} ${String(width).padStart(4)}px ${route.padEnd(18)} scrollWidth=${m.scrollWidth} client=${m.clientWidth} --up=${m.up || '(空)'}`);
    }
  }

  // ── 交互验收：光看页面能加载不够，按钮点下去要真的到目的地 ──
  // 这些是设计方案里明确要求"可点、可跳、可回写"的路径，逐条实点。
  async function interaction(name, fn) {
    try {
      const ok = await fn();
      console.log(`  ${ok ? '✓' : '✗'} 交互 · ${name}`);
      if (!ok) failures.push(`交互失败：${name}`);
    } catch (e) {
      console.log(`  ✗ 交互 · ${name}（${String(e.message).slice(0, 60)}）`);
      failures.push(`交互异常：${name} — ${String(e.message).slice(0, 80)}`);
    }
  }

  await page.setViewport({ width: 1440, height: 900 });

  await interaction('本周管理「查看详情」→ 打开重点工作详情抽屉', async () => {
    await page.goto(`${BASE}/week`, { waitUntil: 'networkidle2', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 1800));
    const clicked = await page.evaluate(() => {
      const b = [...document.querySelectorAll('.dc-btn')].find((x) => x.innerText.includes('查看详情'));
      if (!b) return false;
      b.click();
      return true;
    });
    if (!clicked) return false;   // 无待处理项时该按钮不存在，属正常
    await new Promise((r) => setTimeout(r, 2200));
    return page.evaluate(() => location.pathname === '/projects' && !!document.querySelector('.panel-modal .ant-modal-content'));
  });

  await interaction('每页问号 → 弹出本页操作说明', async () => {
    await page.goto(`${BASE}/projects`, { waitUntil: 'networkidle2', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 1400));
    // 版本更新日志会自动弹出，先关掉，否则点问号后页面上会有两个弹窗
    await page.evaluate(() => document.querySelectorAll('.ant-modal-close').forEach((b) => b.click()));
    await new Promise((r) => setTimeout(r, 500));
    await page.evaluate(() => document.querySelector('[aria-label="本页操作说明"]')?.click());
    await new Promise((r) => setTimeout(r, 900));
    // 逐个弹窗找带步骤列表的那个，不能只看第一个
    return page.evaluate(() => [...document.querySelectorAll('.ant-modal-wrap')]
      .some((w) => w.style.display !== 'none' && w.querySelectorAll('ol li').length >= 2));
  });

  await interaction('重点工作：列表 / 看板互斥切换', async () => {
    await page.goto(`${BASE}/projects`, { waitUntil: 'networkidle2', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 1800));
    await page.evaluate(() => document.querySelectorAll('.ant-modal-close').forEach((b) => b.click()));
    const listOnly = await page.evaluate(() => !!document.querySelector('.dl') && !document.querySelector('.pk'));
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('.pfb-view button')].find((x) => x.innerText.includes('看板'));
      if (b) b.click();
    });
    await new Promise((r) => setTimeout(r, 900));
    const kanbanOnly = await page.evaluate(() => !!document.querySelector('.pk') && !document.querySelector('.dl'));
    return listOnly && kanbanOnly;   // 两态必须互斥，不能同时挂在 DOM 上
  });

  await interaction('重点工作：视角筛选生效且计数一致', async () => {
    await page.goto(`${BASE}/projects`, { waitUntil: 'networkidle2', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 1800));
    await page.evaluate(() => document.querySelectorAll('.ant-modal-close').forEach((b) => b.click()));
    return page.evaluate(() => {
      const lens = [...document.querySelectorAll('.pfb-lens')].find((x) => x.innerText.startsWith('完成'));
      if (!lens) return false;
      const want = parseInt(lens.querySelector('.pfb-count').innerText, 10);
      lens.click();
      return new Promise((resolve) => setTimeout(() => {
        const got = document.querySelectorAll('.dl-row').length;
        resolve(want === got);   // 标签上的数字必须等于筛出来的行数
      }, 700));
    });
  });

  await interaction('全部项目弹层 →（页头「···」）打开、选行、出口可用', async () => {
    await page.goto(`${BASE}/projects`, { waitUntil: 'networkidle2', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 1800));
    await page.evaluate(() => document.querySelectorAll('.ant-modal-close').forEach((b) => b.click()));
    await new Promise((r) => setTimeout(r, 400));
    // 2026-10 改版：「全部项目」从筛选行收进页头「···」
    await page.evaluate(() => document.querySelector('.page-header-actions .more-btn')?.click());
    await new Promise((r) => setTimeout(r, 500));
    await page.evaluate(() => [...document.querySelectorAll('.ant-dropdown-menu-item')].find((x) => /^全部项目/.test(x.innerText))?.click());
    await new Promise((r) => setTimeout(r, 1200));
    const opened = await page.evaluate(() => document.querySelectorAll('.ap-row').length > 0
      && !!document.querySelector('.ap-side-name'));
    if (!opened) return false;
    // 点第二行，右侧预览要跟着换
    const changed = await page.evaluate(() => {
      const before = document.querySelector('.ap-side-name')?.innerText;
      const rows = document.querySelectorAll('.ap-row');
      if (rows.length < 2) return true;   // 只有一个项目时不算失败
      rows[1].click();
      return new Promise((resolve) => setTimeout(() => {
        resolve(document.querySelector('.ap-side-name')?.innerText !== before);
      }, 500));
    });
    const hasExit = await page.evaluate(() => [...document.querySelectorAll('.ap-btn')]
      .some((b) => b.innerText.includes('完整详情')));
    await page.keyboard.press('Escape');
    return changed && hasExit;
  });

  await interaction('今日更新弹层：进度 / 状态 / 进展三项 + 更多折叠 + 单条只有「保存」+ 回执不露表名', async () => {
    await page.goto(`${BASE}/projects`, { waitUntil: 'networkidle2', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 1800));
    await page.evaluate(() => document.querySelectorAll('.ant-modal-close').forEach((b) => b.click()));
    await new Promise((r) => setTimeout(r, 400));
    const opened = await page.evaluate(() => {
      const b = document.querySelector('.dl-row .dl-upd');
      if (!b) return false;
      b.click();
      return true;
    });
    if (!opened) return false;
    await new Promise((r) => setTimeout(r, 1200));
    return page.evaluate(() => {
      const root = document.querySelector('.tu-modal');
      if (!root) return false;
      const slider = !!root.querySelector('.tu-pg .ant-slider') && !!root.querySelector('.tu-pg .ant-input-number');
      const statuses = [...root.querySelectorAll('.tu-st')].map((b) => b.innerText.trim());
      const note = !!root.querySelector('.tu-ta textarea') && /\[\d{2}\/\d{2}\]/.test(root.querySelector('.tu-dt')?.innerText || '');
      const folded = !!root.querySelector('.tu-more[aria-expanded="false"]') && !root.querySelector('.tu-more-body');
      const receipt = root.querySelector('.pm-foot-note')?.innerText || '';
      const noTables = !/projects|project_update_logs|audit_logs/.test(receipt) && receipt.includes('保存后进入本周周报');
      const buttons = [...root.querySelectorAll('.pm-foot button')].map((b) => b.innerText.trim());
      const single = buttons.includes('保存') && !buttons.some((t) => /下一条/.test(t));
      return slider && statuses.length === 6 && statuses.includes('阻塞中') && note && folded && noTables && single;
    });
  });

  await interaction('进度条轨道有实际宽度（防被 flex 压成 0）', async () => {
    // 这类缺陷肉眼容易漏：条整根消失时看起来只是"这行没有进度"，
    // 但实际是选择器把 flex: 0 0 auto 套到了轨道上。逐页量一遍真实宽度。
    const pages = [
      { url: '/kpis', sel: '.kt-rate-track' },
      { url: '/projects', sel: '.dl-track' },
      { url: '/', sel: '.mb-rate-track, .hero-cmp .mb-cmp-track' },
    ];
    for (const { url, sel } of pages) {
      // eslint-disable-next-line no-await-in-loop
      await page.goto(`${BASE}${url}`, { waitUntil: 'networkidle2', timeout: 25000 });
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 1800));
      // eslint-disable-next-line no-await-in-loop
      const w = await page.evaluate((q) => {
        const el = document.querySelector(q);
        return el ? Math.round(el.getBoundingClientRect().width) : -1;
      }, sel);
      if (w === -1) continue;          // 该页当前无数据，不算失败
      if (w < 40) {
        console.log(`      ${url} ${sel} 宽度只有 ${w}px`);
        return false;
      }
    }
    return true;
  });

  await interaction('主题三档循环 → 令牌与图表同步换色', async () => {
    // 选择器不能再写死 [aria-label="切换主题"]：v1.89.0 把按钮改成三档循环后
    // aria-label 变成「主题：浅色，点击切到深色」这类动态文案，旧选择器恒 null，
    // 这条验收从那次发版起就一直假失败（2026-09-02 第七轮审计 R-9）。
    // 按前缀匹配，同时把「三档循环回到原点」也一起验了。
    const clickTheme = () => page.evaluate(() => document.querySelector('button[aria-label^="主题："]')?.click());
    const readBg = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 1500));
    // 更新日志弹窗会盖住顶栏按钮，先清场
    await page.evaluate(() => document.querySelectorAll('.ant-modal-close').forEach((b) => b.click()));
    await new Promise((r) => setTimeout(r, 400));
    const seen = [];
    const start = await readBg();
    if (!start) return false;
    seen.push(start);
    for (let i = 0; i < 3; i += 1) {
      await clickTheme();
      await new Promise((r) => setTimeout(r, 450));
      seen.push(await readBg());
    }
    // 三档 light → dark → auto → light：至少出现过两种底色，且转一圈回到起点
    const distinct = new Set(seen);
    return distinct.size >= 2 && seen[seen.length - 1] === start;
  });

  await interaction('撤掉的四个入口 → 旧链接重定向而非 404（含 /performances 落到业绩页签）', async () => {
    const want = {
      '/settlement': '/monthly-tasks', '/risks': '/projects', '/action-items': '/projects',
      // 业务线业绩并入「指标与目标」页签后，老直链必须落在那个页签上，
      // 不能只跳到 /kpis 让用户以为业绩页没了。
      '/performances': '/kpis?tab=performance',
    };
    for (const [from, to] of Object.entries(want)) {
      await page.goto(`${BASE}${from}`, { waitUntil: 'networkidle2', timeout: 25000 });
      await new Promise((r) => setTimeout(r, 1200));
      const at = await page.evaluate(() => location.pathname + location.search);
      if (at !== to) return false;
    }
    return true;
  });

  await interaction('每页问号：悬停出预览、点开出完整说明', async () => {
    for (const r of ['/', '/projects', '/kpis', '/forecast', '/data-entry']) {
      await page.goto(`${BASE}${r}`, { waitUntil: 'networkidle2', timeout: 25000 });
      await new Promise((res) => setTimeout(res, 1800));
      // 前一条交互可能留着弹层，浮层会盖住问号让 hover 落空 —— 先清场。
      // 注意：只点 .ant-modal-close 不够，更新日志弹窗的关闭键是「稍后」按钮；
      // 而且弹层可能叠了好几层，要循环关到 .ant-modal-wrap 真正消失为止。
      for (let k = 0; k < 4; k++) {
        const left = await page.evaluate(() => {
          const wraps = [...document.querySelectorAll('.ant-modal-wrap')]
            .filter((w) => w.style.display !== 'none');
          wraps.forEach((w) => {
            const later = [...w.querySelectorAll('button')].find((x) => /稍后|知道了|关闭/.test(x.innerText));
            (later || w.querySelector('.ant-modal-close'))?.click();
          });
          return wraps.length;
        });
        if (!left) break;
        await page.keyboard.press('Escape');
        await new Promise((res) => setTimeout(res, 500));
      }
      await new Promise((res) => setTimeout(res, 400));
      const btn = await page.$('.ph-help-btn');
      if (!btn) return false;
      // 长跑里前序交互的浮层/轻提示偶尔抢焦点让第一次 hover 落空——这是探测抖动
      // 不是产品缺陷，允许原地重试一次；两次都不出预览才算失败。
      let steps = 0;
      for (let attempt = 0; attempt < 2 && !steps; attempt++) {
        await page.evaluate(() => window.scrollTo(0, 0));
        // 前序检查点完后光标可能恰好停在问号坐标上：新页面渲染后光标没动，
        // hover() 移到同一坐标不产生 mouseenter，Popover 永远不开。先挪开再悬停。
        await page.mouse.move(5, 5);
        await new Promise((res) => setTimeout(res, 150));
        await page.hover('.ph-help-btn').catch(() => {});
        await new Promise((res) => setTimeout(res, 1000));
        steps = await page.evaluate(() =>
          document.querySelectorAll('.ph-help-pop:not(.ant-popover-hidden) .ph-help li').length);
      }
      if (!steps) {
        const diag = await page.evaluate(() => {
          const b = document.querySelector('.ph-help-btn');
          if (!b) return { btn: false };
          const rect = b.getBoundingClientRect();
          const topEl = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return {
            btn: true,
            rect: [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)],
            covered_by: topEl ? `${topEl.tagName}.${topEl.className}`.slice(0, 60) : 'none',
            popovers: document.querySelectorAll('.ant-popover').length,
            hidden: document.querySelectorAll('.ant-popover-hidden').length,
          };
        });
        console.log(`      [help-dbg] ${r} 悬停无预览 ${JSON.stringify(diag)}`);
        return false;
      }
      // 点开必须给出比预览更全的说明
      await btn.click();
      await new Promise((res) => setTimeout(res, 900));
      const full = await page.evaluate(() => {
        const w = [...document.querySelectorAll('.ant-modal-wrap')].find((x) => x.style.display !== 'none');
        return w ? w.innerText.length : 0;
      });
      if (full < 80) { console.log(`      [help-dbg] ${r} 点开字数=${full}`); return false; }
      await page.keyboard.press('Escape');
      await new Promise((res) => setTimeout(res, 400));
    }
    return true;
  });

  await interaction('项目详情 → 风险与行动页签存在', async () => {
    await page.goto(`${BASE}/projects`, { waitUntil: 'networkidle2', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 1800));
    await page.evaluate(() => document.querySelectorAll('.ant-modal-close').forEach((b) => b.click()));
    await new Promise((r) => setTimeout(r, 400));
    const ok = await page.evaluate(() => { const r = document.querySelector('.dl-row'); if (!r) return false; r.click(); return true; });
    if (!ok) return false;
    await new Promise((r) => setTimeout(r, 1200));
    return page.evaluate(() => [...document.querySelectorAll('.panel-modal .ant-tabs-tab')]
      .some((t) => t.innerText.includes('风险与行动')));
  });

  await interaction('侧栏导航 → 路由切换且选中态跟随', async () => {
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 1200));
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('.navitem')].find((x) => x.innerText.includes('指标与目标'));
      if (b) b.click();
    });
    await new Promise((r) => setTimeout(r, 1600));
    return page.evaluate(() => location.pathname === '/kpis'
      && !!document.querySelector('.navitem-on')
      && document.querySelector('.navitem-on').innerText.includes('指标与目标'));
  });

  // 深色切换验收
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 25000 });
  await page.evaluate(() => { try { localStorage.setItem('leobms_theme', 'dark'); } catch (e) {} });
  await page.reload({ waitUntil: 'networkidle2' });
  await new Promise((r) => setTimeout(r, 600));
  const dark = await page.evaluate(() => ({
    theme: document.documentElement.getAttribute('data-theme'),
    bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  if (dark.theme !== 'dark') failures.push(`深色模式未生效（data-theme=${dark.theme}）`);
  if (dark.bg && dark.bg.toUpperCase() !== '#0D0E10') failures.push(`深色 --bg 应为 #0D0E10，实际 ${dark.bg}`);
  if (dark.overflow > 1) failures.push(`深色模式下横向溢出 ${dark.overflow}px`);
  console.log(`  ${failures.length ? '' : '✓'} 深色模式 theme=${dark.theme} --bg=${dark.bg} 溢出=${dark.overflow}px`);

  console.log('');
  if (allConsoleIssues.length) failures.push(`全流程控制台异常 ${allConsoleIssues.length} 条（包括交互阶段）`);
  if (blockedRequests.length) failures.push(`已阻断不允许的请求 ${blockedRequests.length} 次`);
  if (failures.length) {
    console.log(`❌ 验收未通过（${failures.length} 项）：`);
    failures.forEach((f) => console.log('   - ' + f));
    allConsoleIssues.slice(0, 10).forEach((m) => console.log('     · ' + m));
    process.exitCode = 1;
    return;
  }
  console.log('✅ 界面验收全部通过');
  } finally {
    if (browser) await browser.close();
  }
}

main().catch((e) => { console.error('验收脚本异常:', e.message); process.exitCode = 1; });
