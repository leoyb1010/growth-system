// Isolated real HTTP/browser test. Never accepts a production URL or existing database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const net = require('node:net');
const { once } = require('node:events');
const root = path.resolve(__dirname, '../..');
const evidence = path.join(root, 'audit-evidence/ci');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-audit-smoke-'));
fs.mkdirSync(evidence, { recursive: true });
const publicDir = path.join(work, 'public');
fs.cpSync(path.join(root, 'frontend/build'), publicDir, { recursive: true });
const baseEnv = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', AUDIT_MODE: '1',
  FRONTEND_BUILD_PATH: publicDir, DB_DIALECT: 'sqlite', DB_STORAGE: path.join(work, 'synthetic.sqlite'), DOTENV_PATH: path.join(work, 'empty.env'),
  JWT_SECRET: 'synthetic-test-signing-secret-never-use-in-production', BIND_HOST: '127.0.0.1' };
Object.assign(process.env, baseEnv);
const m = require('../src/models');
let server, browser;
const findings = [];

async function main() {
  await m.sequelize.sync({ force: true });
  const bcrypt = require('bcryptjs');
  await m.Department.create({ id: 1, name: '合成测试部门' });
  const hash = await bcrypt.hash('SyntheticAudit123', 10);
  await m.User.create({ id: 1, username: 'audit-admin', name: '合成测试管理员', role: 'admin', password_hash: hash });
  const now = new Date(); const year = now.getFullYear(); const quarter = `Q${Math.floor(now.getMonth() / 3) + 1}`;
  await m.Project.create({ dept_id: 1, name: '合成项目：审计回归', type: '测试', owner_name: '合成测试管理员', owner_user_id: 1, creator_id: 1, quarter, year, status: '进行中', progress_pct: 25 });
  await m.Kpi.create({ dept_id: 1, indicator_name: 'GMV', quarter, year, target: 100, actual: 25 });
  await m.sequelize.close();
  const reservation = net.createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const port = reservation.address().port; await new Promise(r => reservation.close(r));
  const origin = `http://127.0.0.1:${port}`;
  const log = fs.createWriteStream(path.join(evidence, 'server.log'));
  server = spawn(process.execPath, ['src/app.js'], { cwd: path.join(root, 'backend'), env: { ...baseEnv, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.pipe(log); server.stderr.pipe(log);
  for (let i = 0; ; i++) {
    if (server.exitCode !== null) throw new Error('Isolated server exited during startup');
    try { const r = await fetch(`${origin}/health`); if (r.ok) break; } catch {}
    if (i > 120) throw new Error('Isolated server did not become healthy');
    await new Promise(r => setTimeout(r, 250));
  }
  const anonymous = await fetch(`${origin}/api/projects`); assert.equal(anonymous.status, 401);
  const badJson = await fetch(`${origin}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
  assert.equal(badJson.status, 400);
  findings.push({ check: 'malformed JSON response', status: badJson.status });
  const oversized = await fetch(`${origin}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: 'x'.repeat(2 * 1024 * 1024) }) });
  assert.equal(oversized.status, 413);
  const index = path.join(publicDir, 'index.html'); const html = fs.readFileSync(index);
  fs.unlinkSync(index); await new Promise(r => setTimeout(r, 10100));
  const missing = await fetch(`${origin}/health`); assert.equal(missing.status, 503);
  assert.equal((await missing.json()).data.frontend_ready, false);
  fs.writeFileSync(index, html); await new Promise(r => setTimeout(r, 10100));
  assert.equal((await fetch(`${origin}/health`)).status, 200);
  findings.push({ check: 'frontend removal and restoration readiness', pass: true });
  if (process.argv.includes('--http-only')) {
    fs.writeFileSync(path.join(evidence, 'http-results.json'), JSON.stringify({ synthetic: true, findings }, null, 2));
    console.log('PASS: real isolated HTTP auth, parser limits, readiness removal/recovery');
    return;
  }
  const puppeteer = require('puppeteer');
  browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  for (const viewport of [{ name: 'desktop', width: 1440, height: 1000 }, { name: 'mobile', width: 390, height: 844 }]) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport(viewport);
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', request => {
      const url = request.url();
      if (url.startsWith(origin + '/') || /^(data|blob):/.test(url)) request.continue();
      else request.abort();
    });
    await page.goto(`${origin}/login`, { waitUntil: 'networkidle0' });
    await page.screenshot({ path: path.join(evidence, `${viewport.name}-01-login.png`), fullPage: true });
    await page.type('input[placeholder="请输入用户名"]', 'audit-admin');
    await page.type('input[placeholder="请输入密码"]', 'SyntheticAudit123');
    await page.click('button[type="submit"]');
    await page.waitForFunction(() => !location.pathname.includes('/login'), { timeout: 15000 });
    for (const [i, route] of ['/', '/today', '/week', '/kpis', '/projects', '/monthly-tasks', '/achievements', '/data-entry', '/weekly-reports', '/forecast', '/users', '/departments', '/audit-logs', '/agent-admin', '/cps', '/aso'].entries()) {
      await page.goto(origin + route, { waitUntil: 'networkidle0' });
      await page.waitForSelector('.app-main', { timeout: 10000 });
      // Startup dialogs are real flows: close them, then prove session dismissal survives reload.
      const dialogs = await page.$$('.ant-modal');
      for (const dialog of dialogs) {
        const kind = await dialog.evaluate(el => el.getBoundingClientRect().height > 0 ? (el.innerText.includes('更新日志') ? 'release' : el.innerText.includes('设置通知邮箱') ? 'onboarding' : '') : '');
        if (!kind) continue;
        await page.screenshot({ path: path.join(evidence, `${viewport.name}-${kind}-dialog.png`), fullPage: true });
        const close = await dialog.$('.ant-modal-close'); assert.ok(close, `${kind} has a close control`);
        await close.click();
        await page.waitForFunction(() => !Array.from(document.querySelectorAll('.ant-modal')).some(el => el.getBoundingClientRect().height > 0));
        findings.push({ viewport: viewport.name, check: `${kind} Close`, pass: true });
        if (kind === 'onboarding') {
          await page.reload({ waitUntil: 'networkidle0' });
          assert.equal(await page.$$eval('.ant-modal', els => els.some(el => el.innerText.includes('设置通知邮箱') && el.getBoundingClientRect().height > 0)), false, 'Close must snooze onboarding across reload');
        }
      }
      await page.screenshot({ path: path.join(evidence, `${viewport.name}-${String(i + 2).padStart(2, '0')}-${route.replaceAll('/', '') || 'dashboard'}.png`), fullPage: true });
      const state = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth, title: document.title, text: document.body.innerText.slice(0, 250) }));
      assert.ok(state.scroll <= state.width + 2, `${viewport.name} ${route}: horizontal overflow ${state.scroll}/${state.width}`);
      assert.ok(!/页面出错|页面加载失败/.test(state.text), `${route}: error boundary rendered`);
      findings.push({ viewport: viewport.name, route, ...state, controls: await page.$$eval('.app-main button, .app-main a, .app-main [role=tab]', els => els.filter(el => el.getBoundingClientRect().width > 0).map(el => ({ text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim(), role: el.getAttribute('role') || el.tagName.toLowerCase(), disabled: Boolean(el.disabled) }))) });
      // Synthetic-only compact evidence can be inspected even when artifact ZIP download is unavailable.
      if (process.env.CI && ((viewport.name === 'desktop' && route === '/') || (viewport.name === 'mobile' && route === '/data-entry'))) {
        const image = await page.screenshot({ type: 'jpeg', quality: 55 });
        console.log(`GROWTH_SCREENSHOT ${viewport.name} ${Buffer.from(image).toString('base64')}`);
      }
      if (route === '/data-entry' && viewport.name === 'mobile') {
        const controls = await page.$$eval('.entry-form input.ant-input, .entry-form .ant-input-number-input, .entry-form .ant-picker input', els => els.filter(e => e.getBoundingClientRect().width > 10).map(e => ({ height: (e.closest('.ant-input-number, .ant-picker, .ant-input-affix-wrapper') || e).getBoundingClientRect().height, font: parseFloat(getComputedStyle(e).fontSize) })));
        assert.ok(controls.length > 0);
        assert.ok(controls.every(control => control.height >= 44 && control.font >= 16), JSON.stringify(controls));
        findings.push({ check: 'mobile entry controls', controls });
        await page.click('.entry-form button[type="submit"]');
        await page.waitForSelector('.ant-form-item-explain-error');
        findings.push({ check: 'mobile empty form validation', pass: true });
      }
    }
    await page.goto(`${origin}/projects`, { waitUntil: 'networkidle0' });
    await page.goBack({ waitUntil: 'networkidle0' }); assert.equal(new URL(page.url()).pathname, '/aso');
    await page.goForward({ waitUntil: 'networkidle0' }); assert.equal(new URL(page.url()).pathname, '/projects');
    findings.push({ viewport: viewport.name, check: 'Back/Forward restored routes', pass: true });
    await require('./product-journeys.cjs')({ page, origin, viewport, evidence, findings, database: baseEnv.DB_STORAGE }).catch(async error => {
      await page.screenshot({ path: path.join(evidence, `${viewport.name}-journey-failure.png`), fullPage: true });
      console.error('PRODUCT_JOURNEY_STATE', await page.evaluate(() => document.body.innerText));
      fs.writeFileSync(path.join(evidence, `${viewport.name}-failure-dom.json`), JSON.stringify(await page.evaluate(() => ({ url: location.href, viewport: { width: innerWidth, height: innerHeight, scrollY }, reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches, hovered: Array.from(document.querySelectorAll(':hover')).map(el => el.tagName + '.' + el.className), popups: Array.from(document.querySelectorAll('.ant-dropdown')).map(el => ({ html: el.outerHTML, rect: el.getBoundingClientRect().toJSON(), computed: {display: getComputedStyle(el).display,visibility:getComputedStyle(el).visibility,opacity:getComputedStyle(el).opacity,transform:getComputedStyle(el).transform,position:getComputedStyle(el).position} })) })), null, 2));
      throw error;
    });
    if (viewport.name === 'desktop') {
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
      await require('./product-journeys.cjs')({ page, origin, viewport: { ...viewport, motion: 'normal' }, evidence, findings, database: baseEnv.DB_STORAGE });
    }
    assert.deepEqual(errors, [], 'No uncaught browser exceptions');
    await context.close();
  }
  fs.writeFileSync(path.join(evidence, 'results.json'), JSON.stringify({ synthetic: true, findings }, null, 2));
  console.log('GROWTH_UI_RESULTS ' + JSON.stringify(findings));
  console.log('PASS: isolated HTTP boundary and desktop/mobile page smoke');
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  if (browser) await browser.close();
  if (server && server.exitCode === null) { server.kill('SIGTERM'); await once(server, 'exit'); }
  await m.sequelize.close().catch(() => {});
  fs.rmSync(work, { recursive: true, force: true });
});
