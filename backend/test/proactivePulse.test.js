const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sequelize,
  Department,
  User,
  Project,
  AuditLog,
  ForecastAlertEvent,
  CpsDailyBrief,
  CpsInsight,
  CpsChannel,
  CpsProduct,
  CpsDailyMetric,
  AsoDailyKeywordMetric,
  WeeklyInsight,
  AiUserDigest,
  AiUserDigestItem,
  ScheduledRun,
  AiCallLog,
} = require('../src/models');
const proactivePulseService = require('../src/services/proactivePulseService');
const { todayString, yesterdayString, addDays } = require('../src/utils/businessDate');

let fx = {};

test.before(async () => {
  await sequelize.sync({ force: true });
  const today = todayString();
  const yesterday = yesterdayString();
  const year = Number(today.slice(0, 4));
  const quarter = `Q${Math.floor((Number(today.slice(5, 7)) - 1) / 3) + 1}`;

  const d1 = await Department.create({ name: '增长一部' });
  const d2 = await Department.create({ name: '增长二部' });
  const admin = await User.create({ username: 'pp_admin', password_hash: 'h', name: '超管', role: 'admin', dept_id: d1.id });
  const staff = await User.create({ username: 'pp_staff', password_hash: 'h', name: '专员', role: 'dept_staff', dept_id: d1.id });

  const p1 = await Project.create({
    dept_id: d1.id, year, quarter, type: '渠道合作', name: '一部风险项目',
    owner_name: '专员', owner_user_id: staff.id, creator_id: staff.id,
    status: '风险', risk_desc: '转化率下滑', progress_pct: 30,
  });
  await Project.create({
    dept_id: d2.id, year, quarter, type: '渠道合作', name: '二部范围外风险',
    owner_name: '外人', status: '风险', risk_desc: '不可见给一部', progress_pct: 10,
  });

  await ForecastAlertEvent.create({
    rule_id: null, rule_code: 'GAP', level: 'critical', snapshot_date: today,
    scope_type: 'company', scope_id: 0, indicator: 'GMV', metric: 'gap',
    metric_value: 20, threshold_value: 10, title: '全公司 GMV 缺口预警', message: '缺口扩大', status: 'open',
  });
  await ForecastAlertEvent.create({
    rule_id: null, rule_code: 'GAP_D1', level: 'warning', snapshot_date: today,
    scope_type: 'dept', scope_id: d1.id, indicator: 'GMV', metric: 'gap',
    metric_value: 12, threshold_value: 10, title: '一部 GMV 缺口', message: '需加速', status: 'open',
  });

  const ch = await CpsChannel.create({ code: 'C1', name: '渠道A', status: 'active' });
  const pr = await CpsProduct.create({ code: 'P1', name: '产品A', unit_price: 100, status: 'active' });
  // 滞后 2 天的 CPS 数据
  const staleCpsDate = addDays(yesterday, -2);
  await CpsDailyMetric.create({
    stat_date: staleCpsDate, channel_id: ch.id, product_id: pr.id,
    new_sign_count: 5, renewal_count: 2, actual_count: 7, actual_amount: 700, effective_count: 7, effective_amount: 700,
  });
  await CpsDailyBrief.create({ brief_date: staleCpsDate, mode: 'ai', headline: '渠道A实收波动', body: '正文' });
  await CpsInsight.create({
    insight_date: staleCpsDate, last_seen_date: staleCpsDate, seen_days: 2,
    insight_type: 'problem', priority: 'P0', title: '渠道A退款率抬升', evidence: '近3日抬升',
    impact_amount: -12000, status: 'open', fingerprint: 'fp-1',
  });

  await WeeklyInsight.create({ week_start: addDays(today, -6), week_end: today, status: 'pending', generated_by: 'ai', result_json: '{}' });

  // 跨用户摘要隔离测试：admin 和 staff 各自有一份今日摘要
  const digAdmin = await AiUserDigest.create({ user_id: admin.id, digest_date: today, summary: '超管专属摘要', generated_by: 'ai' });
  await AiUserDigestItem.create({
    digest_id: digAdmin.id, user_id: admin.id, type: 'project_risk', title: '一部风险项目(摘要重复项)',
    description: '应与源项目去重', priority: 'medium', source_type: 'project', source_id: p1.id, is_read: false,
  });
  const digStaff = await AiUserDigest.create({ user_id: staff.id, digest_date: today, summary: '专员私密摘要不应漏给超管', generated_by: 'ai' });
  await AiUserDigestItem.create({
    digest_id: digStaff.id, user_id: staff.id, type: 'action_item', title: '专员私人待办',
    description: '不能出现在超管脉冲里', priority: 'high', source_type: 'action', source_id: 999, is_read: false,
  });

  await ScheduledRun.create({ key: `30 3 * * *:${today}`, status: 'done', attempts: 1, duration_ms: 500 });
  await AiCallLog.create({ task_type: 'personal_digest', provider: 'openai-compatible', success: 1, latency_ms: 1200 });
  await AiCallLog.create({ task_type: 'cps_daily_analyst', provider: 'fb:deepseek-api', success: 1, latency_ms: 3500 });

  fx = { today, yesterday, staleCpsDate, d1, d2, admin, staff, p1, ch, pr };
});

