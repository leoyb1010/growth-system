/**
 * 发布前后只读对账 reconcile.sh + backup.sh 共用校验 lib + 备份心跳（2026-10-17 R1b）
 *   · baseline / compare 两种模式；只读打开（库文件字节不变、不留 -wal/-shm）；
 *   · KPI 按年季、CPS 按月、行数、schema 摘要的差异写进 Markdown；compare 恒退出 0（只告警）；
 *   · integrity + 表数核对只有 lib/sqlite-checks.sh 一处实现，backup.sh 与 reconcile.sh 都用它；
 *   · backup.sh daily 打 backup-daily 心跳（start + 成功），心跳地址从 BACKUP_ENV_FILE 读，测试默认读不到生产配置。
 * 全部在临时目录、临时库里跑。
 */
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawnSync, execFile } = require('node:child_process');

const BACKEND = path.join(__dirname, '..');
const RECONCILE = path.join(BACKEND, 'scripts', 'verify', 'reconcile.sh');
const hasSqlite = spawnSync('sqlite3', ['-version']).status === 0;
const sh = (sql, db) => { const r = spawnSync('sqlite3', [db, sql], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

function makeDb(dir) {
  const db = path.join(dir, 'src.sqlite');
  sh(`PRAGMA journal_mode=WAL;
    CREATE TABLE kpis (id INTEGER PRIMARY KEY, year INTEGER, quarter TEXT, target REAL, actual REAL, deleted_at DATETIME);
    CREATE TABLE cps_daily_metrics (id INTEGER PRIMARY KEY, stat_date TEXT, actual_amount REAL, deleted_at DATETIME);
    CREATE TABLE schema_migrations (id TEXT PRIMARY KEY);
    CREATE TABLE audit_logs (id INTEGER PRIMARY KEY);
    INSERT INTO kpis VALUES (1,2026,'Q4',100,10,NULL),(2,2026,'Q4',50,5,NULL),(3,2026,'Q3',70,70,NULL),(4,2026,'Q4',999,999,'2026-10-01');
    INSERT INTO cps_daily_metrics VALUES (1,'2026-10-01',1000.5,NULL),(2,'2026-10-02',99.5,NULL),(3,'2026-09-30',1,NULL);
    INSERT INTO schema_migrations VALUES ('023_x');`, db);
  sh('PRAGMA wal_checkpoint(TRUNCATE);', db);
  for (const ext of ['-wal', '-shm']) fs.rmSync(db + ext, { force: true });
  return db;
}

function reconcile(args) {
  return spawnSync('bash', [RECONCILE, ...args], { encoding: 'utf8', env: { ...process.env, RECONCILE_DB: '' } });
}

test('baseline 只读：库文件字节不变、不产生 -wal/-shm；内容含 integrity、行数、KPI 季度、CPS 月度、schema 摘要', { skip: !hasSqlite && 'sqlite3 CLI 不可用' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-reconcile-'));
  try {
    const db = makeDb(dir);
    const before = sha(db);
    fs.chmodSync(db, 0o444);
    const out = path.join(dir, 'base.json');
    const r = reconcile(['baseline', out, '--db', db]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(sha(db), before);
    assert.ok(!fs.existsSync(db + '-wal') && !fs.existsSync(db + '-shm'));
    const j = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(j.integrity, 'ok');
    assert.equal(j.table_count, 4);
    assert.equal(j.rows.kpis, 4);
    assert.deepEqual(j.kpi_by_quarter['2026Q4'], { n: 2, target: 150, actual: 15 }, '只算在用行');
    assert.deepEqual(j.cps_by_month['2026-10'], { n: 2, actual_amount: 1100 });
    assert.match(j.schema_sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(j.migrations, ['023_x']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('compare：数字一致报无异常；改了 KPI / CPS / 业务行数 / schema 都写进报告；恒退出 0', { skip: !hasSqlite && 'sqlite3 CLI 不可用' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-reconcile-'));
  try {
    const db = makeDb(dir);
    const base = path.join(dir, 'base.json');
    assert.equal(reconcile(['baseline', base, '--db', db]).status, 0);
    let r = reconcile(['compare', base, '--db', db]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /KPI 按年季汇总：一致/);
    assert.match(r.stdout, /CPS 按月金额：一致/);
    assert.match(r.stdout, /schema 未变/);
    assert.match(r.stdout, /无异常差异/);

    sh(`UPDATE kpis SET actual = 20 WHERE id = 1; INSERT INTO cps_daily_metrics VALUES (9,'2026-10-03',5,NULL);
        INSERT INTO audit_logs VALUES (1); ALTER TABLE kpis ADD COLUMN owner_user_id INTEGER;`, db);
    r = reconcile(['compare', base, '--db', db, '--out', path.join(dir, 'cur.json')]);
    assert.equal(r.status, 0, '对账只告警不拦部署');
    assert.match(r.stdout, /KPI 按年季汇总有变化/);
    assert.match(r.stdout, /\| 2026Q4 \| 2 \| 2 \| 150\.0 \| 150\.0 \| 15\.0 \| 25\.0 \|/);
    assert.match(r.stdout, /CPS 按月金额有变化/);
    assert.match(r.stdout, /\| cps_daily_metrics \| 3 \| 4 \| \+1 \|/);
    assert.match(r.stdout, /自然增减（预期）：audit_logs \+1/);
    assert.match(r.stdout, /无新迁移但 schema 变了/);
    assert.ok(fs.existsSync(path.join(dir, 'cur.json')));

    sh("INSERT INTO schema_migrations VALUES ('024a_x');", db);
    r = reconcile(['compare', base, '--db', db]);
    assert.match(r.stdout, /本次新应用迁移：024a_x/);
    assert.match(r.stdout, /schema 变化.*预期/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('参数错 / 库不存在才非 0', () => {
  assert.equal(reconcile([]).status, 2);
  assert.equal(reconcile(['oops', 'x']).status, 2);
  assert.equal(reconcile(['baseline', '/tmp/x.json', '--db', '/nonexistent/db.sqlite']).status, 1);
});

test('integrity + 表数核对只有一处实现：backup.sh 与 reconcile.sh 都 source lib/sqlite-checks.sh', () => {
  const backup = fs.readFileSync(path.join(BACKEND, 'backup.sh'), 'utf8');
  const rec = fs.readFileSync(RECONCILE, 'utf8');
  for (const src of [backup, rec]) assert.match(src, /\. "\$\{[A-Z_]+\}\/scripts\/lib\/sqlite-checks\.sh"/);
  assert.doesNotMatch(backup, /sqlite3 [^\n]*PRAGMA integrity_check/);
  assert.doesNotMatch(backup, /sqlite3 [^\n]*FROM sqlite_master/);
  assert.match(backup, /sqlite_integrity "\$\{DB_FILE\}"/);
  assert.match(backup, /sqlite_table_count "\$\{TEMP_RESTORE\}"/);
  assert.match(rec, /sqlite_integrity "\$\{TARGET\}" -readonly/);
  assert.match(rec, /sqlite_table_count "\$\{TARGET\}" -readonly/);
});

test('backup.sh daily 打 backup-daily 心跳（start + 成功）；manual 不打；心跳地址只从 BACKUP_ENV_FILE 读', { skip: !hasSqlite && 'sqlite3 CLI 不可用' }, async () => {
  const hits = [];
  const server = http.createServer((req, res) => { hits.push(req.url); res.end('OK'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-backup-hb-'));
  try {
    const db = makeDb(dir);
    const envFile = path.join(dir, 'test.env');
    fs.writeFileSync(envFile, `HEARTBEAT_BASE_URL=http://127.0.0.1:${server.address().port}/hb\nHEARTBEAT_SLUG_PREFIX=t-\n`);
    const clean = { ...process.env };
    for (const k of Object.keys(clean)) if (/^(BACKUP_|PREDEPLOY_KEEP|RELEASE_KEEP_VERSIONS|HEARTBEAT_)/.test(k)) delete clean[k];
    const run = (mode, extra) => new Promise((resolve) => execFile('bash', [path.join(BACKEND, 'backup.sh'), mode], {
      encoding: 'utf8',
      env: { ...clean, BACKUP_NOTIFY: '0', NODE_BIN: process.execPath, BACKUP_DB_FILE: db, BACKUP_LOCAL_DIR: path.join(dir, 'backups'), BACKUP_SKIP_PRUNE: '1', ...extra },
    }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })));
    let r = await run('daily', { BACKUP_ENV_FILE: envFile });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(hits, ['/hb/t-backup-daily/start', '/hb/t-backup-daily']);
    hits.length = 0;
    r = await run('manual', { BACKUP_ENV_FILE: envFile });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(hits, []);
    r = await run('daily', { BACKUP_ENV_FILE: '/nonexistent/backup-test.env' });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(hits, [], '读不到 env 文件就不发');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
