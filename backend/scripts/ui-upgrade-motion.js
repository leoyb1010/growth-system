/** Isolated, non-writing UI adversarial checks. node scripts/ui-upgrade-motion.js */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { allowedReadOnlyRequest } = require('./lib/audit-browser-policy');

const WIDTHS = [320, 390, 834, 914, 1440, 1920, 2560];
const ROUTES = ['/', '/week', '/today', '/forecast', '/projects', '/kpis', '/monthly-tasks', '/achievements', '/weekly-reports', '/cps', '/aso', '/data-entry', '/departments', '/users', '/audit-logs', '/agent-admin'];
const TAB_CHAINS = {
  '/kpis': [['年度指标'], ['业务线业绩'], ['核心指标']],
  '/weekly-reports': [['历史周报']],
  '/cps': [['预测'], ['明细数据'], ['预警'], ['投流研究'], ['投流研究', '投流日表'], ['投流研究', '渠道记分卡'], ['投流研究', '续费概览'], ['投流研究', '客诉台账'], ['投流研究', '支付通道'], ['投流研究', '情报流'], ['字典管理']],
  '/aso': [['关键词明细'], ['关键词优化分析'], ['日报导入'], ['关键词覆盖'], ['关键词覆盖分析']],
  '/agent-admin': [['写入记录 / 回退'], ['Agent 绑定']],
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function validateOrigin(raw) {
  const url = new URL(raw);
  return url.protocol === 'http:' && !url.username && !url.password && ['localhost', '127.0.0.1'].includes(url.hostname) && ['3000', '58941'].includes(url.port);
}
function allowedRequest(raw, method) {
  // This existing POST accepts scenario factors and only calculates/reads; it never persists.
  return allowedReadOnlyRequest(raw, method);
}
function seconds(value) {
  return String(value).split(',').map(x => { const s = x.trim(); return parseFloat(s) * (s.endsWith('ms') ? 0.001 : 1); }).filter(Number.isFinite);
}
function reducedMotionFailures(records) {
  return records.filter(r => (r.animationName !== 'none' && seconds(r.animationDuration).some(n => n > 0.001)) || seconds(r.transitionDuration).some(n => n > 0.001));
}
// 受四档令牌约束的动画：refined* + 全站统一对话框动效（2026-09-23 v1.101.0 动效 v3）
const TOKEN_BOUND = (name) => String(name || '').startsWith('refined') || ['modalEmerge', 'modalRecede', 'modalSheetIn', 'modalSheetOut'].includes(name);
function refinedMotionFailures(records) {
  return records.filter(r => (r.element?.includes('ant-modal') && ['modalEnter', 'pm-in', 'refinedModalIn', 'refinedModalOut'].includes(r.animationName)) || (TOKEN_BOUND(r.animationName) && (
    seconds(r.animationDuration).some(n => ![0.12, 0.2, 0.32, 0.48].includes(n))
    || r.animationTimingFunction.replace(/\s/g, '') !== 'cubic-bezier(0.22,0.61,0.36,1)'
    || r.animationIterationCount !== '1'
  )));
}
function focusFailure(state) {
  if (!state || state.body) return 'focus escaped to document';
  if (!state.inDialog) return 'focus escaped dialog';
  // rc-dialog's two focus sentinels are deliberately invisible loop anchors.
  if (state.sentinel) return null;
  if (!state.visible || !state.onscreen) return 'focused control is invisible/offscreen';
  if (!state.standardHiddenInput && !state.ring) return 'focused control has no focus ring';
  return null;
}
function snapshotDOM() {
  const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[aria-hidden="true"]');
  const records = [];
  // 静态确认框 / toast 挂在 body 下，不在 .ui-refined 子树里：一并扫描（2026-09-23）
  for (const el of document.querySelectorAll('.ui-refined, .ui-refined *, .ant-modal-root, .ant-modal-root *')) {
    if (!visible(el)) continue;
    for (const pseudo of [null, '::before', '::after']) {
      const s = getComputedStyle(el, pseudo);
      if (pseudo && ['none', 'normal'].includes(s.content)) continue;
      records.push({ element: `${el.tagName}.${String(el.className).slice(0, 90)}${pseudo || ''}`, animationName: s.animationName, animationDuration: s.animationDuration, animationTimingFunction: s.animationTimingFunction, animationIterationCount: s.animationIterationCount, transitionDuration: s.transitionDuration });
    }
  }
  const width = document.documentElement.clientWidth;
  const overflow = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - width;
  const offenders = overflow > 1 ? [...document.querySelectorAll('main *, .topbar *')].filter(visible).filter(el => {
    const r = el.getBoundingClientRect();
    if (r.right <= width + 1 || r.width <= 0) return false;
    // A wide table/scroll container is legitimate; document overflow is not.
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(p).overflowX)) return false;
    }
    return true;
  }).slice(0, 8).map(el => `${el.tagName}.${String(el.className).slice(0, 90)}`) : [];
  const topbar = document.querySelector('.topbar');
  const stickyFilter = document.querySelector('.pfb');
  const overlap = topbar && stickyFilter ? Math.max(0, topbar.getBoundingClientRect().bottom - stickyFilter.getBoundingClientRect().top) : 0;
  const main = document.querySelector('main');
  const boundary = main?.getBoundingClientRect();
  const clippedControls = boundary ? [...main.querySelectorAll('button,input,textarea,select,[role="button"]')].filter(visible).filter(el => {
    if (el.closest('.ant-tabs-nav, .ant-select-selection-search') || el.tabIndex < 0) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || (r.left >= boundary.left - 1 && r.right <= boundary.right + 1)) return false;
    for (let p = el.parentElement; p && p !== main; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (['auto', 'scroll'].includes(s.overflowX) && p.scrollWidth > p.clientWidth) return false;
    }
    return true;
  }).slice(0, 8).map(el => `${el.tagName}.${String(el.className).slice(0, 80)}`) : [];
  const smallText = width <= 767 ? [...document.querySelectorAll('.ui-refined *')].filter(visible).filter(el => [...el.childNodes].some(node => node.nodeType === 3 && node.textContent.trim())).map(el => ({ element: `${el.tagName}.${String(el.className?.baseVal ?? el.className).slice(0, 90)}`, size: parseFloat(getComputedStyle(el).fontSize), text: el.textContent.trim().slice(0, 32) })).filter(row => row.size < 12.5) : [];
  const clippedLabels = [...document.querySelectorAll('.ui-refined .settle-lab, .ui-refined svg text.sparkline-value')].filter(visible).map(el => ({ element: `${el.tagName}.${String(el.className?.baseVal ?? el.className)}`, text: el.textContent.trim(), left: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right })).filter(row => row.left < -1 || row.right > width + 1);
  return { width, overflow, offenders, clippedControls, clippedLabels, smallText, records, theme: document.documentElement.dataset.theme, activePanes: document.querySelectorAll('.ant-tabs-tabpane-active').length, overlap };
}
function dialogFocusState() {
  const el = document.activeElement;
  const dialog = [...document.querySelectorAll('.ant-modal-wrap')].find(x => x.getClientRects().length && getComputedStyle(x).visibility !== 'hidden');
  if (!el || el === document.body) return { body: true };
  const r = el.getBoundingClientRect();
  const ring = node => { if (!node) return false; const s = getComputedStyle(node); return (parseFloat(s.outlineWidth) > 0 && s.outlineStyle !== 'none') || s.boxShadow !== 'none'; };
  return {
    element: `${el.tagName}.${String(el.className).slice(0, 100)}`,
    inDialog: !!dialog?.contains(el),
    // rc-dialog's start sentinel wraps the content (not 1px); its end sentinel is 0-sized.
    sentinel: el.tagName === 'DIV' && el.tabIndex === 0 && (
      (r.width <= 1 && r.height <= 1)
      || (el.parentElement?.matches('.ant-modal[role="dialog"]') && el.firstElementChild?.matches('.ant-modal-content'))
    ),
    visible: r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden',
    onscreen: r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight,
    standardHiddenInput: /ant-(segmented-item|radio|checkbox)-input/.test(String(el.className)),
    ring: ring(el) || ring(el.parentElement) || ring(el.parentElement?.parentElement),
  };
}

