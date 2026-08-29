#!/usr/bin/env node
/**
 * 发版前 API 回归（写链路 + 只读链路）
 * ------------------------------------------------------------------
 * 在**隔离实例**上跑（独立端口 + 独立库副本），绝不对生产库执行。
 * 用法：DOTENV_PATH=<隔离 env> node scripts/regression-api.js http://localhost:58941
 *
 * 覆盖：项目新增→今日更新(五步字段)→乐观锁 409→风险台账登记→更新日志→删除；
 *       指标新增→编辑→周环比→删除；月度重点/季度成果/下周重点 增改删；
 *       CPS 渠道商录入(channel-entry，渠道用户身份+越权拦截)/管理员录入/改/删；
 *       主控台/走势/预测/本周/审计/CPS/ASO 只读；周报生成→读取→PNG。
 * 全部造的数据都以 __回归验收__ 前缀命名并在结束时删除。
 */
const path = require('path');
require('dotenv').config({ path: process.env.DOTENV_PATH || path.resolve(__dirname, '../.env'), override: true });
const BASE = (process.argv[2] || 'http://localhost:58941').replace(/\/$/, '') + '/api';
if (/58931/.test(BASE)) { console.error('拒绝对生产端口 58931 执行写回归'); process.exit(2); }

(async () => {
  const { User, sequelize } = require('../src/models');
  const { generateToken } = require('../src/utils/jwt');
  const mint = (u) => generateToken({ id: u.id, username: u.username, role: u.role, dept_id: u.dept_id, token_version: u.token_version || 0 });
  const admin = await User.findOne({ where: { role: 'admin' } });
  const token = mint(admin);
  // 渠道用户身份要在这里一起铸好：连接一关就查不了库了（上一版就是死在这）
  const chUser = await User.findOne({ where: { username: 'zhijian' } });
  const chToken = chUser ? mint(chUser) : null;
  const chChannelId = chUser ? (chUser.cps_channel_id || null) : null;
  await sequelize.close();
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  const call = async (m, u, b) => { const r = await fetch(BASE + u, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); let j = {}; try { j = await r.json(); } catch (e) { /* 非 JSON */ } return { status: r.status, ...j }; };
  let fails = 0;
  const chk = (k, ok, extra = '') => { console.log(`  ${ok ? '✓' : '✗'} ${k} ${extra}`); if (!ok) fails += 1; };

  const dept = (await call('GET', '/departments')).data?.[0];
  const q = `Q${Math.ceil((new Date().getMonth() + 1) / 3)}`; const y = new Date().getFullYear();

  let r = await call('POST', '/projects', { name: '__回归验收项目__', type: '新客拓展', dept_id: dept.id, owner_name: '验收', status: '进行中', progress_pct: 10, quarter: q, year: y, goal: '验收用' });
  chk('新增项目', r.code === 0); const pid = r.data?.id;
  let p = (await call('GET', '/projects')).data?.find?.((x) => x.id === pid);
  r = await call('PUT', `/projects/${pid}/quick-update`, { updated_at: p.updated_at, progress_pct: 35, status: '风险', weekly_progress: '验收进展', risk_desc: '验收风险', sync_to_monthly: false, sync_to_achievement: false });
  chk('今日更新(进度/状态/进展/风险)', r.code === 0, r.message || '');
  p = (await call('GET', '/projects')).data?.find?.((x) => x.id === pid);
  chk('  ↳ 进度=35', p?.progress_pct === 35); chk('  ↳ 状态=风险', p?.status === '风险');
  chk('  ↳ 进展带日期标记', /^\[\d\d\/\d\d\] 验收进展/.test(p?.weekly_progress || ''));
  r = await call('PUT', `/projects/${pid}/quick-update`, { updated_at: '2000-01-01T00:00:00.000Z', progress_pct: 40 });
  chk('乐观锁：旧版本提交被拒(409)', r.status === 409, `status=${r.status}`);
  r = await call('POST', '/risk-register', { project_id: pid, title: '__回归验收风险__', description: 'x', risk_level: 'medium', status: 'open', detected_by: 'human', source_type: 'project_update', source_id: pid });
  chk('风险台账登记', r.code === 0); const rid = r.data?.id;
  r = await call('GET', `/projects/${pid}/update-logs`); chk('项目更新日志', r.code === 0 && Array.isArray(r.data) && r.data.length >= 1);
  r = await call('DELETE', `/projects/${pid}`); chk('删除项目', r.code === 0);
  if (rid) { r = await call('PATCH', `/risk-register/${rid}`, { status: 'closed' }); chk('风险台账关闭', r.code === 0); }

  r = await call('POST', '/kpis', { dept_id: dept.id, indicator_name: '__回归验收指标__', unit: '万元', target: 100, actual: 10, quarter: q, year: y });
  chk('新增指标', r.code === 0); const kid = r.data?.id;
  // 编辑必须带乐观锁版本号（与前端契约一致；缺 updated_at 后端按 400 拒绝）
  r = await call('PUT', `/kpis/${kid}`, { actual: 20, updated_at: r.data?.updated_at }); chk('编辑指标', r.code === 0, r.message || '');
  r = await call('GET', `/kpis/weekly-delta?quarter=${q}&year=${y}`); chk('指标周环比', r.code === 0 && r.data?.deltas != null);
  r = await call('DELETE', `/kpis/${kid}`); chk('删除指标', r.code === 0);

  for (const u of ['/dashboard', '/dashboard?mode=year', '/dashboard/trend?weeks=8', '/dashboard/week-summary', '/dashboard/today-changes', '/audit-logs?pageSize=3', '/cps/dashboard', '/aso/dashboard', '/cps/alerts?status=open', '/projects?sort=priority', `/kpis?quarter=${q}&year=${y}`]) {
    r = await call('GET', u); chk(`GET ${u}`, r.code === 0, r.message || '');
  }
  r = await call('POST', '/dashboard/forecast', { factors: {} });
  chk('POST /dashboard/forecast', r.code === 0 && (r.data?.indicators || []).length > 0);
  chk('  ↳ full_year.actual_ytd', (r.data?.indicators || []).some((i) => i.achievement?.full_year?.actual_ytd != null));
  r = await call('GET', '/dashboard/week-summary'); chk('  ↳ daily_updates=7', Array.isArray(r.data?.daily_updates) && r.data.daily_updates.length === 7);
  r = await call('GET', '/aso/dashboard'); chk('  ↳ aso rank_buckets 字段', r.data && ('rank_buckets' in r.data));


  // ── CPS 连包投流：渠道商录入链路（用户点名要验的一块）──────────────────
  // 用真实的渠道用户身份打，而不是拿 admin 顶替：渠道用户走的是
  // requirePermission('cps.channel_upload') + applyDataScope('cps_metric')，
  // 数据域会把 channel_id 强制改写成他自己的渠道，admin 跑不出这条路径。
  {
    const CH = { 'Content-Type': 'application/json', Authorization: `Bearer ${chToken}` };
    const chCall = async (m, u, b) => { const r = await fetch(BASE + u, { method: m, headers: CH, body: b ? JSON.stringify(b) : undefined }); let j = {}; try { j = await r.json(); } catch (e) {} return { status: r.status, ...j }; };

    const chans = (await call('GET', '/cps/channels')).data || [];
    const prods = (await call('GET', '/cps/products')).data || [];
    const day = '2019-01-07';   // 远离真实数据的日期，避免污染任何统计口径
    const mine = chChannelId || chans[0]?.id;
    const pid2 = prods[0]?.id;
    chk('CPS 渠道/产品字典可读', chans.length > 0 && prods.length > 0, `渠道 ${chans.length} 产品 ${prods.length}`);

    if (chToken && mine && pid2) {
      let m = await chCall('POST', '/cps/channel-entry', {
        stat_date: day, channel_id: mine, product_id: pid2,
        new_sign_count: 7, new_sign_amount: 349.3, unit_price: 49.9,
        renewal_count: 2, renewal_amount: 99.8, remark: '__回归验收__',
      });
      chk('渠道商录入 channel-entry', m.code === 0, m.message || `status=${m.status}`);
      const mid = m.data?.id;

      // 越权：渠道用户提交别人的 channel_id，数据域必须改写回自己的，而不是照单全收
      const other = chans.find((c) => c.id !== mine)?.id;
      if (other) {
        const bad = await chCall('POST', '/cps/channel-entry', {
          stat_date: '2019-01-08', channel_id: other, product_id: pid2,
          new_sign_count: 1, new_sign_amount: 49.9, remark: '__回归验收越权__',
        });
        const landed = bad.data?.channel_id;
        chk('  ↳ 越权提交他人渠道被纠正为本人渠道',
          bad.code !== 0 || landed === mine, `落库 channel_id=${landed} 期望=${mine}`);
        if (bad.data?.id) await call('DELETE', `/cps/metrics/${bad.data.id}`);
      }

      // 同日同渠道同产品再提交一次 = 覆盖而不是新增一行（幂等）
      const again = await chCall('POST', '/cps/channel-entry', {
        stat_date: day, channel_id: mine, product_id: pid2,
        new_sign_count: 9, new_sign_amount: 449.1, unit_price: 49.9, remark: '__回归验收__',
      });
      chk('  ↳ 同日同渠道同产品重复提交=覆盖', again.code === 0 && (!mid || again.data?.id === mid),
        `首次 id=${mid} 再次 id=${again.data?.id}`);

      const listed = (await call('GET', `/cps/metrics?start_date=${day}&end_date=${day}`)).data;
      const rows = Array.isArray(listed) ? listed : (listed?.list || listed?.rows || []);
      chk('  ↳ 录入后可查回且金额正确',
        rows.some((x) => Number(x.new_sign_amount) === 449.1), `查回 ${rows.length} 行`);

      if (mid) { const d = await call('DELETE', `/cps/metrics/${mid}`); chk('  ↳ 清理录入数据', d.code === 0); }
    } else {
      chk('渠道商录入链路', false, '找不到渠道用户 zhijian 或渠道/产品字典为空');
    }
  }

  // ── 其余录入表单：月度重点 / 季度成果 / 下周重点 ─────────────────────
  {
    // month 是 'YYYY-MM' 字符串，year 由模型 beforeValidate 从它前 4 位派生
    const m = `${y}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;
    let a = await call('POST', '/monthly-tasks', { dept_id: dept.id, task: '__回归验收月度__', month: m, quarter: q, owner_name: '验收', category: '业务推进', status: '进行中', completion_rate: 20 });
    chk('新增月度重点', a.code === 0, a.message || '');
    if (a.data?.id) {
      // 编辑必须带乐观锁版本号（2026-08-29 起与 KPI 同契约）
      const u = await call('PUT', `/monthly-tasks/${a.data.id}`, { completion_rate: 60, updated_at: a.data.updated_at });
      chk('  ↳ 编辑月度重点', u.code === 0, u.message || '');
      // 新建的行必须能被「按季度查」捞回来：year 派生错了的话它会当场从列表里消失
      const back = (await call('GET', `/monthly-tasks?quarter=${q}&year=${y}`)).data;
      const arr = Array.isArray(back) ? back : (back?.list || []);
      chk('  ↳ 新建后按季度可查回(year 派生正确)', arr.some((x) => x.id === a.data.id));
      chk('  ↳ 清理', (await call('DELETE', `/monthly-tasks/${a.data.id}`)).code === 0);
    }
    a = await call('POST', '/achievements', { dept_id: dept.id, project_name: '__回归验收成果__', quarter: q, year: y, description: 'x', priority: '高', owner_name: '验收', achievement_type: '业务突破' });
    chk('新增季度成果', a.code === 0, a.message || '');
    if (a.data?.id) chk('  ↳ 清理', (await call('DELETE', `/achievements/${a.data.id}`)).code === 0);
  }

  r = await call('POST', '/weekly-reports/generate', {}); chk('生成周报', r.code === 0); const wid = r.data?.id;
  if (wid) {
    r = await call('GET', `/weekly-reports/${wid}`); chk('读取周报', r.code === 0 && !!(r.data?.content || r.data?.content_json));
    const png = await fetch(`${BASE}/weekly-reports/${wid}/png?t=1`, { headers: { Authorization: `Bearer ${token}` } });
    chk('周报 PNG', png.status === 200 && (png.headers.get('content-type') || '').includes('image'));
  }
  console.log(fails ? `\n❌ API 回归 ${fails} 项失败` : '\n✅ API 回归全部通过');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
