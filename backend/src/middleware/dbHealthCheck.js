/**
 * SQLite 只读检测 + 降级中间件
 *
 * 问题：pm2 restart 会导致 SQLite 文件句柄残留，新进程无法写入。
 * 策略：定期做真实写入探测；一旦只读，写请求返回 503 并告警，读请求继续服务。
 *
 * 这里刻意不做「关连接再重连」：Sequelize v6 的 close() 会把 getConnection
 * 永久替换成抛异常的函数（见 dialects/abstract/connection-manager.js），
 * 之后连读都恢复不了——那等于把「写降级」升级成「全站瘫痪」。
 * 只读句柄只能靠 pm2 delete + start（./start-prod.sh）真正解决。
 */

const sequelize = require('../../config/database');

let dbReadOnly = false;
let lastCheckTime = 0;
let probeTableReady = false;
let lastAlertTime = 0;
const CHECK_INTERVAL = 30 * 1000; // 30秒探测一次
const RECHECK_INTERVAL = 10 * 1000; // 只读期间的重试探测间隔
const ALERT_COOLDOWN = 30 * 60 * 1000; // 告警节流，避免宕机期间刷屏

const READONLY_MESSAGE = '数据库暂时无法写入，读取不受影响。请管理员在服务器执行 ./start-prod.sh（pm2 delete + start）恢复写入。';

function isReadOnlyError(err) {
  if (!err) return false;
  const code = err.code || err.original?.code || err.parent?.code;
  return code === 'SQLITE_READONLY' || /readonly database/i.test(err.message || '');
}

/**
 * 磁盘写满（2026-09-02 第七轮审计 M-26）。
 *
 * 此前只认 SQLITE_READONLY，其余写探测异常一律 `return true`（当作可写），
 * 于是磁盘满时：所有业务写 500，而 /health 的 db_writable 恒为 true → 探针全绿 →
 * 哨兵不自愈、部署不回滚、无任何告警。审计当天 Data 卷已用 93%（余 14Gi），
 * 这不是理论风险。SQLITE_FULL / ENOSPC 与只读同属「写不进去」，必须一起降级。
 */
function isDiskFullError(err) {
  if (!err) return false;
  const code = err.code || err.original?.code || err.parent?.code;
  const errno = err.errno || err.original?.errno || err.parent?.errno;
  return code === 'SQLITE_FULL' || code === 'ENOSPC' || errno === 28
    || /database or disk is full|no space left/i.test(err.message || '');
}

async function alertReadOnly(context) {
  const now = Date.now();
  if (now - lastAlertTime < ALERT_COOLDOWN) return;
  lastAlertTime = now;
  if (process.env.AUDIT_MODE === '1') return;
  try {
    const { notifyAdmin } = require('../services/adminAlertService');
    // 签名是 (key, title, detail)：少传 key 会让「SQLite 进入只读状态」被当成节流键，
    // 正文只剩恢复步骤、事故名反而丢了
    await notifyAdmin(
      'db_readonly',
      'SQLite 进入只读状态',
      `${context}\n\n写请求正在返回 503，读请求仍正常。\n恢复方式：在服务器执行 ./start-prod.sh（pm2 delete + start，普通 restart 无效）。`,
    );
  } catch (e) {
    console.error('[DB健康检查] 告警外发失败:', e.message);
  }
}

/**
 * 检测数据库是否可写。
 *
 * 必须真的写主库文件：早先版本用 CREATE TEMP TABLE 探测，
 * 而 TEMP 表落在独立的临时库里，主库只读时它照样成功——探测恒为真。
 * 另外 sqlite3 驱动一次 query 只执行第一条语句，所以建表与写入分两次发。
 */
