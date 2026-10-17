const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { runOffsiteBackup } = require('../src/services/backupWorkerService');

test('offsite worker copies verified content and repairs same-size damaged copies', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-offsite-'));
  const source = path.join(root, 'source'), dest = path.join(root, 'dest');
  fs.mkdirSync(source); fs.mkdirSync(dest);
  const name = 'growth_system_daily_20261016_0200.sqlite';
  assert.equal(spawnSync('sqlite3', [path.join(source, name), 'CREATE TABLE sample(id); INSERT INTO sample VALUES(1);']).status, 0);
  const valid = fs.readFileSync(path.join(source, name));
  const corrupt = Buffer.from(valid); corrupt[0] = 0;
  fs.writeFileSync(path.join(dest, name), corrupt);
  const env = { ...process.env, BACKUP_LOCAL_DIR: source, BACKUP_OFFSITE_DIR: dest };
  try {
    assert.equal(await runOffsiteBackup({ env }), `copied:${name}`);
    assert.deepEqual(fs.readFileSync(path.join(dest, name)), valid);
    assert.equal(await runOffsiteBackup({ env }), `already_synced:${name}`);
    assert.deepEqual(fs.readdirSync(dest), [name]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('invalid or stale snapshots fail without publishing an iCloud copy', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-offsite-invalid-'));
  const source = path.join(root, 'source'), dest = path.join(root, 'dest');
  fs.mkdirSync(source);
  const file = path.join(source, 'growth_system_daily_20261016_0200.sqlite');
  fs.writeFileSync(file, 'invalid database');
  const env = { ...process.env, BACKUP_LOCAL_DIR: source, BACKUP_OFFSITE_DIR: dest };
  try {
    await assert.rejects(runOffsiteBackup({ env }));
    assert.ok(!fs.existsSync(dest));
    fs.utimesSync(file, new Date(0), new Date(0));
    await assert.rejects(runOffsiteBackup({ env }), /36 小时/);
    assert.ok(!fs.existsSync(dest));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('blocked storage worker times out without blocking parent timers; overlapping runs share one worker', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-offsite-hang-'));
  const worker = path.join(root, 'hang.js');
  fs.writeFileSync(worker, 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);');
  let ticks = 0;
  const timer = setInterval(() => ticks++, 10);
  try {
    const first = runOffsiteBackup({ worker, timeoutMs: 150 });
    assert.equal(runOffsiteBackup({ worker, timeoutMs: 150 }), first);
    await assert.rejects(first, { code: 'BACKUP_TIMEOUT' });
    assert.ok(ticks >= 3, 'API event loop remains responsive');
    await new Promise(resolve => setTimeout(resolve, 100));
  } finally { clearInterval(timer); fs.rmSync(root, { recursive: true, force: true }); }
});
