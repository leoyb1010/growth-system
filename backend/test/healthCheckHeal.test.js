/**
 * health-check.sh 自愈节流 × pm2 进程状态（H1b，2026-10-17）
 * ------------------------------------------------------------------
 * 10/16 热修让「自愈超时后保留节流戳」，可超时若恰好落在 start-prod.sh 的 pm2 delete 与 start 之间，
 * 进程已经不在，却要等满 30 分钟才再拉（原来 5 分钟）。锁死：
 *   · pm2 里进程不在 / 非 online → 不受节流、不必等满 3 轮，本轮直接拉起；
 *   · 进程 online 或读不到 pm2 状态 → 按原节流规则，不动手；
 *   · 外部心跳：探测失败 ping /fail，成功 ping 成功地址，带 slug 前缀；未配置时不发。
 * 全部用桩替身：脚本拷到临时目录，pm2 / start-prod.sh / notify-ops.js 都是假的，
 * 不调用真 pm2、不发真告警；Runner.Worker 互斥用一个不存在的进程名（CI 部署 job 里跑测试时真有 Runner.Worker）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');

const SCRIPTS = path.join(__dirname, '..', 'scripts');

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-health-test-'));
  const scripts = path.join(root, 'backend', 'scripts');
  const backups = path.join(root, 'backend', 'backups');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(scripts, { recursive: true });
  fs.mkdirSync(backups, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  for (const f of ['health-check.sh', 'run-with-timeout.py', 'heartbeat.sh']) fs.copyFileSync(path.join(SCRIPTS, f), path.join(scripts, f));
  // 告警桩：只记一行，不出网
  fs.writeFileSync(path.join(scripts, 'notify-ops.js'), `require('fs').appendFileSync(${JSON.stringify(path.join(root, 'notify.log'))}, process.argv[2] + '\\n');\n`);
  // 自愈桩：记一次调用
  fs.writeFileSync(path.join(root, 'start-prod.sh'), `#!/bin/bash\necho heal >> ${JSON.stringify(path.join(root, 'heal.log'))}\n`, { mode: 0o755 });
  // pm2 桩：jlist 输出由 PM2_STUB_MODE 决定
  fs.writeFileSync(path.join(bin, 'pm2'), [
    '#!/bin/bash',
    '[ "$1" = "jlist" ] || exit 0',
    'case "${PM2_STUB_MODE:-missing}" in',
    "  missing) echo '[]' ;;",
    "  online) echo '[{\"name\":\"growth-system\",\"pm2_env\":{\"status\":\"online\"}}]' ;;",
    "  stopped) echo '[{\"name\":\"other\",\"pm2_env\":{\"status\":\"online\"}},{\"name\":\"growth-system\",\"pm2_env\":{\"status\":\"stopped\"}}]' ;;",
    '  broken) exit 1 ;;',
    'esac',
  ].join('\n') + '\n', { mode: 0o755 });
  return { root, backups, pm2: path.join(bin, 'pm2') };
}

function runHealth(box, env) {
  return new Promise((resolve) => {
    execFile('bash', [path.join(box.root, 'backend', 'scripts', 'health-check.sh')], {
      encoding: 'utf8',
      timeout: 60000,
      env: {
        PATH: process.env.PATH,
        HOME: box.root,
        HEALTH_URL: 'http://127.0.0.1:9/health',
        HEALTH_PROBE_INTERVAL: '0',
        HEALTH_HEAL_SETTLE: '0',
        RUNNER_WORKER_PATTERN: '__growth_no_such_runner_worker__',
        PM2_BIN: box.pm2,
        ...env,
      },
    }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });
}

const healed = (box) => fs.existsSync(path.join(box.root, 'heal.log'));
const now = () => String(Math.floor(Date.now() / 1000));

test('pm2 里进程不在：自愈节流戳刚写过、也没满 3 轮，仍然本轮直接拉起', async () => {
  const box = sandbox();
  try {
    fs.writeFileSync(path.join(box.backups, '.health_heal_state'), now());
    const r = await runHealth(box, { PM2_STUB_MODE: 'missing' });
    assert.equal(healed(box), true, r.stdout + r.stderr);
    assert.match(r.stdout, /状态为 missing（进程不在），自愈不受节流/);
  } finally { fs.rmSync(box.root, { recursive: true, force: true }); }
});

test('pm2 里进程是 stopped（非 online）同样不受节流', async () => {
  const box = sandbox();
  try {
    fs.writeFileSync(path.join(box.backups, '.health_heal_state'), now());
    fs.writeFileSync(path.join(box.backups, '.health_fail_count'), '5');
    const r = await runHealth(box, { PM2_STUB_MODE: 'stopped' });
    assert.equal(healed(box), true, r.stdout + r.stderr);
  } finally { fs.rmSync(box.root, { recursive: true, force: true }); }
});

test('进程 online 但不健康：保留原节流规则，30 分钟内不重复自愈', async () => {
  const box = sandbox();
  try {
    fs.writeFileSync(path.join(box.backups, '.health_heal_state'), now());
    fs.writeFileSync(path.join(box.backups, '.health_fail_count'), '5');
    const r = await runHealth(box, { PM2_STUB_MODE: 'online' });
    assert.equal(r.code, 1);
    assert.equal(healed(box), false, r.stdout);
    assert.match(r.stdout, /自愈节流中/);
  } finally { fs.rmSync(box.root, { recursive: true, force: true }); }
});

test('读不到 pm2 状态（pm2 自身失败）：按原规则保守处理，不绕过节流；未满 3 轮也不动手', async () => {
  const box = sandbox();
  try {
    fs.writeFileSync(path.join(box.backups, '.health_heal_state'), now());
    fs.writeFileSync(path.join(box.backups, '.health_fail_count'), '5');
    let r = await runHealth(box, { PM2_STUB_MODE: 'broken' });
    assert.equal(healed(box), false, r.stdout);
    assert.match(r.stdout, /自愈节流中/);
    fs.rmSync(path.join(box.backups, '.health_heal_state'));
    fs.writeFileSync(path.join(box.backups, '.health_fail_count'), '0');
    r = await runHealth(box, { PM2_STUB_MODE: 'online' });
    assert.equal(healed(box), false, '第 1 轮失败、进程在：仍要等满 3 轮');
  } finally { fs.rmSync(box.root, { recursive: true, force: true }); }
});

test('外部心跳：失败打 /fail、成功打成功地址，带前缀；未配置不发', async () => {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"data":{"status":"ok"}}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const box = sandbox();
  try {
    const base = `http://127.0.0.1:${port}/ping`;
    fs.writeFileSync(path.join(box.backups, '.health_heal_state'), now());
    await runHealth(box, { PM2_STUB_MODE: 'online', HEARTBEAT_BASE_URL: base, HEARTBEAT_SLUG_PREFIX: 'gs-' });
    assert.ok(hits.includes('/ping/gs-health-check/fail'), JSON.stringify(hits));
    hits.length = 0;
    await runHealth(box, { HEALTH_URL: `http://127.0.0.1:${port}/health`, HEARTBEAT_BASE_URL: base, HEARTBEAT_SLUG_PREFIX: 'gs-' });
    assert.deepEqual(hits.filter((h) => h.startsWith('/ping')), ['/ping/gs-health-check']);
    hits.length = 0;
    await runHealth(box, { HEALTH_URL: `http://127.0.0.1:${port}/health` });
    assert.deepEqual(hits.filter((h) => h.startsWith('/ping')), [], '未配置 HEARTBEAT_BASE_URL 时完全不发');
  } finally {
    server.close();
    fs.rmSync(box.root, { recursive: true, force: true });
  }
});