async function checkDbWritable() {
  try {
    if (!probeTableReady) {
      await sequelize.query('CREATE TABLE IF NOT EXISTS _db_write_probe (id INTEGER PRIMARY KEY, checked_at TEXT)');
      probeTableReady = true;
    }
    await sequelize.query(
      'INSERT INTO _db_write_probe (id, checked_at) VALUES (1, :ts) '
      + 'ON CONFLICT(id) DO UPDATE SET checked_at = excluded.checked_at',
      { replacements: { ts: new Date().toISOString() } },
    );
    if (dbReadOnly) {
      console.log('[DB健康检查] ✅ 数据库写入已恢复');
    }
    dbReadOnly = false;
    return true;
  } catch (err) {
    if (isReadOnlyError(err)) {
      if (!dbReadOnly) {
        console.error('[DB健康检查] ⚠️ 检测到 SQLITE_READONLY，写入已降级');
      }
      dbReadOnly = true;
      probeTableReady = false;
      alertReadOnly('写入探测失败：SQLITE_READONLY').catch(() => {});
      return false;
    }
    if (isDiskFullError(err)) {
      // 磁盘满与只读同样是「写不进去」，必须让 /health 变红、让告警发出去。
      // 恢复方式不同（清盘而非重启进程），所以正文单独写一份。
      if (!dbReadOnly) {
        console.error('[DB健康检查] ⚠️ 磁盘写满（SQLITE_FULL/ENOSPC），写入已降级');
      }
      dbReadOnly = true;
      probeTableReady = false;
      alertReadOnly('写入探测失败：磁盘已满（SQLITE_FULL/ENOSPC）。请先清理磁盘空间，'
        + '重启进程无效。备份目录 backend/backups/ 与 pm2 日志是常见的大头。').catch(() => {});
      return false;
    }
    // 其他错误（表锁、超时等）不判定为只读，但也不能吞掉
    console.error('[DB健康检查] 写入探测异常（非只读）:', err.message);
    return true;
  }
}

/**
 * 定期健康检查（作为后台任务）
 */
async function periodicCheck() {
  const now = Date.now();
  if (now - lastCheckTime < CHECK_INTERVAL) return;
  lastCheckTime = now;
  await checkDbWritable();
}

/**
 * Express 错误中间件：拦截 SQLITE_READONLY，返回明确的 503
 */
function dbReadOnlyGuard(err, req, res, next) {
  if (isReadOnlyError(err)) {
    console.error(`[DB只读拦截] ${req.method} ${req.url} → SQLITE_READONLY`);
    dbReadOnly = true;
    alertReadOnly(`请求 ${req.method} ${req.url} 触发 SQLITE_READONLY`).catch(() => {});

    return res.status(503).json({
      code: 503,
      message: READONLY_MESSAGE,
      error_type: 'DB_READONLY',
      data: null,
    });
  }
  next(err);
}

/**
 * 请求前置检查：写操作前确认数据库状态
 */
function dbWriteGuard(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    return next();
  }

  if (!dbReadOnly) {
    // 周期性探测，不阻塞请求
    periodicCheck().catch(() => {});
    return next();
  }

  // 已处于只读态：节流重探一次，恢复了就放行（探测本身是安全的，不会毁连接池）
  const now = Date.now();
  if (now - lastCheckTime < RECHECK_INTERVAL) {
    return res.status(503).json({
      code: 503, message: READONLY_MESSAGE, error_type: 'DB_READONLY', data: null,
    });
  }
  lastCheckTime = now;

  checkDbWritable()
    .then((writable) => {
      if (writable) return next();
      return res.status(503).json({
        code: 503, message: READONLY_MESSAGE, error_type: 'DB_READONLY', data: null,
      });
    })
    .catch(() => res.status(503).json({
      code: 503, message: READONLY_MESSAGE, error_type: 'DB_READONLY', data: null,
    }));
}

/**
 * 获取当前 DB 只读状态
 */
function isDbReadOnly() {
  return dbReadOnly;
}

module.exports = {
  dbReadOnlyGuard,
  dbWriteGuard,
  checkDbWritable,
  isDbReadOnly,
  periodicCheck,
};
