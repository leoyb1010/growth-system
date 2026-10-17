const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const script = path.join(__dirname, '../scripts/run-with-timeout.py');
test('maintenance supervisor preserves failure status and bounds a hung task', () => {
  const fail = spawnSync('/usr/bin/python3', [script, '2', '/bin/sh', '-c', 'exit 7']);
  assert.equal(fail.status, 7);
  const start = Date.now();
  const hung = spawnSync('/usr/bin/python3', [script, '0.15', process.execPath, '-e', 'setInterval(()=>{},1000)']);
  assert.equal(hung.status, 124);
  assert.ok(Date.now() - start < 3000);
});
test('maintenance supervisor also kills a grandchild that ignores TERM', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-timeout-'));
  const pidFile = path.join(root, 'child.pid');
  const childCode = `import os,signal,time; signal.signal(signal.SIGTERM,signal.SIG_IGN); open(${JSON.stringify(pidFile)},'w').write(str(os.getpid())); time.sleep(60)`;
  const parentCode = `import subprocess,time; subprocess.Popen(['/usr/bin/python3','-c',${JSON.stringify(childCode)}]); time.sleep(60)`;
  let pid;
  try {
    const r = spawnSync('/usr/bin/python3', [script, '0.5', '/usr/bin/python3', '-c', parentCode]);
    assert.equal(r.status, 124);
    pid = Number(fs.readFileSync(pidFile, 'utf8'));
    const status = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' }).stdout.trim();
    assert.ok(!status || status.startsWith('Z'), `child is still running: ${status}`);
  } finally {
    if (pid) { try { process.kill(pid, 'SIGKILL'); } catch (_) {} }
    fs.rmSync(root, { recursive: true, force: true });
  }
});
