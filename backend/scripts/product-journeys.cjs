// Ordinary product journeys against audit-smoke.cjs's disposable local server.
// No production URL, external service, real account, or authorization probing.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const sqlite3 = require('sqlite3');

const visible = (element) => element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0;
async function clickText(page, text, selector = 'button, [role="menuitem"]') {
  await page.waitForFunction((query, label) => Array.from(document.querySelectorAll(query)).some(el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 && el.innerText.replace(/\s/g, '') === label.replace(/\s/g, '')), {}, selector, text);
  for (const element of await page.$$(selector)) {
    if (await element.evaluate((el, label) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 && el.innerText.replace(/\s/g, '') === label.replace(/\s/g, ''), text)) {
      await element.click(); return;
    }
  }
  throw new Error(`Visible control not found: ${text}`);
}
async function activeModal(page) {
  for (const modal of await page.$$('.ant-modal')) if (await modal.evaluate(visible)) return modal;
  throw new Error('No visible modal');
}
async function closeModal(page) {
  const modal = await activeModal(page);
  await (await modal.$('.ant-modal-close')).click();
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('.ant-modal')).some(el => el.getBoundingClientRect().height > 0));
}
async function waitModal(page) {
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.ant-modal')).some(el => el.getBoundingClientRect().height > 0));
}
async function fill(page, id, value) {
  const modal = await activeModal(page);
  const input = await modal.$(`#${id}`); assert.ok(input, `field ${id}`);
  await input.click({ clickCount: 3 }); await input.press('Backspace'); await input.type(String(value));
}
async function rowCount(database, table, field, value) {
  const db = new sqlite3.Database(database, sqlite3.OPEN_READONLY);
  try { return await new Promise((resolve, reject) => db.get(`SELECT count(*) AS n FROM ${table} WHERE ${field} = ?`, [value], (error, row) => error ? reject(error) : resolve(row.n))); }
  finally { await new Promise(resolve => db.close(resolve)); }
}
module.exports = async function productJourneys({ page, origin, viewport, evidence, findings, database }) {
  const motion = viewport.motion || 'reduced';
  const cases = [
    { route: '/projects', entry: '录入项目', title: '新增项目', table: 'projects', field: 'name', fields: { name: '普通项目闭环', owner_name: '合成负责人' }, selectType: true },
    { route: '/kpis', entry: '录入指标', title: '新增指标', table: 'kpis', field: 'indicator_name', fields: { indicator_name: '普通指标闭环', target: 100, actual: 25 } },
    { route: '/monthly-tasks', entry: '录入月度重点', title: '新增工作', table: 'monthly_tasks', field: 'task', fields: { owner_name: '合成负责人', category: '普通功能验证', task: '普通月度闭环' } },
    { route: '/achievements', entry: '录入季度成果', title: '新增成果', table: 'achievements', field: 'project_name', fields: { owner_name: '合成负责人', achievement_type: '流程验证', project_name: '普通成果闭环' } },
  ];
  // The top bar intentionally moves to the account menu on mobile. The desktop
  // journey tests the actual repeated deep-link dropdown that was defective.
  if (viewport.name !== 'desktop') return;
  const instantPosition = await page.evaluate(() => {
    const probe = document.createElement('div');
    Object.assign(probe.style, { position: 'absolute', top: '-10000px', left: '0', width: '10px', height: '10px' });
    document.body.append(probe);
    probe.getBoundingClientRect();
    probe.style.top = '0px';
    const result = { top: probe.getBoundingClientRect().top, duration: getComputedStyle(probe).transitionDuration };
    probe.remove();
    return result;
  });
  assert.equal(instantPosition.top, 0, 'reduced motion must preserve synchronous popup positioning');
  findings.push({ check: 'synchronous layout positioning', motion, ...instantPosition, pass: true });
  for (const item of cases) {
    await page.goto(origin + item.route, { waitUntil: 'networkidle0' });
    for (let round = 0; round < 3; round++) {
      // Ant Dropdown uses its default hover trigger, not click.
      await page.mouse.move(0, 0);
      await page.hover('button.topbar-cta');
      await page.waitForSelector('.ant-dropdown:not(.ant-dropdown-hidden)', { visible: true });
      // Ant reports visibility during its offscreen (-10000px) prepare phase.
      // Wait for an interactable viewport position before Locator can scroll it.
      await page.waitForFunction(() => Array.from(document.querySelectorAll('.ant-dropdown:not(.ant-dropdown-hidden)')).some(el => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth && !/-(prepare|active)/.test(el.className);
      }));
      fs.writeFileSync(path.join(evidence, `desktop-${motion}-menu-${item.table}-${round + 1}.json`), JSON.stringify(await page.evaluate(() => Array.from(document.querySelectorAll('.ant-dropdown')).map(el => ({ html: el.outerHTML, rect: el.getBoundingClientRect().toJSON(), display: getComputedStyle(el).display, visibility: getComputedStyle(el).visibility, pointerEvents: getComputedStyle(el).pointerEvents }))), null, 2));
      // Locator waits for stable geometry while Ant animates/positions the popup.
      await page.locator(`::-p-aria(${item.entry}[role="menuitem"])`).click();
      await waitModal(page);
      assert.ok((await (await activeModal(page)).evaluate(el => el.innerText)).includes(item.title));
      await page.waitForFunction(() => !new URLSearchParams(location.search).has('entry'));
      await page.screenshot({ path: path.join(evidence, `desktop-${motion}-entry-${item.table}-${round + 1}.png`), fullPage: true });
      if (round < 2) {
        await closeModal(page);
        findings.push({ check: 'same-page entry → Close → entry', route: item.route, round: round + 1, pass: true });
        continue;
      }
      // Empty submit must retain the dialog and show field validation.
      const modal = await activeModal(page);
      await (await modal.$('.ant-modal-footer .ant-btn-primary')).click();
      await page.waitForSelector('.ant-modal .ant-form-item-explain-error');
      const name = `${item.fields[item.field]}-${viewport.name}-${motion}`;
      for (const [id, value] of Object.entries(item.fields)) await fill(page, id, id === item.field ? name : value);
      if (item.selectType) {
        await (await modal.$('#type')).click();
        await page.waitForSelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden)');
        await page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option[title="其他"]').click();
      }
      const submissions = [];
      const onRequest = request => { if (request.method() === 'POST' && new URL(request.url()).pathname === `/api${item.route}`) submissions.push(request.url()); };
      page.on('request', onRequest);
      const submit = await modal.$('.ant-modal-footer .ant-btn-primary');
      await submit.click({ clickCount: 2 });
      await page.waitForFunction(() => !Array.from(document.querySelectorAll('.ant-modal')).some(el => el.getBoundingClientRect().height > 0));
      await page.waitForFunction(text => document.querySelector('.app-main')?.innerText.includes(text), {}, name);
      assert.equal(submissions.length, 1, `${item.route} duplicate submit`);
      assert.equal(await rowCount(database, item.table, item.field, name), 1, `${item.route} persisted once`);
      page.off('request', onRequest);
      await page.reload({ waitUntil: 'networkidle0' });
      await page.waitForFunction(text => document.querySelector('.app-main')?.innerText.includes(text), {}, name);
      await page.screenshot({ path: path.join(evidence, `desktop-${motion}-created-${item.table}.png`), fullPage: true });
      findings.push({ check: 'empty validation → UI create → real API → SQLite row → reload UI, duplicate click', route: item.route, persisted: 1, requests: submissions.length, pass: true });
    }
  }
};
