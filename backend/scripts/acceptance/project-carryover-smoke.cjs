// Synthetic-only quarter transition regression. Never accepts a server URL or DB.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const build = path.resolve(process.argv[2] || '/private/tmp/growth-quarter-preview-20261008');
assert.ok(fs.existsSync(path.join(build, 'index.html')), 'Build the isolated frontend first');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-quarter-smoke-'));
const evidence = path.join(root, 'audit-evidence/quarter-carryover');
fs.mkdirSync(evidence, { recursive: true });
const env = { PATH: process.env.PATH, HOME: process.env.HOME, TZ: 'Asia/Shanghai', NODE_ENV: 'test', AUDIT_MODE: '1',
  DB_DIALECT: 'sqlite', DB_STORAGE: path.join(work, 'synthetic.sqlite'), DOTENV_PATH: path.join(work, 'empty.env'),
  JWT_SECRET: 'synthetic-quarter-smoke-not-a-production-secret', FRONTEND_BUILD_PATH: build, BIND_HOST: '127.0.0.1' };
Object.assign(process.env, env);
const m = require('../../src/models');
const { periodAt } = require('../../src/utils/projectPeriod');
const now = new Date(); const current = periodAt(now);
const prior = periodAt(new Date(now.getFullYear(), (Number(current.quarter[1]) - 1) * 3 - 1, 15));
let server, browser, page;
const findings = [];
async function clickText(text, selector = 'button') {
  for (const el of await page.$$(selector)) {
    if (await el.evaluate((node, label) => node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0 && node.innerText.replace(/\s/g, '') === label, text.replace(/\s/g, ''))) { await el.click(); return; }
  }
  throw new Error(`Missing visible button ${text}`);
}
async function readDb(sql) {
  const db = new (require('sqlite3').Database)(env.DB_STORAGE, require('sqlite3').OPEN_READONLY);
  try { return await new Promise((resolve, reject) => db.all(sql, (e, rows) => e ? reject(e) : resolve(rows))); }
  finally { await new Promise(resolve => db.close(resolve)); }
}
async function main() {
  await m.sequelize.sync({ force: true });
  await m.Department.create({ id: 1, name: '合成季度验收部门' });
  await m.User.create({ id: 1, username: 'carry-smoke', name: '合成负责人', email: 'synthetic@example.invalid', role: 'admin', password_hash: await require('bcryptjs').hash('SyntheticCarry123', 10) });
  const base = { dept_id: 1, owner_user_id: 1, creator_id: 1, owner_name: '合成负责人', type: '其他', ...prior };
  await m.Project.create({ ...base, id: 1, name: '上季未结束项目-验收', status: '进行中', progress_pct: 30, weekly_progress: '原有历史进展必须保留' });
  await m.Project.create({ ...base, id: 2, name: '上季已完成-不应带入', status: '完成' });
  await m.sequelize.close();
  const reservation = net.createServer(); reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const log = fs.createWriteStream(path.join(evidence, 'browser-server.log'));
  server = spawn(process.execPath, ['src/app.js'], { cwd: path.join(root, 'backend'), env: { ...env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.pipe(log); server.stderr.pipe(log);
  for (let i = 0; ; i++) {
    if (server.exitCode !== null) throw new Error('Synthetic server exited');
    try { if ((await fetch(origin + '/health')).ok) break; } catch {}
    if (i > 100) throw new Error('Synthetic server health timeout');
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  const puppeteer = require('puppeteer');
  browser = await puppeteer.launch(await require('../../src/utils/puppeteerRuntime').automationLaunchOptions(puppeteer, { headless: true }));
  page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setRequestInterception(true);
  page.on('request', r => r.url().startsWith(origin + '/') || /^(data|blob):/.test(r.url()) ? r.continue() : r.abort());
  await page.setViewport({ width: 1440, height: 1000 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.goto(origin + '/login', { waitUntil: 'networkidle0' });
  await page.type('input[placeholder="请输入用户名"]', 'carry-smoke');
  await page.type('input[placeholder="请输入密码"]', 'SyntheticCarry123');
  await page.click('button[type=submit]');
  await page.waitForFunction(() => !location.pathname.includes('/login'));
  await page.goto(origin + '/projects', { waitUntil: 'networkidle0' });
  for (const modal of await page.$$('.ant-modal')) {
    if (await modal.evaluate(e => e.getBoundingClientRect().height > 0)) {
      const close = await modal.$('.ant-modal-close'); if (close) await close.click();
    }
  }
  await page.waitForFunction(() => document.querySelector('.dl-row')?.innerText.includes('上季未结束项目-验收'));
  assert.equal(await page.$eval('.dl', e => e.innerText.includes('上季已完成-不应带入')), false);
  assert.ok(await page.$eval('.dl', e => e.innerText.includes('承接自')));
  findings.push('prior open project appears under current quarter with origin label; prior completed absent');
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewport({ width, height: 950 });
    await page.screenshot({ path: path.join(evidence, `projects-carry-${width}.png`), fullPage: true });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
  }
  await page.setViewport({ width: 1440, height: 1000 });
  await page.focus('.dl-row'); await page.keyboard.press('Enter');
  await page.waitForSelector('.panel-modal', { visible: true });
  await clickText('编辑', '.panel-modal button');
  await page.waitForSelector('.ant-modal #goal', { visible: true });
  await page.type('.ant-modal #goal', '同一项目延续推进');
  await page.click('.ant-modal-footer .ant-btn-primary');
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('.ant-modal')).some(e => e.getBoundingClientRect().height > 0));
  await page.waitForFunction(() => document.querySelector('.dl-row')?.innerText.includes('上季未结束项目-验收'));
  assert.ok(await page.$eval('.app-page-header, .page-header, .app-page', (e, q) => e.innerText.includes(q), current.quarter));
  assert.equal((await readDb('SELECT count(*) AS n FROM projects'))[0].n, 2);
  const record = (await readDb('SELECT quarter,year,weekly_progress,goal FROM projects WHERE id=1'))[0];
  assert.equal(record.quarter, prior.quarter); assert.equal(record.year, prior.year);
  assert.equal(record.weekly_progress, '原有历史进展必须保留'); assert.equal(record.goal, '同一项目延续推进');
  findings.push('keyboard open → edit → save remains in current quarter, preserves identity and prior progress');
  await clickText('今日更新', '.dl-row button');
  await page.waitForSelector('.tu-status'); await clickText('完成', '.tu-status button');
  await clickText('保存并留痕', 'button.tu-btn');
  await page.waitForFunction(() => !document.querySelector('.tu-status'));
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector('.dl-row');
  assert.equal(await page.$$eval('.dl-row', rows => rows.length), 1);
  assert.ok(await page.$eval('.dl-row', e => e.innerText.includes('完成')));
  const achievements = await readDb('SELECT project_id,quarter,year FROM achievements');
  assert.equal(achievements.length, 1); assert.equal(achievements[0].project_id, 1);
  assert.equal(achievements[0].quarter, current.quarter); assert.equal(achievements[0].year, current.year);
  await page.screenshot({ path: path.join(evidence, 'projects-completed-in-current-quarter.png'), fullPage: true });
  findings.push('quick completion → reload stays in current quarter; one actual-period achievement; no project duplicate');
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(evidence, 'browser-results.json'), JSON.stringify({ synthetic: true, current, prior, viewports: [1440,1024,768,390,320], findings, pageErrors: errors }, null, 2));
  console.log('PASS: synthetic quarter carryover, edit, completion, identity, achievement and responsive checks');
}
main().catch(async e => { console.error(e); if (page) await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }).catch(() => {}); process.exitCode = 1; }).finally(async () => {
  if (browser) await browser.close();
  if (server && server.exitCode === null) { server.kill('SIGTERM'); await once(server, 'exit'); }
  await m.sequelize.close().catch(() => {});
  fs.rmSync(work, { recursive: true, force: true });
});
