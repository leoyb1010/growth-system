/**
 * 通知中枢 + 邮件服务:纯函数层测试(不触库、不发网络)
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const emailService = require('../src/services/emailService');
const { _internal: notifInternal } = require('../src/services/notificationService');

test('emailService 未配置 SMTP 时 isConfigured=false', () => {
  // 测试环境不应配置 SMTP;若本机 env 里真配了,跳过该断言避免误报
  if (!process.env.SMTP_HOST) assert.equal(emailService.isConfigured(), false);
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
  assert.ok(warn.includes('#F59E0B'));
  assert.ok(crit.includes('#DC2626'));
  assert.ok(info.includes('#3B5AFB'));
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

test('throttled 同 key 节流,无 key 不节流', () => {
  const { throttled } = notifInternal;
  const key = `test_${Date.now()}`;
  assert.equal(throttled(null), false);
  assert.equal(throttled(undefined), false);
  assert.equal(throttled(key), false, '首次不节流');
  assert.equal(throttled(key), true, '窗口内第二次被节流');
  assert.equal(throttled(`${key}_other`), false, '不同 key 互不影响');
});
