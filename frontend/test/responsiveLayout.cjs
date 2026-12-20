// 在能解析 Playwright 的本机运行 node test/responsiveLayout.cjs [前端构建目录]。
// 所有请求在 Chromium 内拦截，既不启动服务，也不依赖登录态或业务数据。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const dayjs = require('dayjs');

const root = path.resolve(process.argv[2] || path.join(__dirname, '../build'));
const origin = 'http://localhost:48711';
const user = { id: 1, role: 'super_admin', name: '合成管理员' };
const department = { id: 2, name: '增长组' };
const projects = ['持续投放', '海外业务 NorthAmericanDistributionChannel2026Preview'].map((name, i) => ({
  id: i + 1, name, status: '进行中', owner_name: user.name, owner_user_id: user.id,
  Department: department, dept_id: department.id, management_mode: i ? 'delivery' : 'continuous',
  updated_at: dayjs().subtract(1, 'day').hour(18).minute(35).toISOString(), days_since_update: 1,
  due_date: i ? dayjs().add(3, 'day').format('YYYY-MM-DD') : null,
  days_until_due: 3, progress_pct: 0, weekly_progress: '检查新增渠道转化与上周趋势',
}));
const totals = { actual_amount: 93802420, actual_count: 300010, new_refund: 15220 };
const trend = [12890, 0, -4100, 17210].map((amount, i) => ({
  date: '2025-01-0' + (i + 1), amount, new_sign: 32, renewal: 52, refund: 2,
  new_sign_amount: 3700, renewal_amount: 8200, count: 82,
}));
const data = {
  '/auth/me': user,
  '/me/notification-preference': { effective_email: 'local@example.invalid' },
  '/users/options': [user],
  '/departments': [department],
  '/projects': projects,
  '/dashboard': { has_period_data: true, kpi_cards: { total_gmv_actual: 10240, total_profit_actual: 0 } },
  '/dashboard/week-summary': { daily_updates: [] },
  '/dashboard/forecast': { indicators: [] },
  '/cps/dashboard': { daily: totals, quarterly: totals, yearly: totals, period: totals, trend },
  '/cps/sentinel': { date: '2025-01-04', no_data: true, blank_fields: [{ field: 'name' }] },
  '/cps/research/meta': { can_write: true, can_see_sensitive: true, channels: [], products: [], pay_channels: [] },
  '/cps/war-room': {
    brief: { brief_date: '2025-01-04', mode: 'ai', headline: '合成简报', body: '检查回传变化' },
    scenarios: [
      { ref: 'S0', label: '现状延续', target_month: '2025-05', base: 120000, value: 120000, delta: 0 },
      { ref: 'S1', label: '提高新签', target_month: '2025-05', base: 120000, value: 160000, delta: 40000 },
    ],
  },
  '/cps/war-room/scenario': { ok: true, target: { month: '2025-05', base: 120000, scenario: 190000, delta: 70000 } },
  '/cps/war-room/feed/parse': { mode: 'ai', draft: { title: '合成草稿' } },
};

