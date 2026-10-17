/**
 * 写事务统一入口（2026-10 M3）。
 * ------------------------------------------------------------------
 * 为什么必须 IMMEDIATE：SQLite 的 DEFERRED 事务先拿读快照，第一次写时才申请写锁。若期间别的连接
 * 已提交写入，这个读快照就过期了，升级写锁直接 SQLITE_BUSY（BUSY_SNAPSHOT），**busy_timeout 与
 * sequelize 的 SQLITE_BUSY 重试都救不回来**。IMMEDIATE 在 BEGIN 时就拿写锁，排队等的是 BEGIN 本身，
 * busy_timeout + 重试能正常生效。实测见 test/sqliteWriteTxConcurrency.test.js：
 *   · 另一连接持写锁 2.5s：DEFERRED（读后写）→ SQLITE_BUSY；IMMEDIATE → 等到锁释放后成功。
 *   · 事务开头执行 `PRAGMA busy_timeout=5000` 对 IMMEDIATE 无效（锁在 BEGIN 时就要拿，PRAGMA 在 BEGIN 之后），
 *     所以 busy_timeout 改在连接创建时设置（config/database.js 包了一层 getConnection）。
 *
 * 用法：
 *   await writeTx(async (t) => { ...; });          // 托管事务（自动提交/回滚）
 *   const t = await writeTx();                     // 非托管：调用方自己 commit / rollback
 *   writeTx(fn, { transaction: parent })           // 透传 sequelize.transaction 的其余选项
 * 非 SQLite 方言（Postgres）不传 type，行为与 sequelize.transaction 完全一致。
 */
const { Transaction } = require('sequelize');

function db() {
  // 延迟取：config/database 是同一个单例；测试里替换 sequelize.transaction 也能生效
  return require('../../config/database');
}

function writeTxOptions(options = {}) {
  const sequelize = db();
  if (sequelize.getDialect() !== 'sqlite') return { ...options };
  return { type: Transaction.TYPES.IMMEDIATE, ...options };
}

function writeTx(fn, options) {
  const sequelize = db();
  if (typeof fn !== 'function') return sequelize.transaction(writeTxOptions(fn || {}));
  return sequelize.transaction(writeTxOptions(options || {}), fn);
}

module.exports = { writeTx, writeTxOptions };
