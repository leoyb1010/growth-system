#!/usr/bin/env node
/**
 * 发版前 API 回归（写链路 + 只读链路）
 * ------------------------------------------------------------------
 * 在**隔离实例**上跑（独立端口 + 独立库副本），绝不对生产库执行。
 * 用法：DOTENV_PATH=<隔离 env> node scripts/regression-api.js http://localhost:58941
 *
 * 覆盖：项目新增→今日更新(五步字段)→乐观锁 409→风险台账登记→更新日志→删除；
 *       指标新增→编辑→周环比→删除；主控台/走势/预测/本周/审计/CPS/ASO 只读；周报生成→读取→PNG。
 * 全部造的数据都以 __回归验收__ 前缀命名并在结束时删除。
 */
const path = require('path');
require('dotenv').config({ path: process.env.DOTENV_PATH || path.resolve(__dirname, '../.env'), override: true });
const BASE = (process.argv[2] || 'http://localhost:58941').replace(/\/$/, '') + '/api';
if (/58931/.test(BASE)) { console.error('拒绝对生产端口 58931 执行写回归'); process.exit(2); }

(async () => {
  const { User, sequelize } = require('../src/models');
  const { generateToken } = require('../src/utils/jwt');
  const admin = await User.findOne({ where: { role: 'admin' } });
  const token = generateToken({ id: admin.id, username: admin.username, role: admin.role, dept_id: admin.dept_id, token_version: admin.token_version || 0 });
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
  r = await call('PUT', `/kpis/${kid}`, { actual: 20 }); chk('编辑指标', r.code === 0);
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

  r = await call('POST', '/weekly-reports/generate', {}); chk('生成周报', r.code === 0); const wid = r.data?.id;
  if (wid) {
    r = await call('GET', `/weekly-reports/${wid}`); chk('读取周报', r.code === 0 && !!(r.data?.content || r.data?.content_json));
    const png = await fetch(`${BASE}/weekly-reports/${wid}/png?t=1`, { headers: { Authorization: `Bearer ${token}` } });
    chk('周报 PNG', png.status === 200 && (png.headers.get('content-type') || '').includes('image'));
  }
  console.log(fails ? `\n❌ API 回归 ${fails} 项失败` : '\n✅ API 回归全部通过');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