test.after(async () => {
  proactivePulseService.clearCache();
  await sequelize.close();
});

test('跨用户摘要严格隔离、去重封顶、新鲜度滞后告警与系统健康只读统计', async () => {
  proactivePulseService.clearCache();
  const reqAdmin = {
    user: { id: fx.admin.id, name: fx.admin.name, role: 'admin', dept_id: fx.d1.id },
    deptFilter: null,
    dataScope: { type: 'all' },
    access: {
      isAdmin: true, dataScopeType: 'all', userId: fx.admin.id,
      permissions: ['dashboard.read', 'project.read', 'project.quick_update', 'cps.read', 'cps.write', 'aso.read'],
    },
  };
  const res = await proactivePulseService.getProactivePulse(reqAdmin, { bypassCache: true });

  // 1. 管理员只能读自己的个人摘要，绝不泄露专员摘要
  assert.equal(res.sections.personal_digest.status, 'ok');
  assert.equal(res.sections.personal_digest.summary, '超管专属摘要');
  assert.ok(!JSON.stringify(res).includes('专员私密摘要'));
  assert.ok(!JSON.stringify(res).includes('专员私人待办'));

  // 2. 同一项目 (project:p1.id) 同时出现在源项目与个人摘要，必须去重为 1 条且保留更高优先级 critical
  const p1Items = res.items.filter((i) => i.source_type === 'project' && i.source_id === fx.p1.id);
  assert.equal(p1Items.length, 1);
  assert.equal(p1Items[0].priority, 'critical');
  assert.ok(res.items.length <= 6);

  // 3. CPS 新鲜度按业务时区精确计算滞后 2 天，并给可信度警告
  assert.equal(res.freshness.cps.status, 'ok');
  assert.equal(res.freshness.cps.latest_date, fx.staleCpsDate);
  assert.equal(res.freshness.cps.lag_days, 2);
  assert.equal(res.freshness.cps.stale, true);
  assert.ok(res.sections.cps_war_room.trust_warning.includes('滞后 2 天'));

  // 4. 管理员可见系统健康（定时任务 + LLM 兜底计数）
  assert.equal(res.freshness.system_health.status, 'ok');
  assert.equal(res.freshness.system_health.scheduled_runs.failed_7d, 0);
  assert.equal(res.freshness.system_health.llm_7d.total, 2);
  assert.equal(res.freshness.system_health.llm_7d.fallback_count, 1);

  // 5. 纯只读：不修改 personal_digest 已读状态
  const unreadStill = await AiUserDigestItem.count({ where: { user_id: fx.admin.id, is_read: false } });
  assert.equal(unreadStill, 1);
});

test('无 CPS/ASO/系统管理权限返回 forbidden，范围外项目绝不计入数量', async () => {
  proactivePulseService.clearCache();
  const reqStaff = {
    user: { id: fx.staff.id, name: fx.staff.name, role: 'dept_staff', dept_id: fx.d1.id },
    deptFilter: fx.d1.id,
    dataScope: { type: 'self', deptId: fx.d1.id, userId: fx.staff.id },
    access: {
      isAdmin: false, dataScopeType: 'self', deptId: fx.d1.id, userId: fx.staff.id,
      permissions: ['dashboard.read', 'project.read'],
    },
  };
  const res = await proactivePulseService.getProactivePulse(reqStaff, { bypassCache: true });

  // 仅计入本人在范围的 1 个风险项目，绝不包含二部风险项目
  assert.equal(res.sections.projects.status, 'ok');
  assert.equal(res.sections.projects.risk_count, 1);
  assert.equal(res.sections.projects.total_active, 1);
  assert.ok(!JSON.stringify(res).includes('二部范围外风险'));

  // 无权限区块显式返回 forbidden，数值为 null（绝不为 0）
  assert.equal(res.sections.cps_war_room.status, 'forbidden');
  assert.equal(res.sections.cps_war_room.p0_count, null);
  assert.equal(res.sections.weekly_insights.status, 'forbidden');
  assert.equal(res.freshness.cps.status, 'forbidden');
  assert.equal(res.freshness.aso.status, 'forbidden');
  assert.equal(res.freshness.system_health.status, 'forbidden');

  // 专员读取自己的摘要
  assert.equal(res.sections.personal_digest.summary, '专员私密摘要不应漏给超管');
});

