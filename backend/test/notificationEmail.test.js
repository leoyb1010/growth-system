/**
 * 通知中枢 + 邮件服务:纯函数层测试(不触库、不发网络)
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const emailService = require('../src/services/emailService');
const { _internal: notifInternal } = require('../src/services/notificationService');

test('emailService 未配置任何提供方时 isConfigured=false', () => {
  // 测试环境不应配置邮件凭证;若本机 env 里真配了,跳过该断言避免误报
  if (!process.env.SMTP_HOST && !process.env.CLAW_MAIL_APIKEY) {
    assert.equal(emailService.isConfigured(), false);
    assert.equal(emailService.provider(), null);
  }
});

test('提供方选择:claw 优先于 SMTP', () => {
  const path = require.resolve('../src/services/emailService');
  const saved = { CLAW_MAIL_APIKEY: process.env.CLAW_MAIL_APIKEY, CLAW_MAIL_USER: process.env.CLAW_MAIL_USER, SMTP_HOST: process.env.SMTP_HOST, SMTP_USER: process.env.SMTP_USER, SMTP_PASS: process.env.SMTP_PASS };
  try {
    process.env.CLAW_MAIL_APIKEY = 'ck_test_x';
    process.env.CLAW_MAIL_USER = 'bot@claw.163.com';
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_USER = 'u';
    process.env.SMTP_PASS = 'p';
    delete require.cache[path];
    const svc = require(path);
    assert.equal(svc.provider(), 'claw', '两者都配置时 claw 优先');
    assert.equal(svc.isConfigured(), true);

    delete process.env.CLAW_MAIL_APIKEY;
    delete process.env.CLAW_MAIL_USER;
    delete require.cache[path];
    const svc2 = require(path);
    assert.equal(svc2.provider(), 'smtp', '仅 SMTP 时回退 smtp');
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    delete require.cache[path];
    require(path); // 恢复模块缓存为真实 env 状态,避免影响后续测试
  }
});

test('emailService.sendMail 无收件人直接空跑,不触库不报错', async () => {
  const r = await emailService.sendMail({ to: [], subject: 'x', html: '<p>x</p>' });
  assert.equal(r.ok, false);
  assert.equal(r.skipped, true);
});

test('renderBasicEmail 转义 HTML,防注入', () => {
  const html = emailService.renderBasicEmail({
    title: '<script>alert(1)</script>',
    paragraphs: ['a<b>c'],
    items: [{ label: 'k&', value: '<img>' }],
  });
  assert.ok(!html.includes('<script>'), '标题必须被转义');
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('a&lt;b&gt;c'));
  assert.ok(html.includes('k&amp;'));
  assert.ok(html.includes('&lt;img&gt;'));
});

test('renderBasicEmail 级别配色区分', () => {
  const warn = emailService.renderBasicEmail({ title: 't', level: 'warning' });
  const crit = emailService.renderBasicEmail({ title: 't', level: 'critical' });
  const info = emailService.renderBasicEmail({ title: 't', level: 'info' });
  // 2026-08-23 品牌对齐后的行情台语义：critical/warning 坏消息=绿系、info=墨。
  // 旧断言锁的是 Tailwind 橙/红/蓝 —— 那套语义与产品相反（红=紧急）。
  assert.ok(warn.includes('#397356'));
  assert.ok(crit.includes('#1B6F49'));
  assert.ok(info.includes('#2A2E35'));
  assert.notEqual(warn, crit, '三档必须仍然可区分');
});

test('levelPass 按 min_level 过滤', () => {
  const { levelPass } = notifInternal;
  assert.equal(levelPass('info', 'info'), true);
  assert.equal(levelPass('info', 'warning'), false);
  assert.equal(levelPass('warning', 'warning'), true);
  assert.equal(levelPass('critical', 'warning'), true);
  assert.equal(levelPass('warning', 'critical'), false);
  // 未知取值按最低级兜底,不炸
  assert.equal(levelPass('weird', 'info'), true);
});

test('throttled 同 key 节流,无 key 不节流', async () => {
  // 2026-10 起节流戳落库（异步）；本用例未建表 → 走「数据库不可用退回进程内」路径，语义不变
  const { throttled } = notifInternal;
  const key = `test_${Date.now()}`;
  assert.equal(await throttled(null), false);
  assert.equal(await throttled(undefined), false);
  assert.equal(await throttled(key), false, '首次不节流');
  assert.equal(await throttled(key), true, '窗口内第二次被节流');
  assert.equal(await throttled(`${key}_other`), false, '不同 key 互不影响');
});
