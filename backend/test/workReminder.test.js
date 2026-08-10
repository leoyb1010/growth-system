/**
 * 每日工作日报(v1.40.0 职责装配版):纯函数层测试(不触库)
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { EXCLUDED_ROLES, _internal } = require('../src/services/workReminderService');
const { projectScope, roleBadge, cpsFlowLines, fmtWan, pct } = _internal;

test('督导(supervisor)在推送排除清单内,其余角色人人必发', () => {
  assert.ok(EXCLUDED_ROLES.includes('supervisor'));
  assert.ok(!EXCLUDED_ROLES.includes('dept_staff'), '普通员工必须收到日报');
  assert.ok(!EXCLUDED_ROLES.includes('cps_channel_user'), '渠道账号收本渠道日报');
});

test('projectScope 归属范围:管理员全局/经理本部门/员工仅本人', () => {
  assert.deepEqual(projectScope({ id: 1, role: 'admin' }), {}, '管理员无过滤=全局');
  const mgr = projectScope({ id: 2, role: 'dept_manager', dept_id: 5 });
  assert.equal(mgr.dept_id, 5, '部门经理限本部门');
  const staff = projectScope({ id: 3, role: 'dept_staff', dept_id: 5 });
  assert.ok(!staff.dept_id, '普通员工不能拿到整个部门范围');
  assert.equal(Object.getOwnPropertySymbols(staff).length, 1, '员工范围应是 owner/creator/action_owner 的 OR 条件');
});

test('roleBadge 职责标签因人而异,专属业务在前', () => {
  assert.equal(roleBadge({ role: 'dept_manager', dept_id: 1, aso_role: 'admin' }, '拓展组'), 'ASO 负责人 · 拓展组经理');
  assert.equal(roleBadge({ role: 'dept_staff', cps_role: 'admin' }), 'CPS 运营');
  assert.equal(roleBadge({ role: 'admin' }), '管理员·全局视角');
  assert.equal(roleBadge({ role: 'admin', cps_role: 'admin' }), '管理员·全局视角', '管理员不重复挂 CPS 标签(全局已含)');
  assert.equal(roleBadge({ role: 'cps_channel_user' }), '渠道伙伴');
  assert.equal(roleBadge({ role: 'dept_staff' }), '成员');
});

test('cpsFlowLines 昨日流水+构成+均值对比与信号', () => {
  const rows = [{ actual_amount: 100, new_sign_amount: 30, renewal_amount: 80 }];
  const rows7 = Array.from({ length: 7 }, () => ({ actual_amount: 200 }));
  const r = cpsFlowLines(rows, rows7);
  assert.ok(r.hasData);
  assert.ok(r.lines[0].includes('昨日实收 ¥100'), '实收金额');
  assert.ok(r.lines[0].includes('⚠️低 50%'), '低于均值要给百分比');
  assert.ok(r.lines[1].includes('新签 ¥30') && r.lines[1].includes('续费 ¥80'), '构成拆分');
  assert.equal(r.signals.length, 1, '低于均值 20% 以上触发信号');
  assert.equal(r.signals[0].sev, 2);
  // 高于均值:无信号
  const good = cpsFlowLines([{ actual_amount: 300, new_sign_amount: 0, renewal_amount: 0 }], rows7);
  assert.equal(good.signals.length, 0);
  // 空数据
  assert.equal(cpsFlowLines([], []).hasData, false);
});

test('fmtWan/pct 数字格式', () => {
  assert.equal(fmtWan(1976.15), '1976万');
  assert.equal(fmtWan(12345), '1.2亿');
  assert.equal(pct(748, 1976), 38);
  assert.equal(pct(10, 0), 0, '无目标不除零');
});
