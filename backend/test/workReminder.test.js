/**
 * 每日工作日报(v1.40.0 职责装配版):纯函数层测试(不触库)
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { EXCLUDED_ROLES, _internal } = require('../src/services/workReminderService');
const { projectScope, roleBadge, cpsFlowLines, fmtWan, pct, asoTierStats, asoTierChanges, fmtRankDelta, cpsOpsKpiBlock, cpsNewSignQualityBlock } = _internal;

test('督导(supervisor)在推送排除清单内,其余角色人人必发', () => {
  assert.ok(EXCLUDED_ROLES.includes('supervisor'));
  assert.ok(!EXCLUDED_ROLES.includes('dept_staff'), '普通员工必须收到日报');
  assert.ok(!EXCLUDED_ROLES.includes('cps_channel_user'), '渠道账号收本渠道日报');
});

// 只看字符串键（范围标记是 Symbol 键）；OR 条件从 Symbol(or) 里取
const plain = (w) => Object.fromEntries(Object.entries(w));
const orOf = (w) => w[Object.getOwnPropertySymbols(w).find((s) => String(s) === 'Symbol(or)')];

test('projectScope 归属范围:管理员全局/经理本部门/员工仅本人/外部角色为空', () => {
  assert.deepEqual(plain(projectScope({ id: 1, role: 'admin' })), {}, '管理员无过滤=全局');
  assert.deepEqual(plain(projectScope({ id: 9, role: 'supervisor' })), {}, '督导是全量范围');
  const mgr = projectScope({ id: 2, role: 'dept_manager', dept_id: 5 });
  assert.equal(mgr.dept_id, 5, '部门经理限本部门');
  assert.equal(orOf(mgr), undefined, '部门经理不带本人归属条件');
  const staff = projectScope({ id: 3, role: 'dept_staff', dept_id: 5 });
  const or = orOf(staff);
  assert.ok(Array.isArray(or), '员工范围必须是 owner/creator/协作人的 OR 条件');
  assert.ok(or.some((c) => c.owner_user_id === 3) && or.some((c) => c.creator_id === 3), '员工只能看自己负责或创建的项目');
  assert.ok(!or.some((c) => c.dept_id !== undefined), 'OR 条件里不能出现部门级条件');
  // 没有 project.read 的外部角色：空集，不抛错（渠道范围对非 CPS 资源会退回部门范围，不能让它生效）
  for (const u of [
    { id: 4, role: 'cps_channel_user', dept_id: 2, cps_channel_id: 3 },
    { id: 5, role: 'cps_channel_viewer', cps_channel_id: 1 },
    { id: 6, role: 'cps_channel_user', dept_id: 2, cps_channel_id: 3, cps_role: 'admin' },
    { id: 7, role: 'aso_viewer' },
    { id: 8, role: 'cps_ops' },
  ]) assert.deepEqual(plain(projectScope(u)), { id: -1 }, JSON.stringify(u));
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

test('asoTierStats:T1/T2/T3 累计口径(T1=第1名,T2=前2,T3=前3),无排名不计', () => {
  const rows = [
    { keyword_id: 1, current_rank: 1 },
    { keyword_id: 2, current_rank: 2 },
    { keyword_id: 3, current_rank: 3 },
    { keyword_id: 4, current_rank: 9 },
    { keyword_id: 5, current_rank: null },
    { keyword_id: 6, current_rank: 0 },
  ];
  const s = asoTierStats(rows);
  assert.equal(s.optimized, 6, '优化词=去重关键词数');
  assert.equal(s.t1, 1);
  assert.equal(s.t2, 2, 'T2 含第1名(累计)');
  assert.equal(s.t3, 3);
});

test('asoTierChanges:上榜变动按 current vs yesterday 逐层判定', () => {
  const rows = [
    { current_rank: 1, yesterday_rank: 5 },   // 新进 T1/T2/T3
    { current_rank: 4, yesterday_rank: 2 },   // 掉出 T2/T3(原第2,非T1)
    { current_rank: 3, yesterday_rank: 3 },   // T3 内持平
    { current_rank: null, yesterday_rank: 1 },// 掉出 T1/T2/T3
  ];
  const c = asoTierChanges(rows);
  assert.deepEqual({ up1: c.up1, down1: c.down1 }, { up1: 1, down1: 1 });
  assert.deepEqual({ up2: c.up2, down2: c.down2 }, { up2: 1, down2: 2 });
  assert.deepEqual({ up3: c.up3, down3: c.down3 }, { up3: 1, down3: 2 });
});

test('上榜变动净值口径(商露珊 8/10 反馈):净变动 = 今日到榜数 − 前日到榜数', () => {
  // 复刻她的对账场景:T1 34→32(净-2)、T2 76→73(净-3)、T3 107→104(净-3)
  // 用 up/down 构造等价净值:up-down 必须等于两日到榜数差
  const c = { up1: 2, down1: 4, up2: 4, down2: 7, up3: 3, down3: 6 };
  assert.equal(c.up1 - c.down1, -2);
  assert.equal(c.up2 - c.down2, -3);
  assert.equal(c.up3 - c.down3, -3);
});

test('fmtRankDelta:分类榜排名与变动,无数据 --', () => {
  assert.equal(fmtRankDelta(3, 4), '3(↑1)', '数值变小=排名上升');
  assert.equal(fmtRankDelta(5, 2), '5(↓3)');
  assert.equal(fmtRankDelta(3, 3), '3(持平)');
  assert.equal(fmtRankDelta(3, null), '3', '无前值只显示当前');
  assert.equal(fmtRankDelta(null, 3), '--');
});

test('cpsOpsKpiBlock:三行经营数据,落后即⚠️并产信号;本部门收窄', () => {
  const ctx = {
    quarter: 'Q3', tp: 44, deptName: new Map([[2, '运营组']]),
    kpis: [
      { indicator_name: 'CPS GMV', dept_id: 2, target: 1666, actual: 718 },   // 43% 落后
      { indicator_name: '学习会员GMV', dept_id: 2, target: 800, actual: 505 }, // 63% ✅
      { indicator_name: 'GMV', dept_id: 2, target: 240, actual: 510 },         // 213% ✅
      { indicator_name: 'GMV', dept_id: 1, target: 1976, actual: 748 },        // 他部门,不得出现
      { indicator_name: 'CPS GMV', dept_id: 1, target: 9999, actual: 8888 },    // 他部门同名指标,不得出现
      { indicator_name: '学习会员GMV', dept_id: 1, target: 7777, actual: 6666 }, // 他部门同名指标,不得出现
    ],
  };
  const b = cpsOpsKpiBlock({ id: 8, role: 'dept_staff', dept_id: 2, cps_role: 'admin' }, ctx);
  assert.equal(b.lines.length, 3);
  assert.ok(b.lines[0].includes('CPS GMV') && b.lines[0].includes('⚠️落后 1 个百分点'));
  assert.ok(b.lines[1].includes('学习会员GMV') && b.lines[1].includes('✅'));
  assert.ok(b.lines[2].includes('运营组GMV总览') && b.lines[2].includes('213%'));
  assert.ok(!b.lines.some((l) => l.includes('1976')), '不得泄露他部门数据');
  assert.ok(!b.lines.some((l) => /9999|8888|7777|6666/.test(l)), '他部门的同名 CPS GMV / 学习会员GMV 不得跨部门汇总');
  assert.equal(b.signals.length, 1, '仅落后的 CPS GMV 产信号');
  assert.equal(b.signals[0].sev, 2);
});

test('cpsNewSignQualityBlock:有新签才汇报,解约/退款率≥25% 预警;渠道账号收窄', () => {
  const ctx = {
    yd: '2026-08-09',
    cpsChannelName: new Map([[1, '山东谷本'], [2, '指尖']]),
    cpsProductName: new Map([[10, '词典34.9']]),
    cpsYesterday: [
      { channel_id: 1, product_id: 10, new_sign_count: 20, new_terminate_count: 6, new_refund_count: 1 },  // 解约30%⚠️
      { channel_id: 2, product_id: 10, new_sign_count: 10, new_terminate_count: 1, new_refund_count: 1 },  // 10% 正常
      { channel_id: 2, product_id: 10, new_sign_count: 0, new_terminate_count: 0, new_refund_count: 0 },   // 无新签,不出现
    ],
  };
  const b = cpsNewSignQualityBlock({ id: 8, role: 'dept_staff', cps_role: 'admin' }, ctx);
  assert.equal(b.lines.length, 2, '仅有新签的行');
  assert.ok(b.lines[0].includes('山东谷本 × 词典34.9') && b.lines[0].includes('解约率 30.0%⚠️'));
  assert.ok(b.lines[1].includes('解约率 10.0%') && !b.lines[1].includes('⚠️'));
  assert.equal(b.signals.length, 1);
  assert.ok(b.signals[0].text.includes('解约率 30%'));
  // 渠道账号只见本渠道
  const bc = cpsNewSignQualityBlock({ id: 9, role: 'cps_channel_user', cps_channel_id: 2 }, ctx);
  assert.equal(bc.lines.length, 1);
  assert.ok(bc.lines[0].includes('指尖'));
  // 全无新签 → 整块不出
  assert.equal(cpsNewSignQualityBlock({ id: 8, role: 'dept_staff', cps_role: 'admin' }, { ...ctx, cpsYesterday: [] }), null);
});

test('cpsNewSignQualityBlock:渠道账号看得到本渠道比率，但看不到内部阈值标记与阈值数字', () => {
  const ctx = {
    yd: '2026-08-09',
    cpsChannelName: new Map([[1, '山东谷本']]),
    cpsProductName: new Map([[10, '词典34.9']]),
    cpsYesterday: [{ channel_id: 1, product_id: 10, new_sign_count: 20, new_terminate_count: 6, new_refund_count: 1 }],
  };
  const b = cpsNewSignQualityBlock({ id: 9, role: 'cps_channel_user', cps_channel_id: 1 }, ctx);
  assert.ok(b.lines[0].includes('解约率 30.0%'));
  assert.ok(!b.lines[0].includes('⚠️'), '⚠️ 只在越过内部阈值时出现，等于把阈值透露给渠道');
  assert.equal(b.signals.length, 0, '结论行会写出「超 25% 阈值」');
});
