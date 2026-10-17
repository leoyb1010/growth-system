/**
 * 备份保留策略 + 外置盘副本（2026-10 运维流）
 *   · prune-backups.js：默认 dry-run；predeploy 保留 10 份；版本快照保留最近 10 个版本；daily/weekly/manual/一次性快照不碰
 *   · backup.sh：外置盘副本（只 daily/weekly、原子写、校验、14+8 保留）、/Volumes 未挂载不写、清理失败不影响备份
 * 全部在临时目录里跑；显式把 BACKUP_ENV_FILE 指向不存在的文件、清空所有 BACKUP_* 变量、关告警，
 * 杜绝在生产机上跑测试时读到 backend/.env 的真实外置盘配置。
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { run, planLocal, planExternal, compareSemverDesc } = require('../scripts/prune-backups');

const BACKUP_SH = path.join(__dirname, '..', 'backup.sh');
const hasSqlite = spawnSync('sqlite3', ['-version']).status === 0;

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'gs-backup-test-')); }
function touch(dir, name) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), 'x'); }
const quiet = () => {};

function predeployNames(n) {
  return Array.from({ length: n }, (_, i) => `growth_system_predeploy_202609${String(i + 1).padStart(2, '0')}_1200.sqlite`);
}

test('semver 降序比较', () => {
  assert.deepEqual(['1.9.0', '1.105.0', '1.12.1', '1.104.0'].sort(compareSemverDesc), ['1.105.0', '1.104.0', '1.12.1', '1.9.0']);
});

test('planLocal：predeploy 按时间戳保留最近 10 份', () => {
  const names = predeployNames(20);
  const { remove } = planLocal(names);
  assert.equal(remove.length, 10);
  assert.ok(remove.every((n) => n < 'growth_system_predeploy_20260911_1200.sqlite'), '删的是最旧的 10 份');
});

test('planLocal：版本快照按版本号保留最近 10 个版本（含 retry 与历史命名）', () => {
  const names = [
    ...['1.95.0', '1.96.0', '1.97.0', '1.98.0', '1.99.0', '1.100.0', '1.101.0', '1.102.0', '1.103.0', '1.104.0', '1.105.0']
      .map((v) => `growth_system_release-v${v}_20261008_1039.sqlite`),
    'growth_system_release-v1.104.0-retry1_20261008_1040.sqlite',
    'pre_v1.12.1_20260507_140419.sqlite',
    'pre_deploy_v1.7.0_20260502_200659.sqlite',
    // 不在保留策略内的，一律不碰
    'growth_system_daily_20261012_0200.sqlite',
    'growth_system_weekly_20261011_0300.sqlite',
    'growth_system_manual_20260816_1646.sqlite',
    'emergency_20260508_194054.sqlite',
    'pre_upgrade_20260818_103713.sqlite',
    'growth_system_predeploy-codex_20260708_1013.sqlite',
    'backup.log',
  ];
  const { remove, keptVersions } = planLocal(names);
  assert.deepEqual(keptVersions[0], '1.105.0');
  assert.equal(keptVersions.length, 10);
  assert.deepEqual(remove.sort(), [
    'growth_system_release-v1.95.0_20261008_1039.sqlite',
    'pre_deploy_v1.7.0_20260502_200659.sqlite',
    'pre_v1.12.1_20260507_140419.sqlite',
  ].sort());
  assert.ok(!remove.includes('growth_system_release-v1.104.0-retry1_20261008_1040.sqlite'), 'retry 归属同一版本');
});

test('planLocal：版本不足 10 个时一个都不删', () => {
  const { remove } = planLocal(['growth_system_release-v1.105.0_20261008_1150.sqlite', 'pre_v1.9.0_20260504_223832.sqlite']);
  assert.deepEqual(remove, []);
});

test('planExternal：daily 保留 14、weekly 保留 8，忽略混入的其他文件', () => {
  const daily = Array.from({ length: 20 }, (_, i) => `growth_system_daily_202610${String(i + 1).padStart(2, '0')}_0200.sqlite`);
  const weekly = Array.from({ length: 10 }, (_, i) => `growth_system_weekly_202608${String(i + 1).padStart(2, '0')}_0300.sqlite`);
  const { remove } = planExternal({ daily: [...daily, 'notes.txt', '.growth_system_daily_20261099_0200.sqlite.partial'], weekly });
  assert.equal(remove.filter((r) => r.startsWith('daily')).length, 6);
  assert.equal(remove.filter((r) => r.startsWith('weekly')).length, 2);
  assert.ok(remove.includes(path.join('daily', 'growth_system_daily_20261001_0200.sqlite')));
  assert.ok(!remove.some((r) => r.includes('notes.txt') || r.includes('.partial')));
});

test('run：默认 dry-run 不删任何文件；--apply 才删，并带走 -shm/-wal', () => {
  const dir = tmpdir();
  try {
    for (const n of predeployNames(12)) touch(dir, n);
    touch(dir, 'growth_system_predeploy_20260901_1200.sqlite-shm');
    touch(dir, 'growth_system_predeploy_20260901_1200.sqlite-wal');
    const dry = run(['--dir', dir], {}, quiet);
    assert.equal(dry.length, 4, '2 份主文件 + 2 个旁路文件');
    assert.equal(fs.readdirSync(dir).length, 14, 'dry-run 不动磁盘');
    const applied = run(['--dir', dir, '--apply'], { PREDEPLOY_KEEP: '10' }, quiet);
    assert.equal(applied.length, 4);
    assert.equal(fs.readdirSync(dir).length, 10);
    assert.ok(!fs.existsSync(path.join(dir, 'growth_system_predeploy_20260901_1200.sqlite-wal')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('run：PREDEPLOY_KEEP / RELEASE_KEEP_VERSIONS 非法值回落默认；参数错误报错', () => {
  const dir = tmpdir();
  try {
    for (const n of predeployNames(12)) touch(dir, n);
    assert.equal(run(['--dir', dir], { PREDEPLOY_KEEP: '0' }, quiet).length, 2);
    assert.equal(run(['--dir', dir], { PREDEPLOY_KEEP: 'abc' }, quiet).length, 2);
    assert.throws(() => run([], {}, quiet));
    assert.throws(() => run(['--dir', dir, '--external', dir], {}, quiet));
    assert.throws(() => run(['--dir', dir, '--rm-rf'], {}, quiet));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// backup.sh 集成：临时库 + 临时本地目录 + 临时“外置盘”
// ---------------------------------------------------------------------------
function makeDb(dir) {
  const db = path.join(dir, 'src.sqlite');
  const r = spawnSync('sqlite3', [db, 'PRAGMA journal_mode=WAL; CREATE TABLE t(a); INSERT INTO t VALUES (1),(2);']);
  assert.equal(r.status, 0, String(r.stderr));
  return db;
}

function runBackup(mode, env) {
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) if (/^(BACKUP_|PREDEPLOY_KEEP|RELEASE_KEEP_VERSIONS)/.test(k)) delete clean[k];
  return spawnSync('bash', [BACKUP_SH, mode], {
    encoding: 'utf8',
    env: { ...clean, BACKUP_NOTIFY: '0', BACKUP_ENV_FILE: '/nonexistent/backup-test.env', NODE_BIN: process.execPath, ...env },
  });
}

test('backup.sh daily：写外置盘副本（校验通过、无 .partial 残留），外置盘 daily 只留 14 份', { skip: !hasSqlite && 'sqlite3 CLI 不可用' }, () => {
  const root = tmpdir();
  try {
    const db = makeDb(root);
    const local = path.join(root, 'backups');
    const ext = path.join(root, 'ext', 'growth-system');
    for (let i = 1; i <= 15; i += 1) touch(path.join(ext, 'daily'), `growth_system_daily_202601${String(i).padStart(2, '0')}_0200.sqlite`);
    const r = runBackup('daily', { BACKUP_DB_FILE: db, BACKUP_LOCAL_DIR: local, BACKUP_EXTERNAL_DIR: ext });
    assert.equal(r.status, 0, r.stderr);
    const backupPath = r.stdout.match(/^BACKUP_PATH=(.+)$/m)[1];
    assert.ok(fs.existsSync(backupPath));
    assert.match(r.stdout, /已写外置盘副本/);
    const files = fs.readdirSync(path.join(ext, 'daily'));
    assert.equal(files.length, 14);
    assert.ok(files.includes(path.basename(backupPath)), '新副本保留');
    assert.ok(!files.some((f) => f.includes('.partial') || f.endsWith('-shm') || f.endsWith('-wal')));
    const check = spawnSync('sqlite3', [path.join(ext, 'daily', path.basename(backupPath)), 'SELECT COUNT(*) FROM t;'], { encoding: 'utf8' });
    assert.equal(check.stdout.trim(), '2', '外置盘副本可读且数据完整');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('backup.sh：外置盘配置可从 env 文件读取（带引号）；weekly 进 weekly/；manual 不外发', { skip: !hasSqlite && 'sqlite3 CLI 不可用' }, () => {
  const root = tmpdir();
  try {
    const db = makeDb(root);
    const local = path.join(root, 'backups');
    const ext = path.join(root, 'ext');
    const envFile = path.join(root, 'test.env');
    fs.writeFileSync(envFile, `JWT_SECRET=nope\nBACKUP_EXTERNAL_DIR="${ext}"\n`);
    const w = runBackup('weekly', { BACKUP_DB_FILE: db, BACKUP_LOCAL_DIR: local, BACKUP_ENV_FILE: envFile });
    assert.equal(w.status, 0, w.stderr);
    assert.equal(fs.readdirSync(path.join(ext, 'weekly')).length, 1);
    const m = runBackup('manual', { BACKUP_DB_FILE: db, BACKUP_LOCAL_DIR: local, BACKUP_ENV_FILE: envFile });
    assert.equal(m.status, 0, m.stderr);
    assert.match(m.stdout, /manual 模式不外发/);
    assert.ok(!fs.existsSync(path.join(ext, 'manual')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('backup.sh：外盘未挂载时整体失败，不冒充成功，不轮转本地恢复点', { skip: !hasSqlite && 'sqlite3 CLI 不可用' }, () => {
  const root = tmpdir();
  const fakeVol = '/Volumes/__growth_backup_test_not_mounted__';
  try {
    const db = makeDb(root);
    const local = path.join(root, 'backups');
    touch(local, 'growth_system_daily_20200101_0200.sqlite');
    const old = path.join(local, 'growth_system_daily_20200101_0200.sqlite');
    fs.utimesSync(old, new Date('2020-01-01'), new Date('2020-01-01'));
    const r = runBackup('daily', { BACKUP_DB_FILE: db, BACKUP_LOCAL_DIR: local, BACKUP_EXTERNAL_DIR: `${fakeVol}/Backups/growth-system` });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /外置盘副本失败.*整体备份未完成.*外置盘未挂载/s);
    assert.ok(!fs.existsSync(fakeVol));
    assert.doesNotMatch(r.stdout, /^BACKUP_PATH=|✅ 备份完成/m);
    assert.ok(fs.existsSync(old), '外盘失败不删除旧恢复点');
    assert.equal(fs.readdirSync(local).filter(f => f.endsWith('.sqlite')).length, 2, '新本地快照保留用于恢复');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('backup.sh：目标不可写时失败；错误 UUID 不写入外盘', { skip: !hasSqlite && 'sqlite3 CLI 不可用' }, () => {
  const root = tmpdir();
  try {
    const db = makeDb(root);
    const blocked = path.join(root, 'not-a-directory');
    fs.writeFileSync(blocked, 'keep');
    for (const extra of [{ BACKUP_EXTERNAL_DIR: blocked }, { BACKUP_EXTERNAL_DIR: root, BACKUP_EXTERNAL_VOLUME_UUID: 'wrong-uuid' }]) {
      const r = runBackup('daily', { BACKUP_DB_FILE: db, BACKUP_LOCAL_DIR: path.join(root, 'backups'), ...extra });
      assert.equal(r.status, 1, r.stderr);
      assert.doesNotMatch(r.stdout, /^BACKUP_PATH=|✅ 备份完成/m);
    }
    assert.equal(fs.readFileSync(blocked, 'utf8'), 'keep');
    assert.ok(!fs.existsSync(path.join(root, 'daily')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('backup.sh predeploy：predeploy 只留 10 份；release-* 模式按版本保留', { skip: !hasSqlite && 'sqlite3 CLI 不可用' }, () => {
  const root = tmpdir();
  try {
    const db = makeDb(root);
    const local = path.join(root, 'backups');
    for (const n of predeployNames(12)) touch(local, n);
    touch(local, 'growth_system_daily_20200101_0200.sqlite.keepme');
    const r = runBackup('predeploy', { BACKUP_DB_FILE: db, BACKUP_LOCAL_DIR: local });
    assert.equal(r.status, 0, r.stderr);
    const pre = fs.readdirSync(local).filter((f) => f.startsWith('growth_system_predeploy_'));
    assert.equal(pre.length, 10);
    const newest = path.basename(r.stdout.match(/^BACKUP_PATH=(.+)$/m)[1]);
    assert.ok(pre.includes(newest), '刚生成的 predeploy 备份必须保留');
    for (let i = 0; i < 11; i += 1) touch(local, `growth_system_release-v1.${90 + i}.0_20261001_1200.sqlite`);
    const rel = runBackup('release-v1.110.0', { BACKUP_DB_FILE: db, BACKUP_LOCAL_DIR: local });
    assert.equal(rel.status, 0, rel.stderr);
    const releases = fs.readdirSync(local).filter((f) => f.startsWith('growth_system_release-v'));
    assert.equal(releases.length, 10);
    assert.ok(releases.some((f) => f.startsWith('growth_system_release-v1.110.0_')));
    assert.ok(!releases.some((f) => f.startsWith('growth_system_release-v1.90.0_')) && !releases.some((f) => f.startsWith('growth_system_release-v1.91.0_')));
    assert.ok(fs.existsSync(path.join(local, 'growth_system_daily_20200101_0200.sqlite.keepme')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('backup.sh：清理脚本失败不影响备份成功', { skip: !hasSqlite && 'sqlite3 CLI 不可用' }, () => {
  const root = tmpdir();
  try {
    const db = makeDb(root);
    const r = runBackup('predeploy', { BACKUP_DB_FILE: db, BACKUP_LOCAL_DIR: path.join(root, 'backups'), NODE_BIN: '/usr/bin/false' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /备份目录清理失败\(已忽略\)/);
    assert.match(r.stdout, /^BACKUP_PATH=/m);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('backup.sh：主快照目录从配置读取，兼容目录只有链接，运维状态不搬动', { skip: !hasSqlite }, () => {
  const root = tmpdir();
  try {
    const db = makeDb(root), primary = path.join(root, 'primary'), compat = path.join(root, 'compat');
    touch(compat, 'health.log');
    const config = path.join(root, 'backup.env');
    fs.writeFileSync(config, `BACKUP_LOCAL_DIR=${primary}\nBACKUP_COMPAT_DIR=${compat}\n`);
    const r = runBackup('daily', { BACKUP_DB_FILE: db, BACKUP_ENV_FILE: config });
    assert.equal(r.status, 0, r.stderr);
    const output = r.stdout.match(/^BACKUP_PATH=(.+)$/m)[1];
    assert.equal(path.dirname(output), primary);
    const alias = path.join(compat, path.basename(output));
    assert.ok(fs.lstatSync(alias).isSymbolicLink());
    assert.equal(fs.realpathSync(alias), fs.realpathSync(output));
    assert.equal(fs.readFileSync(path.join(compat, 'health.log'), 'utf8'), 'x');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('backup.sh：恢复校验失败不发布新快照，也不覆盖同名旧恢复点', { skip: !hasSqlite }, () => {
  const root = tmpdir();
  try {
    const db = makeDb(root), local = path.join(root, 'backups');
    const env = { BACKUP_DB_FILE: db, BACKUP_LOCAL_DIR: local };
    const first = runBackup('daily', env);
    assert.equal(first.status, 0, first.stderr);
    const backup = first.stdout.match(/^BACKUP_PATH=(.+)$/m)[1];
    const before = fs.readFileSync(backup);
    const real = spawnSync('which', ['sqlite3'], { encoding: 'utf8' }).stdout.trim();
    assert.equal(spawnSync(real, [db, 'INSERT INTO t VALUES(3);']).status, 0);
    const bin = path.join(root, 'bin'); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sqlite3'), `#!/bin/sh\ncase "$1" in *_verify_restore_*) echo failed_integrity; exit 0;; esac\nexec ${JSON.stringify(real)} "$@"\n`, { mode: 0o755 });
    const failed = runBackup('daily', { ...env, PATH: `${bin}:${process.env.PATH}` });
    assert.equal(failed.status, 1);
    assert.deepEqual(fs.readFileSync(backup), before);
    assert.deepEqual(fs.readdirSync(local), [path.basename(backup)]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