async function main() {
  require('dotenv').config({ path: '/private/tmp/growth-verify/verify.env', override: true });
  assert.equal(process.env.AUDIT_MODE, '1');
  assert.equal(process.env.DB_STORAGE, '/private/tmp/growth-verify/verify.sqlite');
  const puppeteer = require('puppeteer');
  const { automationLaunchOptions } = require('../src/utils/puppeteerRuntime');
  const { User, sequelize } = require('../src/models');
  const { generateToken } = require('../src/utils/jwt');
  const out = process.env.UI_MOTION_PROOF_DIR || '/private/tmp/growth-ui1950-proof/motion';
  const contrastOnly = process.argv.includes('--modal-contrast');
  const visualOnly = process.argv.includes('--visual-capture');
  const typographyOnly = process.argv.includes('--mobile-type');
  const settleOnly = process.argv.includes('--settle-labels');
  const filterOnly = process.argv.includes('--filter-indicator');
  const interactionOnly = process.argv.includes('--interactions') || contrastOnly || visualOnly || typographyOnly || settleOnly || filterOnly;
  const widths = interactionOnly ? [] : process.env.UI_MOTION_WIDTHS ? process.env.UI_MOTION_WIDTHS.split(',').map(Number) : WIDTHS;
  assert.ok((interactionOnly || widths.length) && widths.every(w => WIDTHS.includes(w)), 'only approved viewport widths');
  fs.mkdirSync(out, { recursive: true });
  const report = { startedAt: new Date().toISOString(), stage: filterOnly ? 'filter-indicator-geometry' : settleOnly ? 'settle-label-boundaries' : typographyOnly ? 'mobile-typography-only' : visualOnly ? 'visual-final-capture' : contrastOnly ? 'modal-contrast-only' : interactionOnly ? 'interactions-only' : 'viewports-and-interactions', widths, records: [], issues: [], console: [], blockedWrites: [], externalRequests: [] };
  let browser;
  const persist = () => fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  const stop = async () => { persist(); if (browser) await browser.close(); await sequelize.close(); };
  const signal = () => { stop().finally(() => process.exit(130)); };
  process.once('SIGINT', signal); process.once('SIGTERM', signal);
  try {
    const user = await User.findOne({ where: { username: 'yuanbo', status: 'active' } });
    assert.ok(user, 'isolated audit identity required');
    const token = generateToken({ id: user.id, username: user.username, role: user.role, dept_id: user.dept_id, token_version: user.token_version || 0 });
    browser = await puppeteer.launch(await automationLaunchOptions(puppeteer, { headless: 'new' }));
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    let context = '';
    page.on('pageerror', e => report.console.push({ context, kind: 'pageerror', message: e.message }));
    page.on('console', m => { if (['warn', 'warning', 'error'].includes(m.type())) report.console.push({ context, kind: m.type(), message: m.text() }); });
    await page.setRequestInterception(true);
    page.on('request', req => {
      if (/^(data|blob):/.test(req.url())) return req.continue();
      if (!validateOrigin(req.url())) {
        const url = new URL(req.url());
        report.externalRequests.push({ context, method: req.method(), url: url.origin + url.pathname });
        return req.abort('blockedbyclient');
      }
      if (!allowedRequest(req.url(), req.method())) {
        report.blockedWrites.push({ context, method: req.method(), path: new URL(req.url()).pathname });
        return req.abort('blockedbyclient');
      }
      return req.continue();
    });
    await page.evaluateOnNewDocument((t, u) => { localStorage.setItem('token', t); localStorage.setItem('user', JSON.stringify(u)); }, token, { id: user.id, username: user.username, name: user.name, role: user.role, dept_id: user.dept_id });
    const read = async name => {
      const state = await page.evaluate(snapshotDOM);
      const reduced = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
      const motion = reduced ? reducedMotionFailures(state.records) : refinedMotionFailures(state.records);
      const record = { name, context, width: state.width, theme: state.theme, overflow: state.overflow, offenders: state.offenders, clippedControls: state.clippedControls, clippedLabels: state.clippedLabels, smallText: state.smallText, reduced, motion: motion.slice(0, 12) };
      report.records.push(record);
      if (state.overflow > 1) report.issues.push({ context, name, reason: 'document-overflow', amount: state.overflow, offenders: state.offenders });
      if (state.clippedControls.length) report.issues.push({ context, name, reason: 'controls-clipped-by-page', controls: state.clippedControls });
      if (state.smallText.length) report.issues.push({ context, name, reason: 'mobile-text-below-12.5', examples: state.smallText });
      if (state.clippedLabels.length) report.issues.push({ context, name, reason: 'data-label-clipped', examples: state.clippedLabels });
      if (motion.length) report.issues.push({ context, name, reason: reduced ? 'reduced-motion-animation' : 'motion-token-contract', count: motion.length, examples: motion.slice(0, 8) });
      if (name === 'sticky-filter-scroll' && state.overlap > 1) report.issues.push({ context, name, reason: 'sticky-filter-hidden-by-topbar', overlap: state.overlap });
      if (state.overflow > 1 || state.clippedControls.length || state.clippedLabels.length || state.smallText.length || motion.length || (name === 'sticky-filter-scroll' && state.overlap > 1)) await page.screenshot({ path: path.join(out, `issue-${report.records.length}.png`) });
      persist(); return record;
    };
    const go = async route => {
      await page.goto(`http://localhost:3000${route}`, { waitUntil: 'networkidle2' });
      await sleep(450);
      // Dismiss only onboarding surfaces. No save, read-marking or data mutations.
      for (let i = 0; i < 3; i++) {
        const close = await page.$('.ant-modal-wrap:not([style*="display: none"]) .ant-modal-close');
        if (!close) break;
        if (await close.isVisible()) await close.click(); else break;
        await sleep(350);
      }
    };
    const tab = async label => {
      const handles = await page.$$('[role="tab"]');
      for (const handle of handles) if (await handle.isVisible() && await handle.evaluate((e, text) => e.textContent.trim() === text, label)) {
        await handle.scrollIntoView();
        if (await handle.isIntersectingViewport({ threshold: 0.5 })) { await handle.click(); return true; }
      }
      // Narrow-screen antd tabs expose clipped choices through the real overflow menu.
      for (const more of await page.$$('.ant-tabs-nav-more')) {
        if (!await more.isVisible() || !await more.isIntersectingViewport()) continue;
        await more.hover(); await sleep(150);
        for (const item of await page.$$('.ant-tabs-dropdown-menu-item')) if (await item.isVisible() && await item.evaluate((e, text) => e.textContent.trim() === text, label)) {
          await item.click(); return true;
        }
      }
      return false;
    };
    await go('/');
    if (filterOnly) {
      await page.evaluate(() => localStorage.setItem('leobms_theme', 'light'));
      const geometry = () => page.evaluate(() => {
        const indicators = [...document.querySelectorAll('.pfb-ind')];
        const selected = [...document.querySelectorAll('.pfb-lens[aria-selected="true"]')];
        return { indicators: indicators.length, selected: selected.length, delta: indicators.length === 1 && selected.length === 1 ? indicators[0].getBoundingClientRect().bottom - selected[0].getBoundingClientRect().bottom : null };
      });
      for (const width of [320, 390, 834, 1440]) {
        context = `filter-indicator/${width}`;
        await page.setViewport({ width, height: width < 500 ? 844 : 1080, deviceScaleFactor: 1 }); await go('/projects');
        if (width === 320) {
          const oldCss = await page.addStyleTag({ content: '.ui-refined .pfb-ind { top: auto !important; bottom: 0 !important; }' });
          const bad = await geometry();
          assert.ok(Math.abs(bad.delta) > 1, 'old bottom:0 must place mobile indicator under the wrong row');
          report.selfProof = { oldCss: bad }; await page.screenshot({ path: path.join(out, 'bad-bottom-indicator.png') });
          await oldCss.evaluate(el => el.remove());
        }
        for (let index = 0; index < 6; index++) {
          await page.click(`.pfb-lens:nth-of-type(${index + 1})`); await sleep(250);
          const measured = await geometry();
          assert.equal(measured.indicators, 1, 'one visual indicator'); assert.equal(measured.selected, 1, 'one selected view');
          if (Math.abs(measured.delta) > 1) report.issues.push({ context, index, reason: 'filter-indicator-wrong-row', measured });
          const record = await read(`lens-${index}`); record.indicator = measured; persist();
        }
        await page.click('.pfb-lens:first-of-type'); await sleep(250);
        await page.screenshot({ path: path.join(out, `fixed-${width}-projects.png`) });
        if (width === 390) await page.screenshot({ path: path.join(out, '../final-visuals/final-light-390-projects.png') });
      }
      report.finishedAt = new Date().toISOString(); persist();
      assert.equal(report.console.length, 0, 'filter indicator console');
      assert.equal(report.blockedWrites.length, 0, 'filter indicator attempted business write');
      assert.equal(report.issues.length, 0, 'filter indicator failures');
      return;
    }
    if (settleOnly) {
      await page.evaluate(() => localStorage.setItem('leobms_theme', 'light'));
      for (const width of [320, 390]) for (const route of ['/', '/forecast']) {
        context = `settle-labels/${width}${route}`;
        await page.setViewport({ width, height: 844, deviceScaleFactor: 1 }); await go(route); await sleep(700);
        const markers = () => page.$$eval('.settle-target,.settle-p50', es => es.map(e => ({ cls: e.className, left: e.style.left, x: e.getBoundingClientRect().x })));
        const before = await markers();
        if (width === 320 && route === '/') {
          const oldCss = await page.addStyleTag({ content: '.ui-refined .settle-lab[data-edge] { transform: translateX(-50%) !important; }' });
          const broken = await page.evaluate(snapshotDOM);
          assert.ok(broken.clippedLabels.length, 'old centered labels must make the boundary detector fail');
          report.selfProof = { oldCssClippedLabels: broken.clippedLabels };
          await page.screenshot({ path: path.join(out, 'bad-centered-labels.png') });
          await oldCss.evaluate(el => el.remove());
          assert.deepEqual(await markers(), before, 'label alignment must never move numeric target/p50 markers');
        }
        await read('settle-labels-fixed');
        await page.screenshot({ path: path.join(out, `fixed-${width}-${route === '/' ? 'dashboard' : 'forecast'}.png`) });
      }
      report.finishedAt = new Date().toISOString(); persist();
      assert.equal(report.console.length, 0, 'settle label console');
      assert.equal(report.blockedWrites.length, 0, 'settle label exercise attempted business write');
      assert.equal(report.issues.length, 0, 'settle label boundary failures');
      return;
    }
    if (typographyOnly) {
      await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
      await page.evaluate(() => localStorage.setItem('leobms_theme', 'light'));
      for (const route of ROUTES) {
        context = `mobile-type/390${route}`; await go(route); await read('page');
        for (const chain of TAB_CHAINS[route] || []) {
          for (const label of chain) { assert.ok(await tab(label)); await sleep(350); }
          await read(`tab:${chain.join('/')}`);
        }
      }
      await page.setViewport({ width: 320, height: 844, deviceScaleFactor: 1 });
      for (const route of ['/', '/week', '/cps']) {
        context = `mobile-type/320${route}`; await go(route);
        if (route === '/cps') { assert.ok(await tab('投流研究')); await sleep(400); }
        await read('narrow-font-geometry');
      }
      await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
      await go('/kpis'); await page.click('button[aria-label="打开导航"]'); await sleep(400);
      context = 'mobile-type/navigation'; await read('navigation');
      report.finishedAt = new Date().toISOString(); persist();
      assert.equal(report.console.length, 0, 'mobile typography console');
      assert.equal(report.blockedWrites.length, 0, 'mobile typography attempted business write');
      assert.equal(report.issues.length, 0, 'mobile typography failures');
      return;
    }
    if (visualOnly) {
      for (const [theme, width, route, key] of [
        ...[390, 1440].flatMap(width => [['light', width, '/', 'dashboard'], ['light', width, '/projects', 'projects'], ['light', width, '/cps', 'cps-edit']]),
        ['dark', 1440, '/', 'dashboard'],
      ]) {
        context = `visual-final/${theme}/${width}/${key}`;
        await page.evaluate(value => localStorage.setItem('leobms_theme', value), theme);
        await page.setViewport({ width, height: width === 390 ? 844 : 1080, deviceScaleFactor: 1 });
        await go(route);
        if (route === '/cps') { assert.ok(await tab('明细数据')); await sleep(400); await page.click('button[aria-label="编辑数据"]'); }
        await sleep(700);
        if (route === '/') assert.equal(await page.$$eval('main linearGradient', es => es.length), 0, 'approved dashboard has no SVG gradient');
        await read('visual-surface');
        await page.screenshot({ path: path.join(out, `final-${theme}-${width}-${key}.png`) });
      }
      report.finishedAt = new Date().toISOString(); persist();
      assert.equal(report.console.length, 0, 'visual capture console');
      assert.equal(report.blockedWrites.length, 0, 'visual capture attempted business write');
      assert.equal(report.issues.length, 0, 'visual capture failures');
      return;
    }
    if (contrastOnly) {
      const { contrast, required, COLLECT_FN } = require('./lib/contrast');
      assert.equal(contrast([0, 0, 0], [255, 255, 255]), 21, 'contrast detector self-check');
      const collectModals = COLLECT_FN.replace("document.querySelectorAll('body *')", "document.querySelectorAll('.ant-modal-wrap *')");
      assert.notEqual(collectModals, COLLECT_FN, 'modal contrast must be scoped to actual open surfaces');
      await page.setViewport({ width: 1440, height: 1080, deviceScaleFactor: 1 });
      for (const theme of ['light', 'dark']) {
        await page.evaluate(value => localStorage.setItem('leobms_theme', value), theme);
        for (const [route, key, tabName, selector, text] of [
          ['/cps', 'cps-edit', '明细数据', 'button[aria-label="编辑数据"]'],
          ['/projects', 'project-create', null, null, '新增项目'],
          ['/kpis', 'kpi-annual', '年度指标', null, '新增年度指标'],
          ['/kpis', 'notifications', null, 'button[aria-label="关注中心"]'],
        ]) {
          context = `modal-contrast/${theme}/${key}`; await go(route);
          if (tabName) { assert.ok(await tab(tabName)); await sleep(400); }
          if (selector) await page.click(selector);
          else {
            let found = false;
            for (const button of await page.$$('button')) if (await button.isVisible() && await button.evaluate((e, value) => e.textContent.replace(/\s/g, '') === value, text)) {
              await button.click(); found = true; break;
            }
            assert.ok(found, `${context}: trigger missing`);
          }
          await sleep(700);
          const rows = await page.evaluate(collectModals);
          assert.ok(rows.length > 0, `${context}: no modal text collected`);
          const bad = rows.map(row => ({ ...row, ratio: contrast(row.fg, row.bg), required: required(row.fs, row.fw) })).filter(row => row.ratio < row.required);
          report.records.push({ context, checked: rows.length, bad });
          if (bad.length) report.issues.push({ context, reason: 'modal-text-contrast', bad });
          await page.screenshot({ path: path.join(out, `contrast-${theme}-${key}.png`) });
          console.log(`${context} checked=${rows.length} bad=${bad.length}`); persist();
        }
      }
      report.finishedAt = new Date().toISOString(); persist();
      assert.equal(report.console.length, 0, 'modal contrast console');
      assert.equal(report.blockedWrites.length, 0, 'modal contrast attempted business write');
      assert.equal(report.issues.length, 0, 'modal contrast failures');
      return;
    }
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => localStorage.setItem('leobms_theme', value), theme);
      for (const width of widths) {
        await page.setViewport({ width, height: width < 500 ? 844 : 1080, deviceScaleFactor: 1 });
        // Every width is checked with reduced motion enabled; animation may not hide overflow.
        await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
        for (const route of ROUTES) {
          context = `${theme}/${width}${route}`;
          await go(route); await read('page');
          if (route === '/projects' && width === 1440) {
            await page.evaluate(() => window.scrollTo(0, 700)); await sleep(80);
            await read('sticky-filter-scroll'); await page.evaluate(() => window.scrollTo(0, 0));
          }
          if (width === 1440 || width === 390) {
            for (const chain of TAB_CHAINS[route] || []) {
              for (const label of chain) {
                const found = await tab(label);
                if (!found) {
                  await page.screenshot({ path: path.join(out, 'tab-target-failure.png') });
                  report.tabFailure = { context, label, tabs: await page.$$eval('[role="tab"],.ant-tabs-nav-more', es => es.map(e => ({ label: e.textContent.trim(), rect: e.getBoundingClientRect().toJSON() }))) };
                  persist();
                }
                assert.ok(found, `${context}: tab missing ${label}`); await sleep(350);
              }
              await sleep(300); await read(`tab:${chain.join('/')}`);
            }
          }
        }
        console.log(`motion/overflow ${theme} ${width}: ${report.records.length} states, ${report.issues.length} issues`);
      }
    }
    context = 'mobile-navigation/390';
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
    await go('/kpis'); await page.click('button[aria-label="打开导航"]'); await sleep(350);
    const navigation = await page.evaluate(() => {
      const nav = document.querySelector('.ant-drawer-open .siderail-drawer');
      return { found: !!nav, scoped: !!nav?.closest('.ui-refined'), smallTargets: nav ? [...nav.querySelectorAll('button')].filter(e => e.getBoundingClientRect().height < 44).length : 0 };
    });
    if (!navigation.found || !navigation.scoped || navigation.smallTargets) report.issues.push({ context, reason: 'mobile-nav-scope-or-touch-target', navigation });
    await read('mobile-navigation-open'); await page.keyboard.press('Escape'); await sleep(350);
    // Rapid theme + real tab controls exercise React reconciliation and final-state stability.
    await page.setViewport({ width: 1440, height: 1080, deviceScaleFactor: 1 });
    for (const reduce of [false, true]) {
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }]);
      context = `rapid/reduced=${reduce}`; await go('/kpis');
      const startingTheme = await page.$eval('html', e => e.dataset.theme);
      for (let i = 0; i < 12; i++) {
        await page.click('button[aria-label^="主题："]');
        assert.ok(await tab(i % 2 ? '核心指标' : '年度指标'), 'rapid tab target');
      }
      await sleep(550);
      assert.equal(await page.$eval('html', e => e.dataset.theme), startingTheme, '12 cycles must restore theme preference');
      assert.equal(await page.$$eval('.ant-tabs-tab-active', es => es.filter(e => e.getClientRects().length).length), 1, 'only one active KPI tab');
      await read('rapid-complete');
    }
    // Modal loops use an untouched empty create form. Nothing is submitted.
    for (const width of [390, 1440]) for (const reduce of [false, true]) {
      context = `modal/${width}/reduced=${reduce}`;
      await page.setViewport({ width, height: width === 390 ? 844 : 1080, deviceScaleFactor: 1 });
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }]);
      await go('/kpis');
      let opener;
      for (const button of await page.$$('button')) if (await button.isVisible() && await button.evaluate(e => e.textContent.replace(/\s/g, '') === '新增指标')) { opener = button; break; }
      assert.ok(opener, `${context}: KPI create trigger missing`);
      if (reduce) {
        await opener.scrollIntoView();
        const box = await opener.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
        const transform = await opener.evaluate(e => getComputedStyle(e).transform);
        if (!['none', 'matrix(1, 0, 0, 1, 0, 0)'].includes(transform)) report.issues.push({ context, reason: 'reduced-motion-active-transform', transform });
        await page.mouse.up(); await sleep(400); await page.keyboard.press('Escape'); await sleep(500);
      }
      for (let cycle = 0; cycle < 3; cycle++) {
        await opener.focus(); await page.keyboard.press('Enter');
        await page.waitForSelector('.ant-modal-wrap .ant-modal-content', { visible: true });
        await read(`modal-enter-${cycle}`); await sleep(400);
        const draft = `UI audit draft ${cycle}`;
        await page.locator('.ant-modal-wrap input[placeholder="如：GMV、净利润"]').fill(draft);
        await page.setViewport({ width: width + 20, height: width === 390 ? 844 : 1080, deviceScaleFactor: 1 });
        await page.setViewport({ width, height: width === 390 ? 844 : 1080, deviceScaleFactor: 1 });
        assert.equal(await page.$eval('.ant-modal-wrap input[placeholder="如：GMV、净利润"]', e => e.value), draft, 'resize must preserve unsaved form');
        await read(`modal-open-${cycle}`);
        for (let i = 0; i < 22; i++) {
          if (i < 18) await page.keyboard.press('Tab');
          else { await page.keyboard.down('Shift'); await page.keyboard.press('Tab'); await page.keyboard.up('Shift'); }
          const state = await page.evaluate(dialogFocusState); const reason = focusFailure(state);
          if (reason) report.issues.push({ context, reason, step: i, cycle, state });
        }
        await page.keyboard.press('Escape'); await sleep(500);
        const cleanup = await page.evaluate(() => ({ visibleDialogs: [...document.querySelectorAll('.ant-modal-wrap')].filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden').length, bodyOverflow: getComputedStyle(document.body).overflow }));
        const returned = await opener.evaluate(e => e === document.activeElement);
        if (cleanup.visibleDialogs || cleanup.bodyOverflow === 'hidden' || !returned) report.issues.push({ context, reason: 'modal-close-cleanup', cleanup, focusReturned: returned });
      }
      await page.screenshot({ path: path.join(out, `modal-cleanup-${width}-${reduce}.png`) });
    }
    await page.setViewport({ width: 1440, height: 1080, deviceScaleFactor: 1 });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => localStorage.setItem('leobms_theme', value), theme);
      for (const [route, key] of [['/', 'dashboard'], ['/projects', 'projects'], ['/cps', 'cps-edit']]) {
        context = `visual/${theme}/${key}`; await go(route);
        if (route === '/cps') {
          assert.ok(await tab('明细数据')); await sleep(450);
          await page.click('button[aria-label="编辑数据"]'); await sleep(450);
        }
        await page.screenshot({ path: path.join(out, `visual-${theme}-${key}.png`) });
      }
      await go('/kpis'); await page.click('button[aria-label="关注中心"]'); await sleep(500);
      context = `visual/${theme}/notifications`;
      await page.screenshot({ path: path.join(out, `visual-${theme}-notifications.png`) });
      await page.keyboard.press('Escape'); await sleep(350);
    }
    report.finishedAt = new Date().toISOString();
    persist();
    assert.equal(report.console.length, 0, `console issues: ${report.console.length}`);
    assert.equal(report.blockedWrites.length, 0, 'presentation exercise attempted a business write');
    assert.equal(report.issues.length, 0, `UI issues: ${report.issues.length}; see ${out}/report.json`);
    console.log(`PASS ${report.records.length} states; no console, overflow, reduced-motion or focus failures`);
  } finally {
    process.removeListener('SIGINT', signal); process.removeListener('SIGTERM', signal);
    await stop();
  }
}

