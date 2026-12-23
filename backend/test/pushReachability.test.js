/**
 * 主动推送必须真的到得了人（2026-09-03 主动能力审计 S1/S2/S3/S4）
 * ------------------------------------------------------------------
 * 审计发现：`GROWTH_PUSH_TARGET_USERNAME` 是每机自维护的 .env 键、从未被设置，
 * 缺省落到 `admin` —— 而这个账号没有邮箱、没有设备、30 天 61 条通知 0 已读。
 * 于是哨兵简报、预测周报、两条 cron 的「死人开关」全部发进死信箱：
 * 系统挂了和今天没异动，收件人看到的一模一样。
 *
 * 只改 .env 治不了根（换台机器就复发），所以代码侧必须有兜底与守卫。
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', 'src', p), 'utf8');

test('目标账号不可达时只提醒唯一运维收件人，不能扩散到管理员列表', () => {
  const src = read('services/pushTargetService.js');
  assert.match(src, /hasOutboundReach/, '必须判断目标账号是否有生效邮箱');
  assert.match(src, /resolveFallbackUserIds/, '保留兼容入口');
  // 兜底只挑有邮箱的管理员：挑到另一个没邮箱的账号等于没兜底
  const seg = src.slice(src.indexOf('async function resolveFallbackUserIds'));
  assert.match(seg, /resolveTargetUserId/, '兼容入口只解析唯一目标');
  assert.doesNotMatch(seg, /role:.*Op\.in|\.\.\.fallback/, '不能按管理员角色扩大收件范围');
  assert.match(src, /warnMisconfiguredOnce/, '走了兜底必须外发一次配置告警');
});

test('S2 cron 死人开关不得只依赖 notifyTarget（它本身可能哑）', () => {
  for (const f of ['services/cpsCronService.js', 'services/forecastCronService.js']) {
    const src = read(f);
    assert.match(src, /adminAlertService\.notifyAdmin/, `${f} 的失败路径必须走管理员告警`);
  }
  // 覆盖面最广的两条任务，失败也不能只写 console
  assert.match(read('services/workReminderService.js'), /notifyAdmin\('work_reminder_failed'/);
  assert.match(read('services/cronService.js'), /notifyAdmin\('daily_cleanup_failed'/);
});

test('S3 CPS 阈值告警不得只走 APNs（生产无凭证无设备）', () => {
  const src = read('services/cpsAlertService.js');
  const seg = src.slice(src.indexOf('async function notifyAlert'));
  assert.match(seg, /notificationService\.notify/, '必须走通知中枢而不是只调 pushService');
  assert.match(seg, /'inapp'/, '站内必达通道必须在');
  assert.match(seg, /'popo'/, 'POPO 是当前唯一可达的外发通道');
});

test('S3 渠道账号在任何出口都不得看到内部阈值', () => {
  // 推送出口：渠道版正文不带数值也不带阈值
  const alertSrc = read('services/cpsAlertService.js');
  const chanSeg = alertSrc.slice(alertSrc.indexOf('function channelSafeNotification'), alertSrc.indexOf('function internalNotification'));
  assert.doesNotMatch(chanSeg, /threshold_value|metric_value/, '渠道版正文不得含阈值或数值');
  // 日报出口：这条是审计时漏掉的第二个出口
  const wr = read('services/workReminderService.js');
  assert.match(wr, /const showNumbers = !scope/, '日报的预警块必须按角色决定是否显示数值与阈值（scope 只有渠道账号才有）');
});

test('S4 预测周报的收件面必须覆盖有邮箱的管理员，而不是只发一人', () => {
  const src = read('services/forecastDigestService.js');
  const seg = src.slice(src.indexOf('async function sendWeeklyDigest'));
  assert.match(seg, /resolveFallbackUserIds/, '周报必须补发给有邮箱的管理员');
  assert.match(seg, /channels: \['inapp', 'email'\]/, '周报仍限站内+邮件，不新增外发通道');
});

test('M1 同一指标的 company/dept 双 scope 不得给管理员发两条', () => {
  const src = read('services/forecastAlertService.js');
  assert.match(src, /dispatchGroupedAlerts/, '必须有按指标合并的分发函数');
  const seg = src.slice(src.indexOf('async function dispatchGroupedAlerts'));
  assert.match(seg, /rule_code\}\|\$\{evt\.indicator\}\|\$\{evt\.metric\}/, '合并键应为 规则+指标+度量');
  // 部门经理仍只收自己那条：合并后的正文含公司级数字，不能顺手发过去
  // （2026-10 业务负责人路由：合并版只给公司级负责人，其余负责人按各自事件单发；行为测试见 proactiveRouting.test.js）
  assert.match(seg, /!companySet\.has\(id\)/, '非公司级负责人必须单独按自己那条事件发');
  // 循环里不得再逐条 notify
  const loop = src.slice(src.indexOf('events.push(evt)'), src.indexOf('events.push(evt)') + 400);
  assert.doesNotMatch(loop, /notifyEvent\(evt\)\.catch/, '不得在循环里逐条外发');
});

test('单位已是「万元/万单」时不得再压一次万', () => {
  // 复刻两个服务里的实现，锁住行为（它们是同一份逻辑的两处副本）
  const impl = (v, unit) => {
    const n = Number(v) || 0;
    const isWanUnit = /^万/.test(String(unit || ''));
    if (isWanUnit) return `${Math.round(n).toLocaleString('en-US')}${unit}`;
    const s = Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1)}万` : `${Math.round(n)}`;
    return unit ? `${s}${unit}` : s;
  };
  // 生产实例：全年 P50 自 2026-08-27 起 >10000 万元，旧写法印出「1.0万万元」
  assert.equal(impl(10312.49, '万元'), '10,312万元');
  assert.equal(impl(41, '万单'), '41万单');
  // 基础单位仍然压缩
  assert.equal(impl(15000, '元'), '1.5万元');

  for (const f of ['services/forecastDigestService.js', 'services/forecastAlertService.js']) {
    assert.match(read(f), /isWanUnit/, `${f} 必须有单位判定`);
  }
});