async function check(browser, width, theme) {
  const label = width + 'px ' + theme;
  let states = 0;
  let dueSoon = false;
  let sentinelFailure = false;
  const height = width === 390 ? 844 : 900;
  const page = await browser.newPage({
    viewport: { width, height }, reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  try {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(6000);
    await page.addInitScript((theme) => {
      localStorage.setItem('token', 'local-layout-test');
      localStorage.setItem('leobms_theme', theme);
    }, theme);
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
        const endpoint = url.pathname.slice(4);
        if (endpoint === '/cps/sentinel' && sentinelFailure) {
          return route.fulfill({ json: { code: 1, message: '合成检测异常' } });
        }
        const payload = endpoint === '/projects' && !dueSoon && new URL(page.url()).pathname === '/week'
          ? projects.map((p) => ({ ...p, due_date: null })) : data[endpoint];
        return route.fulfill({ json: { code: 0, data: payload ?? [] } });
      }
      const file = route.request().isNavigationRequest() ? 'index.html' : url.pathname.slice(1);
      return route.fulfill({ path: path.join(root, file) });
    });
    async function fits(selector) {
      const nodes = page.locator(selector);
      const clipped = await nodes.evaluateAll((els) => els.filter((el) => el.clientWidth &&
        (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1))
        .map((el) => [el.className, el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]));
      assert.deepEqual(clipped, [], label + ' ' + selector + ' 截断或溢出');
    }
    async function visit(url, ready) {
      await page.goto(origin + url);
      await page.locator(ready).first().waitFor({ timeout: 8000 });
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
      await fits('.topbar, .topbar-right, .topbar-brand, .page-header-row');
      const layout = await page.evaluate(() => {
        const main = document.querySelector('.app-main');
        const header = document.querySelector('.page-header-block');
        return [
          document.documentElement.scrollWidth - innerWidth,
          main.scrollWidth - main.clientWidth,
          Math.round(header.getBoundingClientRect().left - main.getBoundingClientRect().left
            - parseFloat(getComputedStyle(main).paddingLeft)),
        ];
      });
      assert.deepEqual(layout, [0, 0, 0], label + ' ' + url + ' 页面、主栏溢出或页头偏移');
      states += 1;
    }

    await visit('/projects', '.dl-ops .dl-open');
    if (width >= 768) {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.locator('.ticker-item[aria-hidden="true"]').first().waitFor();
      const ticker = await page.locator('.ticker').evaluate(el => ({
        exposed: el.querySelectorAll('.ticker-item:not([aria-hidden="true"])').length,
        clipped: getComputedStyle(el).overflowX === 'hidden',
        clearOfControls: el.getBoundingClientRect().right <= document.querySelector('.topbar-right').getBoundingClientRect().left,
        headerOverflow: el.closest('header').scrollWidth - innerWidth,
      }));
      assert.deepEqual(ticker, { exposed: 2, clipped: true, clearOfControls: true, headerOverflow: 0 });
      if (width <= 1100) {
        const targets = await page.locator('.ticker-toggle, .topbar-cta').evaluateAll((els) =>
          els.map((el) => Math.min(el.offsetWidth, el.offsetHeight)));
        assert.ok(targets.length === 2 && Math.min(...targets) >= 40, label + ' 顶栏触点 ' + targets);
      }
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.locator('.ticker-item[aria-hidden="true"]').first().waitFor({ state: 'detached' });
    }
    const rows = await page.locator('.dl-proj .dl-row').evaluateAll(nodes =>
      nodes.map(row => row.scrollWidth - row.clientWidth));
    assert.deepEqual(rows, [0, 0], '持续运营与交付项目混排');
    await fits('.dl-proj .dl-open, .dl-proj .dl-fresh, .dl-proj .dl-due2, .dl-proj .dl-nm-sub');
    assert.match(await page.locator('.dl-ops .dl-due2').innerText(), /^到期 \d+\/\d+/);
    assert.ok((await page.locator('.dl-fresh > span').allTextContents()).every((v) => v.includes('昨天')));
    if (width < 992) {
      await page.getByRole('button', { name: '打开导航' }).click();
      const drawer = page.locator('.siderail-drawer');
      await drawer.waitFor();
      assert.ok(await page.locator('header > button:first-child[aria-label="打开导航"]').isVisible());
      assert.match(await drawer.locator('[aria-current="page"]').innerText(), /重点工作/);
      assert.match(await drawer.locator('.siderail-legend').innerText(), /达成.*增长[\s\S]*落后.*下滑/);
      const colors = await page.locator('.ui-nav-drawer').evaluate((el) =>
        ['.ant-drawer-content', '.ant-drawer-header', '.siderail-drawer', '.siderail-legend']
          .map((selector) => getComputedStyle(el.querySelector(selector)).backgroundColor));
      assert.equal(new Set(colors).size, 1, label + ' 抽屉四处底色不同 ' + colors);
      assert.notEqual(colors[0], 'rgba(0, 0, 0, 0)');
      assert.ok(await drawer.evaluate((el) => {
        const legend = el.querySelector('.siderail-legend');
        const body = el.closest('.ant-drawer-body');
        return Math.abs(legend.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom) <= 1;
      }), label + ' 抽屉高度断层');
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'hidden' });
      await page.keyboard.press('Meta+Backslash');
      await drawer.waitFor();
      await page.keyboard.press('Meta+Backslash');
      await drawer.waitFor({ state: 'hidden' });
      await page.keyboard.press('Meta+Backslash');
      await drawer.waitFor();
      await page.keyboard.press('Meta+k');
      const search = page.getByRole('combobox', { name: '搜索或命令' });
      await search.fill('经营预测');
      await page.locator('.cp-label').filter({ hasText: /^经营预测$/ }).first().waitFor();
      await search.press('Enter');
      await page.waitForURL('**/forecast');
      await drawer.waitFor({ state: 'hidden' });
      await page.locator('.ui-nav-drawer .ant-drawer-mask').waitFor({ state: 'hidden' });
      await page.goBack();
      await page.locator('.dl-ops .dl-open').first().waitFor();
    } else {
      assert.ok(await page.locator('.siderail:not(.siderail-drawer)').isVisible(), label + ' 桌面导航必须可见');
    }
    // 两种动态偏好分别走折叠过渡和即时展开路径。
    if (theme === 'dark') await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.getByRole('button', { name: /新增项目/ }).click();
    const editor = page.locator('.project-editor');
    await editor.waitFor();
    const basic = editor.locator('.ant-collapse-header').filter({ hasText: '基本' });
    await basic.click();
    await editor.locator('.ant-collapse-header').filter({ hasText: '闭环与同步' }).click();
    await editor.locator('.ant-collapse-item:first-child .ant-collapse-content').first().waitFor({ state: 'hidden' });
    assert.equal(await basic.getAttribute('aria-expanded'), 'false');
    await editor.locator('.ant-collapse-item:last-child .ant-collapse-content:not(.ant-motion-collapse)').first().waitFor();
    const body = editor.locator('.ant-modal-body');
    const before = await body.evaluate((el) => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
    assert.ok(before > 0, label + ' 收起基本后仍须实际滚动正文');
    const footer = await editor.locator('.ant-modal-footer').boundingBox();
    assert.ok(footer && footer.y >= 0 && footer.y + footer.height <= height, '滚到底后提交操作必须可见');
    await editor.locator('.ant-modal-footer .ant-btn-primary').click();
    const error = editor.locator('.ant-form-item-has-error').first();
    await error.waitFor();
    assert.equal(await basic.getAttribute('aria-expanded'), 'true');
    await editor.locator('.ant-collapse-item:first-child .ant-collapse-content:not(.ant-motion-collapse) .ant-form-item-has-error').first().waitFor();
    const checkErrorVisible = () => page.waitForFunction(() => {
      const formBody = document.querySelector('.project-editor .ant-modal-body');
      const item = formBody.querySelector('.ant-form-item-has-error');
      const box = formBody.getBoundingClientRect();
      const field = item.getBoundingClientRect();
      return field.height > 0 && field.top >= box.top && field.bottom <= box.bottom
        && field.top >= 0 && field.bottom <= innerHeight;
    }, null, { timeout: 3000 });
    await checkErrorVisible();
    assert.ok(await body.evaluate((el) => el.scrollTop) < before, label + ' 首个错误应滚回视口');
    await fits('.project-editor .ant-modal-header, .project-editor .ant-modal-footer');

    // 填齐基本信息，只留下折叠组内的嵌套目标值错误。
    await editor.locator('.ant-select:has(#type)').click();
    await page.locator('.ant-select-item-option').filter({ hasText: '新客拓展' }).click();
    await editor.locator('#name').fill('合成项目');
    const metric = editor.locator('#cycle_goal_metric_name');
    const target = editor.locator('#cycle_goal_target_value');
    await metric.fill('新增渠道');
    const progress = editor.locator('.ant-collapse-header').filter({ hasText: '进展' });
    await progress.click();
    await target.waitFor({ state: 'hidden' });
    assert.equal(await progress.getAttribute('aria-expanded'), 'false');
    await body.evaluate((el) => { el.scrollTop = 0; });
    await editor.locator('.ant-modal-footer .ant-btn-primary').click();
    await editor.locator('.ant-collapse-content:not(.ant-motion-collapse) #cycle_goal_target_value[aria-invalid="true"]').waitFor();
    assert.equal(await progress.getAttribute('aria-expanded'), 'true');
    await checkErrorVisible();
    assert.ok(await body.evaluate((el) => el.scrollTop > 0), label + ' 展开进展后应滚到周期目标');
    assert.deepEqual(await editor.locator('.ant-form-item-explain-error').allTextContents(), ['目标值须大于 0']);
    await target.fill('0');
    await target.press('Tab');
    assert.match(await target.inputValue(), /^0(?:\.0+)?$/);
    assert.equal(await target.getAttribute('aria-invalid'), 'true');
    await target.fill('32');
    await error.waitFor({ state: 'hidden' });
    await metric.fill('');
    await editor.getByText('请填写目标指标').waitFor();
    await target.fill('');
    await error.waitFor({ state: 'hidden' });
    await editor.locator('#name').fill('');
    await page.keyboard.press('Escape');
    await editor.waitFor({ state: 'hidden' });
    if (theme === 'dark') await page.emulateMedia({ reducedMotion: 'reduce' });

    await visit('/forecast', '.fc-param-btn');
    await page.locator('.fc-param-btn').click();
    assert.ok(await page.locator('#fc-factors .ant-segmented-item-label').evaluateAll(
      nodes => nodes.length === 3 && nodes.every(el => el.scrollWidth <= el.clientWidth + 1)
    ), '预测情景标签必须完整');
    await visit('/cps?tab=dashboard', '.fw-row');
    assert.ok(await page.locator('.fw, .fw-row, .mb-hint').evaluateAll(
      nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1)
    ), '固定窗口和退款说明不得裁切');
    await fits('.fw-head, .fw-row, .fw-v, .fw-k');
    assert.ok(await page.locator('.fw-v').evaluateAll((nodes) =>
      nodes.length === 9 && nodes.every((n) => getComputedStyle(n).whiteSpace === 'nowrap')));
    await visit('/week', '.week-split-solo');
    const spare = await page.locator('.week-split-solo').evaluate(el =>
      el.clientWidth - el.firstElementChild.getBoundingClientRect().width);
    assert.ok(spare < 1, '空侧栏不得预留宽度');
    dueSoon = true;
    await visit('/week', '.wk-due-row');
    assert.equal(await page.locator('.week-split aside .wk-open').count(), 0);
    assert.match(await page.locator('.week-split aside .sec-inline').innerText(), /其余待更新/);

    await visit('/data-entry', '.entry-doc .entry-form');
    await fits('.entry-layout, .entry-doc, .entry-nav, .entry-nav-h, .entry-form, .entry-mobile-nav');
    const kpiErrors = page.locator('#kpi .ant-form-item-explain-error');
    await page.locator('#kpi button[type=submit]').click();
    await kpiErrors.first().waitFor();
    const errBefore = await kpiErrors.allTextContents();
    assert.ok(errBefore.includes('请输入指标名称'));
    const switchEntry = async (title) => {
      if (width >= 768) {
        await page.locator('.entry-rail .entry-nav').filter({ hasText: title }).click();
      } else {
        await page.locator('.entry-mobile-nav .ant-select').click();
        await page.locator('.ant-select-item-option').filter({ hasText: title }).click();
      }
      await page.locator('.entry-doc-title').filter({ hasText: title }).waitFor();
    };
    if (width >= 768) {
      const rail = page.locator('.entry-rail');
      const rect = await rail.boundingBox();
      const doc = await page.locator('.entry-doc').boundingBox();
      assert.ok(width < 992 ? rect.y + rect.height <= doc.y : rect.x + rect.width <= doc.x, label + ' 录入导轨断点');
    }
    await switchEntry('重点工作');
    await fits('.entry-doc, .entry-doc-head, .entry-form, .entry-nav-h');
    assert.equal(await page.locator('#kpi').count(), 1, label + ' 离开页签不销毁表单');
    await switchEntry('核心指标');
    const errAfter = await kpiErrors.allTextContents();
    assert.deepEqual(errAfter, errBefore, label + ' 切换模块后校验错误必须原样保留');
    assert.equal(await page.locator('#kpi .ant-form-item-has-error:visible').count(), errBefore.length);

    // 足量已选渠道使手机正文真正超高，验证滚动边界而非只看 CSS 声明。
    const channels = Array.from({ length: 60 }, (_, i) => 1000 + i).join(',');
    await visit('/?mode=year&year=2025' + (width === 390 ? '&channel_ids=' + channels : ''), '.mh-days .mh-day');
    assert.equal(await page.locator('.mh-home .page-header-actions > *').count(), 1);
    if (width === 390) {
      assert.ok(await page.locator('.page-subtitle').evaluate((el) =>
        el.clientWidth >= el.closest('.page-header-row').clientWidth - 1), '副标题独占下一行');
    }
    await page.locator(width <= 900 ? '.mh-mobile-period' : '#home-cps-filter').click();
    const filters = page.locator('.mh-filter-modal .ant-modal');
    await filters.waitFor();
    assert.equal(await filters.locator('.ant-modal-title').innerText(), width <= 900 ? '周期与 CPS 筛选' : 'CPS 筛选');
    assert.equal(await filters.locator('.mh-filter-period').count(), width <= 900 ? 1 : 0);
    if (width === 390) {
      const sheet = await filters.evaluate((modal) => {
        const wrap = modal.closest('.ant-modal-wrap');
        const content = modal.querySelector('.ant-modal-content');
        const body = modal.querySelector('.ant-modal-body');
        const footer = modal.querySelector('.ant-modal-footer');
        const bottom = (el) => el.getBoundingClientRect().bottom;
        const footerBottom = bottom(footer);
        body.scrollTop = body.scrollHeight;
        return {
          pinned: [modal, content].every((el) => Math.abs(bottom(el) - innerHeight) <= 1),
          bounded: content.offsetHeight <= innerHeight * 0.9 + 1,
          singleScroll: getComputedStyle(content).overflowY === 'hidden'
            && [wrap, modal, content].every((el) => el.scrollHeight <= el.clientHeight + 1)
            && getComputedStyle(body).overflowY === 'auto' && body.scrollTop > 0,
          fixedFooter: bottom(footer) === footerBottom && footerBottom <= innerHeight
            && bottom(body) <= footer.getBoundingClientRect().top,
        };
      });
      assert.deepEqual(sheet, { pinned: true, bounded: true, singleScroll: true, fixedFooter: true }, label + ' 首页筛选贴底且仅正文滚动');
    }
    const previousQuery = new URL(page.url()).search;
    await filters.locator('.ant-modal-footer .ant-btn-primary').click();
    await filters.waitFor({ state: 'hidden' });
    if (width > 900) assert.equal(new URL(page.url()).search, previousQuery, label + ' 桌面筛选应保留原始周期参数');
    await page.locator('.mh-heat-mode').getByText('日环比').click();
    const zero = page.locator('.mh-days .zero.heat-down-5');
    assert.ok(await zero.evaluate((el) => el.offsetWidth === 10 && getComputedStyle(el).borderColor === 'rgba(0, 0, 0, 0)'));
    const chart = page.locator('.mh-trend svg').first();
    await chart.scrollIntoViewIfNeeded();
    await page.locator('.mh-heat-scroll').evaluate((el) => { el.scrollLeft = el.scrollWidth; });
    const top = await page.evaluate(() => [scrollY, document.querySelector('.app-main').scrollTop]);
    await chart.click({ position: { x: 1, y: 20 } });
    const selected = page.locator('.mh-days .mh-day.is-selected');
    await selected.waitFor();
    assert.ok(await selected.evaluate((el) => {
      const box = el.closest('.mh-heat-scroll').getBoundingClientRect();
      const cell = el.getBoundingClientRect();
      return cell.left >= box.left + 5.5 && cell.right <= box.right - 5.5 && getComputedStyle(el).transform === 'none'
        && getComputedStyle(el, '::after').opacity === '1';
    }), label + ' 受控日期可见且减弱动效保留外框');
    assert.deepEqual(await page.evaluate(() => [scrollY, document.querySelector('.app-main').scrollTop]), top);

    await visit('/cps?tab=research', '.research-tabs .ant-alert-warning');
    const checkAlert = async (kind, edge, icon) => {
      const alert = page.locator('.research-tabs .ant-alert-' + kind);
      assert.ok(await alert.evaluate((el, [edge, icon]) => {
        const style = getComputedStyle(el);
        const token = (name) => {
          const hex = style.getPropertyValue('--' + name).trim();
          return 'rgb(' + [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ') + ')';
        };
        return style.backgroundColor === token('panel') && style.borderLeftWidth === '3px'
          && style.borderLeftColor === token(edge) && getComputedStyle(el.querySelector('.ant-alert-icon')).color === token(icon);
      }, [edge, icon]), label + ' ' + kind + ' 风险语义');
    };
    await checkAlert('warning', 'downSoft', 'downSoftText');
    sentinelFailure = true;
    await page.getByRole('button', { name: '重新检测' }).click();
    await checkAlert('error', 'down', 'down');
    await page.locator('.research-tabs [role=tab]').filter({ hasText: '客诉台账' }).press('Enter');
    await page.getByRole('button', { name: '新增客诉台账' }).click();
    const complaint = page.getByRole('dialog', { name: '新增客诉台账' });
    assert.ok(await complaint.evaluate((el) => {
      const body = el.querySelector('.ant-modal-body');
      body.scrollTop = body.scrollHeight;
      const footer = el.querySelector('.ant-modal-footer').getBoundingClientRect();
      return body.scrollTop > 0 && body.getBoundingClientRect().bottom <= footer.top && footer.bottom <= innerHeight;
    }), label + ' 普通长表单的操作区必须固定可见');
    await page.keyboard.press('Escape');
    await complaint.waitFor({ state: 'hidden' });

    if (width === 390 && theme === 'dark') await page.emulateMedia({ reducedMotion: 'no-preference' });
    await visit('/cps?tab=warroom', '.wr-entry');
    assert.equal(await page.locator('.wr-entry').count(), 4);
    assert.equal(await page.locator('.wr-scenario-metrics .value-commit').count(), 0, label + ' 首帧不闪烁');
    await fits('.wr-entry, .wr-entry-head, .wr-scenario-metrics');
    await page.getByRole('button', { name: '提高新签' }).click();
    const value = page.locator('.wr-scenario-primary');
    const previous = await value.innerText();
    await page.getByRole('button', { name: '自定义日均新签' }).click();
    assert.equal(await value.innerText(), previous);
    assert.deepEqual(await page.locator('.wr-scenario-metrics').evaluate((el) => [
      getComputedStyle(el).opacity, getComputedStyle(el.querySelector('.wr-scenario-primary')).opacity,
      el.getAnimations({ subtree: true }).length,
    ]), ['0.45', '1', 0], label + ' 等待时不得叠加数值交接动画');
    await page.locator('[data-testid="wr-scenario-result"][aria-busy="false"]').waitFor();
    assert.equal(await value.innerText(), '19.0 万元');
    await page.getByLabel('投喂文字').fill('合成投喂材料');
    await page.getByRole('button', { name: '交给 AI 整理' }).click();
    await page.locator('.wr-feed-draft').waitFor();
    await fits('.wr-feed-draft, .wr-scenario-metrics');
    assert.deepEqual(errors, []);
    console.log(label + ' PASS · ' + states + ' states · 0 overflow · 0 clipped');
    return states;
  } finally {
    await page.close();
  }
}

async function run() {
  const browser = await chromium.launch();
  try {
    let total = 0;
    for (const width of [390, 820, 992, 1024, 1280, 1440]) {
      for (const theme of ['light', 'dark']) total += await check(browser, width, theme);
    }
    console.log('PASS · ' + total + ' states · 0 overflow · 0 clipped');
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
