/**
 * M3 并发写实测（文件库，两条连接同时写）。
 *
 * 结论（2026-10-17 在 Node 22 + sequelize 6.37.8 + sqlite3 6.0.1 上实测，见 utils/writeTx.js 头注释）：
 *  1. 事务连接的 busy_timeout 原为驱动默认 1000ms（不是启动时设的 5000）；config/database.js 包装 getConnection 后为 5000。
 *  2. 另一连接持写锁时，DEFERRED「先读后写」→ SQLITE_BUSY（快照过期，等待与重试都救不回来）；
 *     IMMEDIATE（writeTx）→ 排队等锁释放后成功。
 *  3. 事务开头执行 PRAGMA busy_timeout 对 IMMEDIATE 无效（锁在 BEGIN 时拿），因此不采用。
 *
 * config/database 是按环境变量初始化的单例，测试进程本身用 :memory:，所以在子进程里用临时文件库跑。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const CHILD = `
const sequelize = require(${JSON.stringify(path.join(ROOT, 'config/database'))});
const { writeTx } = require(${JSON.stringify(path.join(ROOT, 'src/utils/writeTx'))});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const out = {};
  await sequelize.query('PRAGMA journal_mode=WAL');
  await sequelize.query('CREATE TABLE t (id INTEGER PRIMARY KEY, v INTEGER)');
  await sequelize.query('INSERT INTO t (v) VALUES (0)');
  out.txBusyTimeout = await writeTx(async (t) => (await sequelize.query('PRAGMA busy_timeout', { transaction: t }))[0][0]);
  async function contend(begin) {
    const holder = writeTx(async (t) => { await sequelize.query('UPDATE t SET v = v + 1', { transaction: t }); await sleep(1500); });
    await sleep(60);
    let res;
    try {
      await begin(async (t) => {
        await sequelize.query('SELECT v FROM t', { transaction: t });
        await sequelize.query('UPDATE t SET v = v + 10', { transaction: t });
      });
      res = 'ok';
    } catch (e) { res = (e.parent && e.parent.code) || e.name; }
    await holder;
    return res;
  }
  out.deferred = await contend((fn) => sequelize.transaction(fn));
  out.immediate = await contend((fn) => writeTx(fn));
  out.final = (await sequelize.query('SELECT v FROM t'))[0][0].v;
  await sequelize.close();
  process.stdout.write(JSON.stringify(out));
})().catch((e) => { console.error(e); process.exit(1); });
`;

test('M3 实测：事务连接 busy_timeout=5000；另一连接持写锁时 DEFERRED 读后写 BUSY，writeTx(IMMEDIATE) 成功', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'writetx-'));
  try {
    const r = spawnSync(process.execPath, ['-e', CHILD], {
      env: { ...process.env, NODE_ENV: 'test', DB_DIALECT: 'sqlite', DB_STORAGE: path.join(dir, 'c.sqlite') },
      encoding: 'utf8',
      timeout: 60000,
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.deepEqual(out.txBusyTimeout, { timeout: 5000 }, '事务新开的连接也要拿到 5000ms');
    assert.equal(out.deferred, 'SQLITE_BUSY', 'DEFERRED 先读后写在并发下必挂（这正是要换 IMMEDIATE 的原因）');
    assert.equal(out.immediate, 'ok');
    assert.equal(out.final, 1 + 1 + 10, '两轮持锁事务各 +1，IMMEDIATE 那次 +10，DEFERRED 那次回滚');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeTx：sqlite 下默认 IMMEDIATE，调用方选项可覆盖/透传', () => {
  const { writeTxOptions } = require('../src/utils/writeTx');
  assert.deepEqual(writeTxOptions(), { type: 'IMMEDIATE' });
  assert.deepEqual(writeTxOptions({ isolationLevel: 'X' }), { type: 'IMMEDIATE', isolationLevel: 'X' });
});

test('源码守卫：业务代码不得再直接开 DEFERRED 写事务（统一走 writeTx）', () => {
  const offenders = [];
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name);
      if (fs.statSync(p).isDirectory()) { walk(p); continue; }
      if (!p.endsWith('.js') || p.endsWith(path.join('utils', 'writeTx.js'))) continue;
      const src = fs.readFileSync(p, 'utf8');
      src.split('\n').forEach((line, i) => {
        if (/^\s*\/\//.test(line)) return;
        // sequelize.transaction() / sequelize.transaction(async …) 都是 DEFERRED；显式传 IMMEDIATE 的放行
        if (/\.transaction\(\s*(\)|async|\(|function|[a-zA-Z_]+\s*=>)/.test(line) && !/IMMEDIATE/.test(line)) {
          offenders.push(`${path.relative(ROOT, p)}:${i + 1}: ${line.trim()}`);
        }
      });
    }
  };
  walk(path.join(ROOT, 'src'));
  // projectOpportunityController 的非 sqlite 分支（Postgres）不需要 IMMEDIATE
  const allowed = offenders.filter((o) => !o.startsWith(path.join('src', 'controllers', 'projectOpportunityController.js')));
  assert.deepEqual(allowed, []);
});