test('单区块故障隔离：报错区块返回 error 且数值为 null（不变 0），其他区块正常返回', async () => {
  proactivePulseService.clearCache();
  const reqAdmin = {
    user: { id: fx.admin.id, name: fx.admin.name, role: 'admin', dept_id: fx.d1.id },
    dataScope: { type: 'all' },
    access: { isAdmin: true, dataScopeType: 'all', userId: fx.admin.id, permissions: ['dashboard.read', 'project.read', 'cps.read', 'cps.write'] },
  };
  const brokenModels = {
    Project: { findAll: async () => { throw new Error('db boom'); } },
    Department,
    AuditLog,
    ForecastAlertEvent,
    CpsDailyBrief,
    CpsInsight,
    CpsDailyMetric,
    AsoDailyKeywordMetric,
    WeeklyInsight,
    AiUserDigest,
    AiUserDigestItem,
    ScheduledRun,
    AiCallLog,
  };
  const res = await proactivePulseService.getProactivePulse(reqAdmin, { bypassCache: true, models: brokenModels });
  assert.equal(res.sections.projects.status, 'error');
  assert.equal(res.sections.projects.risk_count, null);
  assert.equal(res.sections.projects.stale_count, null);
  assert.equal(res.sections.cps_war_room.status, 'ok');
  assert.equal(res.overall_state, 'degraded');
});

test('数据滞后且无预警项时，overall_state 为 stale（绝不显示为 clear 全绿）', async () => {
  proactivePulseService.clearCache();
  const req = {
    user: { id: 9999, name: '空用户', role: 'dept_staff', dept_id: 9999 },
    deptFilter: 9999,
    dataScope: { type: 'self', deptId: 9999, userId: 9999 },
    access: { isAdmin: false, dataScopeType: 'self', deptId: 9999, userId: 9999, permissions: ['dashboard.read', 'cps.read'] },
  };
  const res = await proactivePulseService.getProactivePulse(req, { bypassCache: true });
  assert.equal(res.items.length, 0);
  assert.equal(res.freshness.cps.stale, true);
  assert.equal(res.overall_state, 'stale');
  assert.ok(res.stale_warnings.length > 0);
});

test('缓存键包含范围：同用户部门/角色变化后不会读到旧范围缓存，且备份信息不泄露路径文件名', async () => {
  proactivePulseService.clearCache();
  const baseReq = {
    user: { id: fx.admin.id, name: fx.admin.name, role: 'admin', dept_id: fx.d1.id },
    deptFilter: null,
    dataScope: { type: 'all' },
    access: { isAdmin: true, dataScopeType: 'all', userId: fx.admin.id, permissions: ['dashboard.read', 'project.read'] },
  };
  const rAll = await proactivePulseService.getProactivePulse(baseReq);
  assert.equal(rAll.sections.projects.risk_count, 2);
  assert.equal(rAll.freshness.system_health.backup.latest_file, undefined, '不得暴露备份文件名或路径');

  // 同一个 user.id 切换为部门范围后必须命中新缓存键，不能沿用全量缓存
  const rDept = await proactivePulseService.getProactivePulse({
    ...baseReq,
    user: { ...baseReq.user, role: 'dept_manager' },
    deptFilter: fx.d1.id,
    dataScope: { type: 'department', deptId: fx.d1.id },
    access: { isAdmin: false, dataScopeType: 'department', deptId: fx.d1.id, userId: fx.admin.id, permissions: ['dashboard.read', 'project.read'] },
  });
  assert.equal(rDept.cached, false);
  assert.equal(rDept.sections.projects.risk_count, 1, '范围缩小后绝不可返回旧缓存的 2 个项目');
  assert.equal(rDept.freshness.system_health.status, 'forbidden');
});
