const { spawn } = require('node:child_process');
const path = require('node:path');

// Storage calls can block inside the kernel/File Provider. Never execute them
// on the API event loop; never accumulate workers if a blocked child won't exit.
let active = null;
process.once('exit', () => { if (active?.child) active.child.kill('SIGKILL'); });
function runOffsiteBackup({ timeoutMs = 30000, worker = path.join(__dirname, '../../scripts/offsite-backup-worker.js'), env = process.env } = {}) {
  if (active) return active.promise;
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  const state = { promise };
  active = state;
  const child = spawn(process.execPath, [worker], { env, cwd: path.join(__dirname, '../..'), stdio: ['ignore', 'pipe', 'pipe'] });
  state.child = child;
  let output = '', errors = '', settled = false, escalation;
  const finish = (error, value) => {
    if (settled) return;
    settled = true;
    clearTimeout(deadline);
    if (error) reject(error); else resolve(value);
  };
  const deadline = setTimeout(() => {
    finish(Object.assign(new Error('iCloud 备份任务超时，已与主服务隔离'), { code: 'BACKUP_TIMEOUT' }));
    child.kill('SIGTERM');
    escalation = setTimeout(() => child.kill('SIGKILL'), 1000);
    escalation.unref();
    child.unref();
    child.stdout.unref(); child.stderr.unref();
  }, timeoutMs);
  child.stdout.on('data', b => { output = (output + b).slice(-8192); });
  child.stderr.on('data', b => { errors = (errors + b).slice(-2048); });
  child.on('error', error => finish(error));
  child.on('close', code => {
    clearTimeout(deadline); clearTimeout(escalation);
    if (active === state) active = null;
    if (code !== 0) return finish(new Error(`iCloud 备份子进程失败 (${code}): ${errors}`));
    try { finish(null, JSON.parse(output).result); } catch (e) { finish(e); }
  });
  return promise;
}
module.exports = { runOffsiteBackup };
