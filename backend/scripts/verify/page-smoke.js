#!/usr/bin/env node
/**
 * 部署前页面冒烟（2026-09-23 v1.101.0）—— 由 ci-page-smoke.sh 调用，不要直接对着任何常驻实例跑
 * ------------------------------------------------------------------
 * v1.98.0 把主控台整页搞崩（hook 写在条件 return 之后）：单测、构建、接口 e2e 全过，用户一打开就白屏。
 * 这里对临时实例（新代码 + 新前端产物 + 生产库在线备份 + 随机 JWT 密钥 + AUDIT_MODE=1）
 * 用管理员身份真实打开主要页面，任何一页出现以下情况即判失败（退出码 1 → 部署中止，线上旧版不动）：
 *   · 脚本异常（pageerror）；
 *   · 落进错误边界（「页面出了点问题」/「页面文件没加载出来」）；
 *   · 被踢回登录页；主内容区空白。
 * 浏览器只放行 SMOKE_BASE 本身（其余请求一律拦截），绝不访问生产端口 58931。
 */
const path = require('path');

const envPath = process.env.DOTENV_PATH || '';
if (!/\/growth-smoke\.[^/]+\/smoke\.env$/.test(envPath)) throw new Error('page-smoke 只能对着 ci-page-smoke.sh 起的临时实例跑');
require('dotenv').config({ path: envPath, override: true });
if (process.env.AUDIT_MODE !== '1') throw new Error('临时实例必须 AUDIT_MODE=1');
if (!/\/growth-smoke\.[^/]+\/smoke\.sqlite$/.test(process.env.DB_STORAGE || '')) throw new Error('临时实例必须用临时库');
const BASE = process.env.SMOKE_BASE || '';
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(BASE) || /:58931$/.test(BASE)) throw new Error('SMOKE_BASE 必须是本机临时端口');

const puppeteer = require('puppeteer');
const { User, sequelize } = require(path.join(__dirname, '../../src/models'));
const { generateToken } = require(path.join(__dirname, '../../src/utils/jwt'));

const ROUTES = ['/', '/today', '/week', '/forecast', '/projects', '/kpis', '/monthly-tasks', '/achievements',
  '/weekly-reports', '/cps', '/aso', '/data-entry', '/users', '/audit-logs'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const admin = await User.findOne({ where: { role: 'admin', status: 'active' }, order: [['id', 'ASC']] });
  await sequelize.close();
  if (!admin) throw new Error('临时库里找不到可用的管理员账号');
  const token = generateToken({ id: admin.id, username: admin.username, role: admin.role, dept_id: admin.dept_id, token_version: admin.token_version || 0 });
  const user = JSON.stringify({ id: admin.id, username: admin.username, name: admin.name, role: admin.role, dept_id: admin.dept_id, cps_role: admin.cps_role, aso_role: admin.aso_role });

  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'] });
  const failures = [];
  try {
    for (const route of ROUTES) {
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(String(e && e.message || e).slice(0, 200)));
      await page.setViewport({ width: 1440, height: 900 });
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const u = req.url();
        if (u.startsWith(BASE + '/') || u === BASE || u.startsWith('data:') || u.startsWith('blob:')) return req.continue();
        return req.abort();
      });
      await page.evaluateOnNewDocument((tk, u) => { localStorage.setItem('token', tk); localStorage.setItem('user', u); }, token, user);
      try {
        await page.goto(BASE + route, { waitUntil: 'networkidle2', timeout: 30000 });
      } catch (e) {
        errors.push(`打开超时：${String(e.message || e).slice(0, 120)}`);
      }
      await sleep(1500);
      const st = await page.evaluate(() => ({
        path: location.pathname,
        boundary: /页面出了点问题|页面文件没加载出来/.test(document.body.innerText),
        main: ((document.querySelector('.app-main') || {}).innerText || '').trim().length,
      })).catch((e) => ({ path: '?', boundary: false, main: 0, evalError: String(e).slice(0, 120) }));
      const bad = [];
      if (errors.length) bad.push(`脚本异常 ${errors.join(' | ')}`);
      if (st.boundary) bad.push('落进错误边界');
      if (st.path === '/login') bad.push('被踢回登录页');
      else if (st.main < 10) bad.push('主内容区空白');
      if (st.evalError) bad.push(st.evalError);
      console.log(`  ${bad.length ? '✗' : '✓'} ${route}${bad.length ? '  ' + bad.join('；') : ''}`);
      if (bad.length) failures.push(route);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  if (failures.length) {
    console.error(`❌ 页面冒烟未通过：${failures.join(' ')}`);
    process.exit(1);
  }
  console.log(`✅ 页面冒烟通过（${ROUTES.length} 页）`);
})().catch((e) => { console.error('❌ 页面冒烟异常:', e.message); process.exit(1); });