module.exports = { WIDTHS, ROUTES, seconds, validateOrigin, allowedRequest, reducedMotionFailures, refinedMotionFailures, focusFailure, snapshotDOM, dialogFocusState };

async function authPages() {
  require('dotenv').config({ path: '/private/tmp/growth-verify/verify.env', override: true });
  assert.equal(process.env.AUDIT_MODE, '1'); assert.equal(process.env.DB_STORAGE, '/private/tmp/growth-verify/verify.sqlite');
  const puppeteer = require('puppeteer');
  const { automationLaunchOptions } = require('../src/utils/puppeteerRuntime');
  const { contrast, required, COLLECT_FN } = require('./lib/contrast');
  assert.equal(contrast([0, 0, 0], [255, 255, 255]), 21);
  const out = process.env.UI_MOTION_PROOF_DIR || '/private/tmp/growth-ui1950-proof/auth-final';
  fs.mkdirSync(out, { recursive: true });
  const report = { stage: 'unauthenticated-public-pages', records: [], issues: [], console: [], blockedWrites: [], startedAt: new Date().toISOString() };
  const persist = () => fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  let browser; let context = '';
  try {
    browser = await puppeteer.launch(await automationLaunchOptions(puppeteer, { headless: 'new' }));
    const page = await browser.newPage(); // Fresh profile: no account lookup, no injected login state.
    page.on('pageerror', e => report.console.push({ context, message: e.message }));
    page.on('console', m => { if (['warn', 'warning', 'error'].includes(m.type())) report.console.push({ context, message: m.text() }); });
    await page.setRequestInterception(true);
    page.on('request', req => {
      if (/^(data|blob):/.test(req.url())) return req.continue();
      if (!validateOrigin(req.url())) return req.abort('blockedbyclient');
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method()) || !allowedRequest(req.url(), req.method())) {
        report.blockedWrites.push({ context, method: req.method(), path: new URL(req.url()).pathname }); return req.abort('blockedbyclient');
      }
      return req.continue();
    });
    await page.goto('http://localhost:3000/login', { waitUntil: 'networkidle2' });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => localStorage.setItem('leobms_theme', value), theme);
      for (const width of [320, 390, 834, 1440]) for (const route of ['/login', '/register']) {
        context = `${theme}/${width}${route}`;
        await page.setViewport({ width, height: width < 500 ? 844 : 1080, deviceScaleFactor: 1 });
        await page.goto(`http://localhost:3000${route}`, { waitUntil: 'networkidle2' }); await sleep(350);
        assert.equal(new URL(page.url()).pathname, route, 'public route must render without login');
        const layout = await page.evaluate(snapshotDOM);
        const text = await page.evaluate(COLLECT_FN);
        const badContrast = text.map(row => ({ ...row, ratio: contrast(row.fg, row.bg), required: required(row.fs, row.fw) })).filter(row => row.ratio < row.required);
        const focus = [];
        for (let index = 0; index < 12; index++) {
          await page.keyboard.press('Tab');
          const state = await page.evaluate(() => {
            const e = document.activeElement;
            if (!e || e === document.body) return null;
            const r = e.getBoundingClientRect();
            const ring = node => { if (!node) return false; const s = getComputedStyle(node); return (parseFloat(s.outlineWidth) > 0 && s.outlineStyle !== 'none') || s.boxShadow !== 'none'; };
            return { element: `${e.tagName}.${String(e.className).slice(0, 100)}`, onscreen: r.width > 0 && r.height > 0 && r.left >= -1 && r.right <= innerWidth + 1 && r.bottom > 0 && r.top < innerHeight, ring: ring(e) || ring(e.parentElement) || ring(e.parentElement?.parentElement) };
          });
          if (state) focus.push(state);
        }
        const badFocus = focus.filter(row => !row.onscreen || !row.ring);
        assert.ok(focus.length > 0, `${context}: missing keyboard-accessible controls`);
        const record = { context, theme, width, route, overflow: layout.overflow, smallText: layout.smallText, contrastChecked: text.length, badContrast, focusChecked: focus.length, badFocus };
        report.records.push(record);
        if (layout.overflow > 1 || layout.smallText.length || badContrast.length || badFocus.length) report.issues.push(record);
        await page.screenshot({ path: path.join(out, `${theme}-${width}-${route.slice(1)}.png`) }); persist();
        console.log(`${context}: overflow=${layout.overflow} smallText=${layout.smallText.length} contrast=${badContrast.length}/${text.length} focus=${badFocus.length}/${focus.length}`);
      }
    }
    report.finishedAt = new Date().toISOString(); persist();
    assert.equal(report.console.length, 0, 'public page console');
    assert.equal(report.blockedWrites.length, 0, 'public page test attempted account action');
    assert.equal(report.issues.length, 0, 'public page visual/accessibility failures');
  } finally { persist(); if (browser) await browser.close(); }
}
if (require.main === module) (process.argv.includes('--auth-pages') ? authPages() : main()).catch(e => { console.error(e); process.exitCode = 1; });
