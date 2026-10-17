/**
 * 调度可观测 + 失败重试 + 死信（2026-10-17 §5.5 / L8 / L9 / 迁移 024）
 * ------------------------------------------------------------------
 * 锁死：
 *   · runOnce 记 attempts / started_at / finished_at / duration_ms / last_error；
 *   · 失败按 5/10/20 分钟（测试里缩成毫秒）在同一 run key 上重试，最多 3 次，用尽标 dead + 管理员告警一次；
 *   · dead 之后同一 key 不再执行；旧语义「failed 5 分钟后可被重抢」保留，5 分钟内不重抢 —— 不重复执行；
 *   · options.retry === false 维持旧行为（只记 failed，不重试、不 dead）；
 *   · 心跳：开始 / 成功 / 失败各 ping 一次，未配置不发；
 *   · 下次执行时间、GET /api/system/scheduled-runs 只读接口（requireAdmin）；
 *   · 启动补偿清理走同一把锁、03:30 之前不补；运维表按保留期清理（仍被草稿引用的 agent_requests 不删）；
 *   · 迁移 024a / 024b 幂等，数据小修只动点名的行。
 */
process.env.DB_DIALECT = 'sqlite'; process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test'; process.env.AUDIT_MODE = '0';
delete process.env.HEARTBEAT_BASE_URL; delete process.env.HEARTBEAT_SLUG_PREFIX;
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { Sequelize } = require('sequelize');
const m = require('../src/models');
const safeCron = require('../src/services/safeCron');
const adminAlert = require('../src/services/adminAlertService');
const heartbeat = require('../src/utils/heartbeat');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('等待超时');
    await sleep(10);
  }
}
const row = (key) => m.ScheduledRun.findByPk(key);
const keyOf = (name) => `${name}:${require('../src/utils/businessDate').todayString()}`;

const alerts = [];
const origNotify = adminAlert.notifyAdmin;
test.before(async () => {
  await m.sequelize.sync({ force: true });
  adminAlert.notifyAdmin = async (key, title, detail) => { alerts.push({ key, title, detail }); return true; };
});
test.after(async () => {
  adminAlert.notifyAdmin = origNotify;
  safeCron.__private.cancelRetries();
  safeCron.__private.setRetryDelays(null);
  await m.sequelize.close();
});

test('成功一次：attempts=1，开始/结束时间与耗时落库', async () => {
  const r = await safeCron.runOnce('obs-ok', async () => { await sleep(5); return 42; });
  assert.equal(r, 42);
  const rec = await row(keyOf('obs-ok'));
  assert.equal(rec.status, 'done');
  assert.equal(rec.attempts, 1);
  assert.ok(rec.started_at && rec.finished_at);
  assert.ok(rec.duration_ms >= 0);
  assert.equal(rec.last_error, null);
});

test('失败后在同一 run key 上自动重试，第 3 次成功即 done；last_error 留着最后一次错误', async () => {
  safeCron.__private.setRetryDelays([15, 15, 15]);
  let n = 0;
  const body = async () => { n += 1; if (n < 3) throw new Error(`第${n}次挂了`); return 'ok'; };
  await assert.rejects(safeCron.runOnce('obs-retry', body), /第1次挂了/);
  const rec = await waitFor(async () => { const x = await row(keyOf('obs-retry')); return x && x.status === 'done' && x; });
  assert.equal(n, 3);
  assert.equal(rec.attempts, 3);
  assert.equal(rec.last_error, '第2次挂了');
  assert.equal(safeCron.__private.pendingRetries(), 0);
});

test('重试用尽（1+3 次）标 dead、告警一次；之后同一 key 不再执行', async () => {
  safeCron.__private.setRetryDelays([10, 10, 10]);
  alerts.length = 0;
  let n = 0;
  await assert.rejects(safeCron.runOnce('obs-dead', async () => { n += 1; throw new Error('一直坏'); }));
  const rec = await waitFor(async () => { const x = await row(keyOf('obs-dead')); return x && x.status === 'dead' && x; });
  await sleep(50);
  assert.equal(n, 4, '首次 + 3 次重试');
  assert.equal(rec.attempts, 4);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].key, /^scheduled_run_dead:/);
  assert.match(alerts[0].detail, /一直坏/);
  const again = await safeCron.runOnce('obs-dead', async () => { n += 1; });
  assert.deepEqual(again, { skipped: true, status: 'dead' });
  assert.equal(n, 4);
});

