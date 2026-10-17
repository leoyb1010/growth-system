// Only built-ins: independent of API server, ORM, notifications and npm cache.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

function digest(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

function syncBackup() {
  const source = process.env.BACKUP_LOCAL_DIR || path.join(__dirname, '../backups');
  const dest = process.env.BACKUP_OFFSITE_DIR || path.join(os.homedir(), 'Library/Mobile Documents/com~apple~CloudDocs/growth-backups');
  const names = fs.readdirSync(source).filter(n => /^growth_system_(daily|weekly)_\d{8}_\d{4,6}\.sqlite$/.test(n));
  const files = names.flatMap(name => {
    try { return [{ name, time: fs.statSync(path.join(source, name)).mtimeMs }]; }
    catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  }).sort((a, b) => b.time - a.time);
  if (!files.length) throw new Error('没有可用的日/周备份');
  if (Date.now() - files[0].time > 36 * 3600000) throw new Error('最新备份已超过 36 小时，拒绝报告同步成功');
  const name = files[0].name, from = path.join(source, name), to = path.join(dest, name);
  const check = execFileSync('sqlite3', [pathToFileURL(from).href + '?mode=ro&immutable=1', 'PRAGMA integrity_check;'], { encoding: 'utf8', timeout: 5000 }).trim();
  if (check !== 'ok') throw new Error('源备份完整性校验失败，停止同步');
  fs.mkdirSync(dest, { recursive: true });
  const expected = digest(from);
  if (fs.existsSync(to) && digest(to) === expected) return `already_synced:${name}`;
  // Publish only a complete, verified file. Preserve the previous good backup
  // on errors, timeouts or termination; never truncate it in place.
  const temp = path.join(dest, `.${name}.${process.pid}.partial`);
  try {
    fs.copyFileSync(from, temp);
    if (digest(temp) !== expected) throw new Error('iCloud 副本哈希校验失败');
    fs.renameSync(temp, to);
  } finally { try { fs.unlinkSync(temp); } catch (_) {} }
  const remote = fs.readdirSync(dest).filter(n => /^growth_system_(daily|weekly)_\d{8}_\d{4,6}\.sqlite$/.test(n))
    .map(n => ({ name: n, time: fs.statSync(path.join(dest, n)).mtimeMs })).sort((a, b) => b.time - a.time);
  for (const old of remote.slice(14)) fs.unlinkSync(path.join(dest, old.name));
  return `copied:${name}`;
}
if (require.main === module) {
  try { console.log(JSON.stringify({ result: syncBackup() })); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
module.exports = { syncBackup };
