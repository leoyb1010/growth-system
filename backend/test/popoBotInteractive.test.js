const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter, once } = require('node:events');
const express = require('express');

Object.assign(process.env, {
  NODE_ENV: 'test', DB_DIALECT: 'sqlite', DB_STORAGE: ':memory:', AUDIT_MODE: '0',
  POPO_APP_KEY: 'test-key', POPO_APP_SECRET: 'test-app-secret', POPO_WEBHOOK_TOKEN: 'test-webhook-token',
  POPO_AES_KEY: '', POPO_INTERACTIVE_MODE: 'webhook', POPO_GROUP_READERS: '',
});
const db = require('../src/models');
const { periodAt } = require('../src/utils/projectPeriod');
const { yesterdayString } = require('../src/utils/businessDate');
const { generateToken } = require('../src/utils/jwt');
const guard = require('../src/utils/scopeGuard');
const popo = require('../src/services/popoService');
const incoming = require('../src/services/popoIncoming');
const bot = require('../src/services/popoBotService');
const ws = require('../src/services/popoWsService');
const delivery = require('../src/services/popoDeliveryService');
const orchestrator = require('../src/ai/services/aiOrchestrator');

const period = periodAt();
const sends = [];
let staff, admin, server, url;
let i = 0;
const account = (username, role, attrs = {}) => db.User.create({
  username, name: username, role, email: username + '@example.org', password_hash: 'fixture', ...attrs,
});
const sender = 'Staff@example.org';
const ask = async (text, email = sender, options = {}) => {
  const result = await bot.handleIncomingMessage({ senderEmail: email, text, messageId: 'm' + ++i, ...options });
  assert.ok(result.ok, JSON.stringify(result));
  const { content } = sends.at(-1);
  assert.doesNotMatch(content, /\*\*|###/);
  assert.ok(content.length <= 3000);
  return content;
};

test.before(async () => {
  test.mock.method(popo, 'sendTextSafe', async (args) => { sends.push(args); return { ok: true }; });
  await db.sequelize.sync({ force: true });
  const { id: dept_id } = await db.Department.create({ name: '甲部' });
  const other = await db.Department.create({ name: '乙部' });
  admin = await account('admin', 'admin');
  staff = await account('staff', 'dept_staff', { dept_id });
  await account('manager', 'dept_manager', { dept_id });
  await account('inactive', 'admin', { status: 'disabled' });
  await account('change', 'admin', { must_change_password: true });
  await account('missing', 'dept_staff');
  await account('duplicate', 'admin');
  await account('duplicate2', 'dept_staff', { email: 'DUPLICATE@example.org', dept_id });
  const base = { dept_id, ...period, type: '渠道合作', owner_name: '甲', management_mode: 'delivery', status: '风险', progress_pct: 45 };
  await db.Project.create({ ...base, name: 'Echo ASO', owner_user_id: staff.id, next_action: '确认试点' });
  await db.Project.create({ ...base, name: 'Echo 同事', status: '阻塞中' });
  await db.Project.create({ ...base, name: 'Echo 外部', dept_id: other.id, owner_user_id: staff.id });
  await db.sequelize.query("UPDATE projects SET updated_at = :ts", { replacements: { ts: new Date(Date.now() - 5 * 86400000) } });
  for (const [indicator_name, actual, dept] of [['GMV', 55, dept_id], ['净利润', 12, dept_id],
    ['CPS GMV', 777, dept_id], ['GMV', 909, other.id]]) {
    await db.Kpi.create({ ...period, dept_id: dept, indicator_name, actual, target: 100 });
  }
  await db.WeeklyReport.create({ week_start: '2026-10-05', week_end: '2026-10-11', content_json: {
    week_end: '2026-10-11', week_conclusion: '### 公司摘要 **全量**',
    kpi_summary: [{ dept_id, indicator: 'GMV', actual: 55, target: 100 }],
  } });
  for (const scope_id of [dept_id, other.id]) {
    await db.ForecastAlertEvent.create({ scope_id, scope_type: 'dept', title: '风险', message: '测试', rule_code: 'warn', level: 'warning' });
  }
  const ch = await db.CpsChannel.create({ name: '渠道甲', code: 'A' });
  const ch2 = await db.CpsChannel.create({ name: '渠道乙', code: 'B' });
  const p = await db.CpsProduct.create({ name: '产品甲', code: 'PA' });
  const p2 = await db.CpsProduct.create({ name: '产品乙', code: 'PB' });
  const bound = { cps_channel_id: ch.id, cps_product_ids: JSON.stringify([p.id]) };
  await account('channel', 'cps_channel_user', bound);
  await account('viewer', 'cps_channel_viewer', bound);
  await account('overlay', 'dept_staff', { dept_id, ...bound, cps_role: 'channel_user' });
  await account('broken', 'cps_channel_user', { ...bound, cps_product_ids: '!' });
  await account('unbound', 'cps_channel_user');
  await account('ops', 'cps_ops');
  for (const [channel_id, product_id, actual_amount] of [[ch.id, p.id, 321], [ch.id, p2.id, 888], [ch2.id, p.id, 999]]) {
    await db.CpsDailyMetric.create({ channel_id, product_id, stat_date: yesterdayString(), actual_amount,
      new_sign_count: 12, renewal_count: 5, new_refund_count: 1, renewal_refund_count: 2 });
    await db.CpsAlertEvent.create({ channel_id, product_id, rule_code: 'test', level: 'warning', title: '金额 321', message: 'secret' });
  }
  const app = await db.AsoProduct.create({ name: '应用', code: 'demo' });
  for (const rank of [2, 5]) {
    const word = await db.AsoKeyword.create({ product_id: app.id, keyword: '测试词' + rank });
    await db.AsoDailyKeywordMetric.create({ product_id: app.id, keyword_id: word.id, current_rank: rank,
      stat_date: '2026-05-05', today_volume: 80, is_t3: rank <= 3 });
  }
  const http = express();
  http.use(express.json({ verify(req, res, buf) { req.popoRawBody = buf.toString(); } }));
  http.use('/api/popo', require('../src/routes/popoRoutes'));
  server = http.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + server.address().port + '/api/popo';
  guard._internal.reset();
  guard._internal.setMode('enforce');
});
test.after(async () => {
  ws.stop();
  server?.close();
  guard._internal.setMode(null);
  await db.sequelize.close();
  assert.equal(guard.snapshot().total, 0, JSON.stringify(guard.snapshot()));
});
test.afterEach(() => {
  Object.assign(process.env, { POPO_AES_KEY: '', POPO_GROUP_READERS: '', POPO_INTERACTIVE_MODE: 'webhook',
    POPO_WEBHOOK_TOKEN: 'test-webhook-token', AUDIT_MODE: '0' });
});

test('帮助、大小写邮箱、实时角色和账号状态，私聊忽略客户端指定的其他收件人', async () => {
  for (const text of ['?', 'help', '帮助']) assert.match(await ask(text), /查项目 Echo/);
  for (const name of ['unknown', 'inactive', 'duplicate']) assert.match(await ask('大盘', name + '@example.org'), /邮箱/);
  assert.match(await ask('看大盘', 'missing@example.org'), /无权/);
  assert.match(await ask('看大盘', 'change@example.org'), /修改初始密码/);
  const summary = await ask('GMV 进度', sender, { receiver: 'other@example.org' });
  assert.equal(sends.at(-1).receiver, sender);
  assert.match(summary, /时间进度.*\n\nGMV.*55万元.*\n完成 55%[\s\S]+净利润.*12万元/);
  assert.doesNotMatch(summary, /909|777/);
  assert.match(await ask('本季业绩', 'admin@example.org'), /964万元/);
  await staff.update({ status: 'disabled' });
  assert.match(await ask('看大盘'), /邮箱/);
  await staff.update({ status: 'active' });
});

test('项目字面搜索、风险与三天未更新列表严格区分本人、同事和跨部门项目', async () => {
  for (const text of ['今日待办', '今日待更新', '谁没更新', '风险项目', '查项目 echo', '项目 ASO']) {
    const result = await ask(text);
    assert.match(result, /Echo ASO.*风险[\s\S]+45%[\s\S]+确认试点[\s\S]+更新于/);
    assert.doesNotMatch(result, /同事|外部/);
  }
  assert.match(await ask('查项目 %'), /没有匹配/);
  assert.match(await ask('阻塞项目'), /没有匹配/);
  assert.match(await ask('阻塞项目', 'manager@example.org'), /Echo 同事/);
  assert.doesNotMatch(await ask('风险项目', 'manager@example.org'), /外部/);
  assert.match(await ask('风险项目', 'admin@example.org'), /外部/);
});

test('CPS 叠加权限、产品和渠道白名单同时作用于流水和预警，只读账号不取金额', async () => {
  for (const email of ['channel@example.org', 'overlay@example.org']) {
    const reply = await ask('昨日 CPS', email);
    assert.match(reply, /实收.*321 元[\s\S]+新签 12 单 · 续费 5 单[\s\S]+退款 3 单[\s\S]+预警.*1 条/);
    assert.doesNotMatch(reply, /888|999/);
  }
  const viewer = await ask('渠道预警', 'viewer@example.org');
  assert.match(viewer, /新签 12 单/);
  assert.doesNotMatch(viewer, /321|实收|元|secret/);
  for (const email of [sender, 'broken@example.org', 'unbound@example.org']) assert.match(await ask('连包数据', email), /无权/);
  assert.match(await ask('昨日实收', 'admin@example.org'), /2,208 元/);
});

test('ASO 最近有数日与 T3 到榜率、经营预测与可见周报摘要', async () => {
  const aso = await ask('关键词到榜', 'admin@example.org');
  assert.match(aso, /2026-05-05[\s\S]+50%[\s\S]+160[\s\S]+测试词2/);
  assert.match(await ask('ASO 数据'), /无权/);
  const forecast = await ask('全年预测');
  assert.match(forecast, /全年预计收官[\s\S]+GMV.*万元[\s\S]+净利润.*万元[\s\S]+未确认预测告警.*1 条/);
  assert.match(await ask('预测告警', 'admin@example.org'), /告警.*2 条/);
  const weekly = await ask('本周周报');
  assert.match(weekly, /第 1 期[\s\S]+2026-10-05[\s\S]+55%/);
  assert.doesNotMatch(weekly, /全量/);
  assert.match(await ask('最新周报', 'admin@example.org'), /公司摘要 全量/);
  assert.match(await ask('最新周报', 'channel@example.org'), /无权/);
});

test('AI 上下文取自数据库，禁止仅有 CPS 权限的用户调用核心问答，异常与 mock 降级', async t => {
  const llm = require('../src/ai/services/aiLLMProvider');
  const enabled = t.mock.method(llm, 'isAvailable', () => false);
  let context;
  const mock = t.mock.method(orchestrator, 'handleChat', async params => {
    context = params.currentUser;
    return { answer: '### **回答**\n' + '字'.repeat(4010) };
  });
  const text = await ask('本周值得优先推进什么？');
  assert.equal(context.id, staff.id);
  assert.equal(context.dataScopeType, 'self');
  assert.equal(context.deptId, staff.dept_id);
  assert.equal(text.length, 3000);
  assert.ok(text.startsWith('回答') && text.endsWith('…'));
  assert.match(await ask('怎么看趋势？', 'ops@example.org'), /昨日 CPS/);
  enabled.mock.mockImplementation(() => true);
  const summaryOnly = t.mock.method(llm, 'chatText', async ({ userPrompt }) => userPrompt);
  const scoped = await ask('帮我分析一下', 'ops@example.org');
  assert.match(scoped, /昨日 CPS/);
  assert.doesNotMatch(scoped, /Echo|部门大盘/);
  assert.equal(summaryOnly.mock.callCount(), 1);
  assert.match(await ask('问'.repeat(2001)), /2000/);
  assert.equal(mock.mock.callCount(), 1);
  mock.mock.mockImplementation(async () => { throw new Error('unavailable'); });
  assert.match(await ask('如何推进工作？'), /今日待办[\s\S]+帮助/);
  mock.mock.mockImplementation(async () => ({ isMock: true, answer: '虚构数据' }));
  assert.match(await ask('怎么看趋势？'), /经营进度[\s\S]+帮助/);
});

test('并发重试只答一次，过期释放，群聊按原 sessionId 回复且未经授权不暴露数据', async () => {
  const before = sends.length;
  const msg = { senderEmail: sender, chatType: 'group', receiver: 's1', text: '大盘', messageId: 'same' };
  await Promise.all([bot.handleIncomingMessage(msg), bot.handleIncomingMessage(msg)]);
  assert.equal(sends.length, before + 1);
  assert.equal(sends.at(-1).receiver, 's1');
  assert.match(sends.at(-1).content, /私聊/);
  process.env.POPO_GROUP_READERS = JSON.stringify({ s1: [sender] });
  assert.match(await ask('看大盘', sender, { chatType: 'group', receiver: 's1' }), /55万元/);
  const now = Date.now();
  assert.equal(bot._internal.claim('ttl', now), true);
  assert.equal(bot._internal.claim('ttl', now + 1), false);
  assert.equal(bot._internal.claim('ttl', now + 600001), true);
});

test('对话回复复用送达账本，跨进程按原消息去重，审计模式不外发', async () => {
  let n = 0;
  const deliver = (key, target = sender) => delivery.deliver({
    receiver: sender, policy: { kind: 'interactive_reply', key, target },
    transport: async () => ({ messageId: 'out' + ++n }), now: new Date('2027-02-08T01:00:00Z'),
  });
  await deliver('first'); await deliver('first'); await deliver('second'); await deliver('bad', 'another@example.org');
  process.env.AUDIT_MODE = '1';
  await deliver('third');
  assert.equal(n, 2);
});

const key = crypto.randomBytes(32);
const encoded = key.toString('base64').slice(0, -1);
function encrypt(text, appKey) {
  let data = Buffer.from(text);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
  if (appKey) {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    data = Buffer.concat([crypto.randomBytes(16), size, data, Buffer.from(appKey)]);
    const padding = 32 - data.length % 32;
    data = Buffer.concat([data, Buffer.alloc(padding, padding)]);
    cipher.setAutoPadding(false);
  }
  return Buffer.concat([cipher.update(data), cipher.final()]).toString('base64');
}
function sign(payload = '', when = Date.now()) {
  const timestamp = String(Math.floor(when / 1000));
  const nonce = 'testing';
  const signature = crypto.createHash('sha1').update(['test-webhook-token', timestamp, nonce, payload].sort().join('')).digest('hex');
  return new URLSearchParams({ timestamp, nonce, signature });
}
function post(body, query) {
  return fetch(url + '/webhook?' + query, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const event = { eventType: 'IM_P2P_TO_ROBOT_MSG', eventData: { from: sender, uuid: 'event-id', msgType: 1, notify: '帮助' } };

test('Webhook URL 验证、未配置令牌、陈旧签名、篡改及未签入正文的事件', async () => {
  const get = query => fetch(url + '/webhook?' + query + '&echostr=ping');
  assert.equal(await (await get(sign())).text(), 'ping');
  assert.deepEqual(await (await post({ challenge: 'abc' }, sign('abc'))).json(), { challenge: 'abc' });
  assert.equal((await get('signature=fake')).status, 403);
  assert.equal((await get(sign('', Date.now() - 601000))).status, 403);
  assert.equal((await post(event, sign())).status, 403);
  assert.equal((await post({ ...event, messageId: 'changed' }, sign(JSON.stringify(event)))).status, 403);
  assert.equal((await post(event, sign(JSON.stringify(event)))).status, 200);
  process.env.POPO_WEBHOOK_TOKEN = '';
  assert.equal((await get(sign())).status, 503);
  process.env.POPO_INTERACTIVE_MODE = 'websocket';
  assert.equal((await get(sign())).status, 404);
});

test('AES-256-CBC 原始和带长度封装往返，拒绝错应用、明文降级和篡改，群聊只回 sessionId', async () => {
  process.env.POPO_AES_KEY = encoded;
  for (const audience of [null, 'test-key']) {
    const cipher = encrypt(JSON.stringify({ challenge: '你好' }), audience);
    assert.deepEqual(await (await post({ encrypt: cipher }, sign(cipher))).json(), { challenge: '你好' });
  }
  const wrong = encrypt(JSON.stringify(event), 'other-key');
  assert.equal((await post({ encrypt: wrong }, sign(wrong))).status, 400);
  assert.equal((await post(event, sign(JSON.stringify(event)))).status, 403);
  const group = { eventType: 'IM_CHAT_TO_ROBOT_AT_MSG', eventData: { from: sender, uuid: 'group-test', notify: '@助手 帮助', sessionId: 'g1' } };
  const cipher = encrypt(JSON.stringify(group), 'test-key');
  assert.equal((await post({ encrypt: cipher + 'a' }, sign(cipher))).status, 403);
  const echo = encrypt('echo-ok', 'test-key');
  const echoQuery = value => {
    const params = sign(value);
    params.set('msg_signature', params.get('signature'));
    params.set('echostr', value);
    return fetch(url + '/webhook?' + params);
  };
  assert.equal(await (await echoQuery(echo)).text(), 'echo-ok');
  assert.equal((await echoQuery(cipher)).status, 400);
  const reply = await post({ encrypt: cipher }, sign(cipher));
  assert.equal(reply.status, 200);
  assert.equal(await reply.text(), 'OK');
  await tick();
  assert.equal(sends.at(-1).receiver, 'g1');
  assert.match(sends.at(-1).content, /增长业务助手/);
});

test('POPO 机器人后台 32 位 aesKey（前 16 位 key、后 16 位 IV）可解密长连接事件', () => {
  const raw = Buffer.from('hyD3BykByAWBMCwrk8YAE1GQH8HScHiA');
  const cipher = crypto.createCipheriv('aes-128-cbc', raw.subarray(0, 16), raw.subarray(16, 32));
  const text = JSON.stringify(event);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]).toString('base64');
  assert.equal(incoming.aesKeyValid(raw.toString('utf8')), true);
  assert.equal(incoming.decrypt(encrypted, { aesKey: raw.toString('utf8'), appKey: 'test-key' }), text);
  assert.throws(() => incoming.decrypt(encrypted + 'a', { aesKey: raw.toString('utf8') }), /invalid ciphertext/);
});

test('仅登录管理员可查状态，不返回凭证、明文地址参数、用户身份或消息', async () => {
  process.env.APP_PUBLIC_URL = 'https://example.invalid/private?token=test-app-secret';
  const status = user => fetch(url + '/status', { headers: user ? { Authorization: 'Bearer ' + generateToken({ id: user.id }) } : {} });
  assert.equal((await status()).status, 401);
  assert.equal((await status(staff)).status, 403);
  const result = await (await status(admin)).json();
  assert.equal(result.data.mode, 'webhook');
  assert.equal(result.data.webhook.url, 'https://example.invalid/api/popo/webhook');
  assert.ok(result.data.webhook.ready && result.data.interactions.sent > 0);
  assert.doesNotMatch(JSON.stringify(result), /test-key|test-app-secret|test-webhook-token|example.org|Echo/);
});

test('STOMP 显式启用、一次性令牌、订阅、分帧、双通道去重、重连与关闭', async t => {
  class Socket extends EventEmitter {
    constructor(url) { super(); this.url = url; this.out = []; Socket.instance = this; }
    send(frame) { this.out.push(frame); }
    terminate() { this.emit('close'); }
  }
  const auth = t.mock.method(popo, 'getOnceToken', async () => ({ onceToken: 'once', robotUid: 'abc' }));
  assert.equal(ws.start(Socket), false);
  assert.equal(auth.mock.callCount(), 0);
  process.env.POPO_INTERACTIVE_MODE = 'both';
  process.env.POPO_AES_KEY = encoded;
  assert.equal(ws.start(Socket), true);
  await tick();
  const s = Socket.instance;
  assert.equal(s.url.searchParams.get('auth_token'), 'once');
  s.emit('open');
  s.emit('message', 'CONNECTED\nversion:1.2\n\n\0');
  assert.match(s.out[0], /CONNECT\n.*\n.*\nheart-beat:10000,10000/);
  assert.match(s.out[1], /SUBSCRIBE[\s\S]+\/robots\/msg\/OpenClaw\/abc/);
  const before = sends.length;
  const data = { ...event, eventData: { ...event.eventData, uuid: 'shared-id' } };
  const cipher = encrypt(JSON.stringify(data));
  const payload = JSON.stringify({ messageType: 'ROBOT_EVENT', messageId: 'envelope', data: { encrypt: cipher } });
  s.emit('message', 'MESSAGE\n\n' + payload.slice(0, 40));
  s.emit('message', payload.slice(40) + '\0\n');
  await tick();
  assert.equal(sends.length, before + 1);
  assert.equal((await post({ encrypt: cipher }, sign(cipher))).status, 200);
  await tick();
  assert.equal(sends.length, before + 1);
  s.emit('close');
  assert.equal(ws.status().reconnecting, true);
  ws.stop();
  assert.equal(ws.status().reconnecting, false);
  assert.equal(incoming.parseWsEvent('{"messageType":"MANAGEMENT"}', incoming.config()), null);
});

test('一次性令牌失效只刷新一次，心跳和身份凭证不混入推送正文', async t => {
  const calls = [];
  let tokens = 0;
  popo._internal._resetTokenCache();
  t.mock.method(require('axios'), 'post', async (endpoint, body, options) => {
    calls.push({ endpoint, body, options });
    if (endpoint.endsWith('/token')) {
      return { data: { errcode: 0, data: { accessToken: 'test-access-' + ++tokens, accessExpiredAt: Date.now() + 3600000 } } };
    }
    if (endpoint.endsWith('/im/onceToken/get')) {
      return { data: tokens === 1 ? { errcode: 42001 } : { errcode: 0, data: { onceToken: 'only-once', robotUid: 'robot' } } };
    }
    return { data: { errcode: 0, data: { msgInfo: { delivered: 'outgoing' } } } };
  });
  assert.deepEqual(await popo.getOnceToken(), { onceToken: 'only-once', robotUid: 'robot' });
  assert.equal(tokens, 2);
  assert.equal(calls[3].options.headers['Open-Access-Token'], 'test-access-2');
  const response = await popo.sendText({ receiver: sender, content: '测试纯文本',
    policy: { kind: 'interactive_reply', target: sender, key: 'real-transport' } });
  assert.equal(response.messageId, 'outgoing');
  assert.deepEqual(calls.at(-1).body, { receiver: sender, msgType: 'text', message: { content: '测试纯文本' } });
  popo._internal._resetTokenCache();
});