test('兼容旧语义：failed 5 分钟内不重抢、超过 5 分钟可重抢一次；重抢次数也计入 attempts', async () => {
  safeCron.__private.setRetryDelays([60000, 60000, 60000]);
  const fresh = keyOf('obs-legacy-fresh');
  const stale = keyOf('obs-legacy-stale');
  await m.ScheduledRun.bulkCreate([{ key: fresh, status: 'failed' }, { key: stale, status: 'failed' }]);
  const old = new Date(Date.now() - 10 * 60000).toISOString().replace('T', ' ').replace('Z', ' +00:00');
  await m.sequelize.query('UPDATE scheduled_runs SET updated_at = :old WHERE key = :k', { replacements: { old, k: stale } });
  let n = 0;
  assert.deepEqual(await safeCron.runOnce('obs-legacy-fresh', async () => { n += 1; }), { skipped: true, status: 'failed' });
  await safeCron.runOnce('obs-legacy-stale', async () => { n += 1; });
  assert.equal(n, 1);
  assert.equal((await row(stale)).attempts, 1, '存量行 attempts 从 0 起算');
  assert.equal((await row(stale)).status, 'done');
});

test('失败后等待重试期间，别的调用方（如启动补偿）5 分钟内来抢会被跳过 —— 不重复执行', async () => {
  safeCron.__private.setRetryDelays([40, 40, 40]);
  let n = 0;
  const body = async () => { n += 1; if (n === 1) throw new Error('first'); };
  await assert.rejects(safeCron.runOnce('obs-race', body));
  const r = await safeCron.runOnce('obs-race', body);
  assert.deepEqual(r, { skipped: true, status: 'failed' });
  await waitFor(async () => { const x = await row(keyOf('obs-race')); return x && x.status === 'done'; });
  await sleep(100);
  assert.equal(n, 2, '只有自动重试那一次');
});

test('retry:false 保持旧行为：只记 failed，不排重试、不进 dead', async () => {
  safeCron.__private.setRetryDelays([10, 10, 10]);
  await assert.rejects(safeCron.runOnce('obs-noretry', async () => { throw new Error('x'); }, { retry: false }));
  assert.equal(safeCron.__private.pendingRetries(), 0);
  await sleep(40);
  const rec = await row(keyOf('obs-noretry'));
  assert.equal(rec.status, 'failed');
  assert.equal(rec.attempts, 1);
});

