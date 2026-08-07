/**
 * POPO 推送服务:纯函数层测试(不发网络;未配置凭证时全部空跑)
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const popo = require('../src/services/popoService');

test('未配置凭证时 isConfigured=false,发送空跑', async () => {
  if (process.env.POPO_APP_KEY) return; // 本机 env 真配了则跳过,避免误报
  assert.equal(popo.isConfigured(), false);
  const r = await popo.sendTextSafe({ receiver: 'a@b.com', content: 'x' });
  assert.deepEqual(r, { ok: false, skipped: true });
  const admin = await popo.sendToAdmin('t', 'd');
  assert.deepEqual(admin, { ok: false, skipped: true });
});

test('truncateText 3000 字符硬限制(65338 不可重试,预先截断)', () => {
  const { truncateText } = popo._internal;
  assert.equal(truncateText('short'), 'short');
  const exact = 'x'.repeat(3000);
  assert.equal(truncateText(exact), exact, '恰好 3000 不截断');
  const long = 'x'.repeat(3500);
  const cut = truncateText(long);
  assert.equal(cut.length, 3000);
  assert.ok(cut.endsWith('…'), '截断以省略号结尾');
});

test('maskReceiver 日志脱敏', () => {
  const { maskReceiver } = popo._internal;
  assert.equal(maskReceiver('leo@corp.netease.com'), 'l***@corp.netease.com');
  assert.equal(maskReceiver('1234567890abc'), '123...abc');
  assert.equal(maskReceiver(''), '***');
});
