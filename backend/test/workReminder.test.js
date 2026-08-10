/**
 * 每日工作提醒推送:纯函数层测试(不触库)
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { EXCLUDED_ROLES, _internal } = require('../src/services/workReminderService');
const { buildSummary, buildPopoText, buildEmailHtml, projectScope } = _internal;

test('督导(supervisor)在推送排除清单内', () => {
  assert.ok(EXCLUDED_ROLES.includes('supervisor'));
  assert.ok(!EXCLUDED_ROLES.includes('dept_staff'), '普通员工必须收到推送');
  assert.ok(!EXCLUDED_ROLES.includes('cps_channel_user'), '渠道账号仍推送(其 CPS 预警),仅弹窗豁免');
});

test('projectScope 归属范围:管理员全局/经理本部门/员工仅本人', () => {
  assert.deepEqual(projectScope({ id: 1, role: 'admin' }), {}, '管理员无过滤=全局');
  const mgr = projectScope({ id: 2, role: 'dept_manager', dept_id: 5 });
  assert.equal(mgr.dept_id, 5, '部门经理限本部门');
  const staff = projectScope({ id: 3, role: 'dept_staff', dept_id: 5 });
  assert.ok(!staff.dept_id, '普通员工不能拿到整个部门范围');
  const orKeys = Object.getOwnPropertySymbols(staff);
  assert.equal(orKeys.length, 1, '员工范围应是 owner/creator/action_owner 的 OR 条件');
});

test('buildSummary 计数行+最多3条示例+引导语', () => {
  const s = buildSummary({
    count: 6,
    groups: [
      { type: 'risk', title: '风险项目', count: 2, items: [{ name: '项目A' }, { name: '项目B' }] },
      { type: 'stale', title: '进度未更新（超3天）', count: 3, items: [{ name: '项目C', days: 5 }, { name: '项目D', days: 4 }, { name: '项目E', days: 4 }] },
      { type: 'action_due', title: '动作项临期/逾期', count: 1, items: [{ name: '跟进客户X', overdue: true }] },
    ],
  });
  assert.ok(s.includes('风险项目 2、进度未更新（超3天） 3、动作项临期/逾期 1'), '计数行');
  const sampleLines = s.split('\n').filter((l) => l.startsWith('·'));
  assert.equal(sampleLines.length, 3, '最多 3 条示例');
  assert.ok(s.includes('项目A') && s.includes('项目C（5天未更新）'));
  assert.ok(!s.includes('跟进客户X'), '超出 3 条的示例不展示(计数行已含)');
  assert.ok(s.includes('登录系统查看全部明细'));
});

test('buildPopoText 分组结构化排版:图标标题+缩进条目+每组截断', () => {
  const reminders = {
    date: '2026-08-10', count: 7,
    groups: [
      { type: 'risk', title: '风险项目', count: 2, items: [{ name: '项目A', dept: '拓展组' }, { name: '项目B' }] },
      { type: 'stale', title: '进度未更新（超3天）', count: 5, items: [1, 2, 3, 4, 5].map((i) => ({ name: `项目${i}`, days: i + 3 })) },
    ],
  };
  const s = buildPopoText(reminders);
  assert.ok(s.startsWith('📋 今日工作提醒 · 7 项需关注'), '标题行');
  assert.ok(s.includes('🔴 风险项目（2）'), '分组图标+计数');
  assert.ok(s.includes('    · 项目A｜拓展组'), '条目缩进+备注');
  assert.ok(s.includes('    · 项目1｜4天未更新'));
  assert.ok(s.includes('…等 5 项'), '每组超 4 条截断');
  assert.ok(s.length < 3000, 'POPO 3000 字内');
});

test('buildEmailHtml 分区渲染+换行不压平', () => {
  const html = buildEmailHtml({
    date: '2026-08-10', count: 1,
    groups: [{ type: 'action_due', title: '动作项临期/逾期', count: 1, items: [{ name: '跟进客户X', overdue: true }] }],
  });
  assert.ok(html.includes('动作项临期/逾期（1）'));
  assert.ok(html.includes('跟进客户X'));
  assert.ok(html.includes('已逾期'));
  assert.ok(html.includes('<ul'), '分区应为列表结构而非纯段落');
});

test('buildSummary 超长条目名截断,防 POPO 3000 字上限', () => {
  const longName = 'x'.repeat(200);
  const s = buildSummary({ count: 1, groups: [{ type: 'risk', title: '风险项目', count: 1, items: [{ name: longName }] }] });
  const line = s.split('\n').find((l) => l.startsWith('·'));
  assert.ok(line.length < 60, `单条示例应截断到 40 字内(实际 ${line.length})`);
});
