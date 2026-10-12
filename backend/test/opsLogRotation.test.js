/**
 * 运维日志按大小轮转（rotate-ops-logs.sh，由 health-check.sh 每 5 分钟调用）
 * 2026-10 复核：runner-watchdog.log / health.log 都在轮转名单内，超过 OPS_LOG_MAX_BYTES（默认 2MB）即 mv 成 .1；
 * cloudflared 常驻进程持有的日志用「拷贝后原地清空」。脚本拷到临时目录里跑，HOME 也指向临时目录。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SRC = path.join(__dirname, '..', 'scripts', 'rotate-ops-logs.sh');

test('超过阈值的运维日志被轮转、未超的不动、常驻进程日志原地清空', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-rotate-test-'));
  try {
    const scripts = path.join(root, 'backend', 'scripts');
    const backups = path.join(root, 'backend', 'backups');
    const cf = path.join(root, 'home', '.cloudflared');
    fs.mkdirSync(scripts, { recursive: true });
    fs.mkdirSync(backups, { recursive: true });
    fs.mkdirSync(cf, { recursive: true });
    fs.copyFileSync(SRC, path.join(scripts, 'rotate-ops-logs.sh'));
    fs.writeFileSync(path.join(backups, 'runner-watchdog.log'), 'w'.repeat(300));
    fs.writeFileSync(path.join(backups, 'health.log'), 'h'.repeat(300));
    fs.writeFileSync(path.join(backups, 'backup.log'), 'small');
    fs.writeFileSync(path.join(cf, 'cloudflared-error.log'), 'c'.repeat(300));

    const r = spawnSync('bash', [path.join(scripts, 'rotate-ops-logs.sh')], {
      encoding: 'utf8', env: { ...process.env, HOME: path.join(root, 'home'), OPS_LOG_MAX_BYTES: '100' },
    });
    assert.equal(r.status, 0, r.stderr);
    for (const name of ['runner-watchdog.log', 'health.log']) {
      assert.ok(!fs.existsSync(path.join(backups, name)), `${name} 应被移走`);
      assert.equal(fs.statSync(path.join(backups, `${name}.1`)).size, 300);
    }
    assert.equal(fs.readFileSync(path.join(backups, 'backup.log'), 'utf8'), 'small');
    assert.ok(!fs.existsSync(path.join(backups, 'backup.log.1')));
    assert.equal(fs.statSync(path.join(cf, 'cloudflared-error.log')).size, 0, '常驻进程日志原地清空');
    assert.equal(fs.statSync(path.join(cf, 'cloudflared-error.log.1')).size, 300);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('health-check.sh 每轮都调用轮转（失败不影响探测）', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'health-check.sh'), 'utf8');
  assert.match(src, /bash "\$\{BACKEND_DIR\}\/scripts\/rotate-ops-logs\.sh" >\/dev\/null 2>&1 \|\| true/);
  const rot = fs.readFileSync(SRC, 'utf8');
  assert.match(rot, /rotate_move "\$\{BACKEND_DIR\}\/backups\/runner-watchdog\.log"/);
  assert.match(rot, /rotate_move "\$\{BACKEND_DIR\}\/backups\/health\.log"/);
});