test('心跳：开始/成功/失败各一次（带前缀）；未配置时不发；AUDIT_MODE=1 不发', async () => {
  const hits = [];
  const server = http.createServer((req, res) => { hits.push(req.url); res.end('OK'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    process.env.HEARTBEAT_BASE_URL = `http://127.0.0.1:${server.address().port}/hb/`;
    process.env.HEARTBEAT_SLUG_PREFIX = 'gs-';
    safeCron.__private.setRetryDelays([]);
    await safeCron.runOnce('30 3 * * *', async () => 'ok');
    await assert.rejects(safeCron.runOnce('30 18 * * *', async () => { throw new Error('boom'); }));
    await waitFor(() => hits.length >= 4);
    assert.deepEqual(hits.sort(), ['/hb/gs-daily-cleanup', '/hb/gs-daily-cleanup/start', '/hb/gs-forecast-daily/fail', '/hb/gs-forecast-daily/start'].sort());
    process.env.AUDIT_MODE = '1';
    assert.equal(await heartbeat.success('daily-cleanup'), false);
    process.env.AUDIT_MODE = '0';
    assert.equal(heartbeat.__private.urlFor('bad slug!'), '', '非法 slug 不拼地址');
  } finally {
    delete process.env.HEARTBEAT_BASE_URL; delete process.env.HEARTBEAT_SLUG_PREFIX;
    server.close();
  }
  assert.equal(heartbeat.enabled(), false);
  assert.equal(await heartbeat.fail('daily-cleanup'), false, '未配置时 no-op');
});

test('心跳超时 5 秒且绝不抛错（连不上也只返回 false）', async () => {
  assert.equal(heartbeat.__private.TIMEOUT_MS, 5000);
  process.env.HEARTBEAT_BASE_URL = 'http://127.0.0.1:9';
  try { assert.equal(await heartbeat.start('x'), false); } finally { delete process.env.HEARTBEAT_BASE_URL; }
});

test('下次执行时间：上海时区，日/周/一天多次的表达式', () => {
  const { nextRunAt } = safeCron;
  // 2026-10-17 08:00 上海（周六）
  assert.equal(nextRunAt('30 3 * * *', new Date('2026-10-17T00:00:00Z'), 'Asia/Shanghai').toISOString(), '2026-10-17T19:30:00.000Z');
  // 周五 17:00 上海 → 当天 18:00
  assert.equal(nextRunAt('0 18 * * 5', new Date('2026-10-16T09:00:00Z'), 'Asia/Shanghai').toISOString(), '2026-10-16T10:00:00.000Z');
  // 周五 18:00 整点已过 → 下周五
  assert.equal(nextRunAt('0 18 * * 5', new Date('2026-10-16T10:00:00Z'), 'Asia/Shanghai').toISOString(), '2026-10-23T10:00:00.000Z');
  assert.equal(nextRunAt('10 12,15 * * *', new Date('2026-10-17T04:30:00Z'), 'Asia/Shanghai').toISOString(), '2026-10-17T07:10:00.000Z');
  assert.equal(nextRunAt('0 9 * * 1', new Date('2026-10-17T04:30:00Z'), 'Asia/Shanghai').toISOString(), '2026-10-19T01:00:00.000Z');
  assert.equal(nextRunAt('not a cron'), null);
});

test('GET /api/system/scheduled-runs：只读，管理员才可访问；任务带最近状态与下次执行时间', async () => {
  safeCron.__private.registry.set('40 9 * * *', { pattern: '40 9 * * *', timezone: 'Asia/Shanghai', slug: 'work-reminder', label: '工作日报' });
  await m.ScheduledRun.create({ key: '10 12,15 * * *@12:10:2026-10-16', status: 'done', attempts: 1 });
  const data = await safeCron.listScheduledRuns({ now: new Date('2026-10-17T00:00:00Z') });
  assert.ok(data.runs.length > 0 && data.runs.length <= 200);
  const slotRun = data.runs.find((r) => r.key === '10 12,15 * * *@12:10:2026-10-16');
  assert.equal(slotRun.name, '10 12,15 * * *@12:10');
  assert.equal(slotRun.day, '2026-10-16');
  assert.equal(slotRun.slug, 'work-reminder-retry');
  const reg = data.tasks.find((t) => t.pattern === '40 9 * * *');
  assert.equal(reg.registered, true);
  assert.equal(new Date(reg.next_run_at).toISOString(), '2026-10-17T01:40:00.000Z');
  const retryTask = data.tasks.find((t) => t.pattern === '10 12,15 * * *');
  assert.equal(retryTask.last.key, '10 12,15 * * *@12:10:2026-10-16');
  assert.deepEqual(data.retry_policy, { delays_minutes: [], max_attempts: 1 });

  const ctrl = require('../src/controllers/scheduledRunController');
  let body = null;
  await ctrl.list({ query: {} }, { json(b) { body = b; return this; }, status() { return this; } });
  assert.equal(body.code, 0);
  assert.ok(Array.isArray(body.data.runs));

  const src = fs.readFileSync(path.join(__dirname, '../src/routes/index.js'), 'utf8');
  assert.match(src, /router\.get\('\/system\/scheduled-runs', \.\.\.auth, requireAdmin, require\('\.\.\/controllers\/scheduledRunController'\)\.list\);/);
  const { requireAdmin } = require('../src/middleware/auth');
  let status = 0; let nexted = false;
  requireAdmin({ user: { roleLevel: 2 }, access: { role: 'dept_staff' } }, { status(c) { status = c; return this; }, json() { return this; } }, () => { nexted = true; });
  assert.equal(nexted, false);
  assert.equal(status, 403);
});

test('启动补偿清理（L8）：与 03:30 定时共用同一 key；03:30 前不补；当天已完成则跳过；错过才补跑', async () => {
  const cronService = require('../src/services/cronService');
  const { runStartupCleanupCompensation } = cronService._internal;
  const worker = require('../src/services/backupWorkerService');
  const origOffsite = worker.runOffsiteBackup;
  let offsite = 0;
  worker.runOffsiteBackup = async () => { offsite += 1; return 'stub'; };
  try {
    // 2026-10-17 02:00 上海
    const before = await runStartupCleanupCompensation(new Date('2026-10-16T18:00:00Z'));
    assert.deepEqual(before, { skipped: true, reason: 'before-0330' });
    await m.ScheduledRun.destroy({ where: { key: keyOf('30 3 * * *') } });
    const ran = await runStartupCleanupCompensation(new Date('2026-10-17T02:00:00Z'));
    assert.equal(offsite, 1, '错过 03:30 才补跑');
    assert.ok(ran && typeof ran === 'object' && !ran.skipped);
    assert.equal((await row(keyOf('30 3 * * *'))).status, 'done');
    const again = await runStartupCleanupCompensation(new Date('2026-10-17T02:00:00Z'));
    assert.equal(again.skipped, true);
    assert.equal(offsite, 1, '当天已完成：再重启也不跑第二遍');
    const src = fs.readFileSync(path.join(__dirname, '../src/services/cronService.js'), 'utf8');
    assert.doesNotMatch(src, /setTimeout\(\(\) => \{\s*console\.log\([^)]*启动后首次清理[^)]*\);\s*runDailyCleanup\(\);/, '不能再无锁直调');
  } finally { worker.runOffsiteBackup = origOffsite; }
});

test('运维表保留期清理（L9）：只删超期行；仍被草稿引用的 agent_requests、running 的 scheduled_runs 保留', async () => {
  const { cleanupOpsTables } = require('../src/services/cronService')._internal;
  const ago = (d) => new Date(Date.now() - d * 86400000).toISOString().replace('T', ' ').replace('Z', ' +00:00');
  const setCreated = (table, where, d) => m.sequelize.query(`UPDATE ${table} SET created_at = :t WHERE ${where}`, { replacements: { t: ago(d) } });
  await m.AiCallLog.bulkCreate([{ task_type: 'old', provider: 'x', success: true }, { task_type: 'new', provider: 'x', success: true }]);
  await setCreated('ai_call_logs', "task_type = 'old'", 181);
  const [kept, gone] = await m.AgentRequest.bulkCreate([{ provider: 'p', raw_text: 'keep', status: 'done' }, { provider: 'p', raw_text: 'gone', status: 'done' }]);
  await setCreated('agent_requests', '1 = 1', 91);
  await m.User.create({ id: 1, username: 'u1', name: 'U', role: 'admin', password_hash: 'x' });
  await m.AgentOperationDraft.create({ request_id: kept.id, user_id: 1, operation_type: 'x', payload: {}, preview_text: 'p', confirm_code: 'c', expires_at: new Date() });
  await m.ScheduledRun.bulkCreate([{ key: 'old-done:2026-01-01', status: 'done' }, { key: 'old-running:2026-01-01', status: 'running' }]);
  await setCreated('scheduled_runs', "key LIKE 'old-%'", 91);
  await m.NotificationDelivery.bulkCreate([{ key: 'nd-old', receiver_hash: 'h', category: 'c', status: 'sent' }, { key: 'nd-new', receiver_hash: 'h', category: 'c', status: 'sent' }]);
  await setCreated('notification_deliveries', "key = 'nd-old'", 181);

  const out = await cleanupOpsTables((n) => new Date(Date.now() - n * 86400000));
  assert.deepEqual(out, { ai_call_logs: 1, agent_requests: 1, scheduled_runs: 1, notification_deliveries: 1 });
  assert.ok(await m.AgentRequest.findByPk(kept.id), '被草稿引用的请求保留');
  assert.equal(await m.AgentRequest.findByPk(gone.id), null);
  assert.ok(await row('old-running:2026-01-01'));
  assert.ok(await m.NotificationDelivery.findByPk('nd-new'));
});

test('迁移 024a/024b：存量表补列幂等；数据小修只动点名的行，重放零变化', async () => {
  const { helpers } = require('../src/migrations/run');
  const list = require('../src/migrations/migrations');
  const m024a = list.find((x) => x.id === '024a_scheduled_runs_observability');
  const m024b = list.find((x) => x.id === '024b_ops_data_fixes');
  const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  const q = (sql, replacements) => db.query(sql, { replacements }).then(([rows]) => rows);
  try {
    assert.equal(await m024a.up(db, helpers), false, '全新库表不存在：不记账，交给 sync');
    await q('CREATE TABLE `scheduled_runs` (`key` VARCHAR(160) PRIMARY KEY, `status` VARCHAR(16) NOT NULL, `created_at` DATETIME NOT NULL, `updated_at` DATETIME NOT NULL)');
    await q("INSERT INTO scheduled_runs VALUES ('30 3 * * *:2026-10-16','running','2026-10-15 19:30:00.057 +00:00','2026-10-15 19:30:00.057 +00:00')");
    await q("INSERT INTO scheduled_runs VALUES ('fresh:2099-01-01','running',:t,:t)", { t: new Date().toISOString().replace('T', ' ').replace('Z', ' +00:00') });
    await q("INSERT INTO scheduled_runs VALUES ('done:2026-10-15','done','2026-10-15 01:00:00.000 +00:00','2026-10-15 01:00:00.000 +00:00')");
    await q('CREATE TABLE cps_snapshots (id INTEGER PRIMARY KEY, metric_id INTEGER, stat_date DATE NOT NULL, payload_json TEXT)');
    await q("INSERT INTO cps_snapshots VALUES (6,4,'Invalid date','{}'),(7,5,'2026-10-01','{}')");
    await q('CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT)');
    await q("INSERT INTO users VALUES (5,'yuanbo'),(9,'other')");
    await q('CREATE TABLE kpis (id INTEGER PRIMARY KEY, year INTEGER, quarter TEXT, owner_user_id INTEGER, deleted_at DATETIME)');
    await q("INSERT INTO kpis VALUES (36,2026,'Q4',NULL,NULL),(40,2026,'Q4',NULL,NULL),(6,2026,'Q4',9,NULL),(35,2026,'Q4',NULL,'2026-10-10'),(1,2026,'Q3',NULL,NULL)");
    await q('CREATE TABLE cps_channels (id INTEGER PRIMARY KEY, upload_token VARCHAR(64))');
    await q("INSERT INTO cps_channels VALUES (1,'aaaa'),(2,NULL)");

    for (let i = 0; i < 2; i += 1) {
      await m024a.up(db, helpers);
      await m024b.up(db, helpers);
    }
    const cols = (await q('PRAGMA table_info(scheduled_runs)')).map((c) => c.name);
    for (const c of ['attempts', 'last_error', 'started_at', 'finished_at', 'duration_ms']) assert.ok(cols.includes(c), c);
    const runs = Object.fromEntries((await q('SELECT key, status, last_error, attempts FROM scheduled_runs')).map((r) => [r.key, r]));
    assert.equal(runs['30 3 * * *:2026-10-16'].status, 'failed');
    assert.match(runs['30 3 * * *:2026-10-16'].last_error, /超过 6 小时/);
    assert.equal(runs['30 3 * * *:2026-10-16'].attempts, 0);
    assert.equal(runs['fresh:2099-01-01'].status, 'running', '6 小时内的 running 不动');
    assert.equal(runs['done:2026-10-15'].status, 'done');
    assert.deepEqual((await q('SELECT id FROM cps_snapshots ORDER BY id')).map((r) => r.id), [7]);
    const kpis = Object.fromEntries((await q('SELECT id, owner_user_id FROM kpis')).map((r) => [r.id, r.owner_user_id]));
    assert.deepEqual(kpis, { 1: null, 6: 9, 35: null, 36: 5, 40: 5 });
    assert.deepEqual((await q('SELECT upload_token FROM cps_channels')).map((r) => r.upload_token), [null, null]);

    // 查无 yuanbo：跳过不报错
    await q("DELETE FROM users WHERE username = 'yuanbo'");
    await q('UPDATE kpis SET owner_user_id = NULL WHERE id = 36');
    await m024b.up(db, helpers);
    assert.equal((await q('SELECT owner_user_id FROM kpis WHERE id = 36'))[0].owner_user_id, null);
  } finally { await db.close(); }
});
