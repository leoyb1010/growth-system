const { Sequelize } = require('sequelize');
const path = require('path');

// 测试进程（NODE_ENV=test）未显式指定时默认 SQLite 内存库：此前默认 postgres，只设了 DB_STORAGE
// 的测试文件会去连本机 Postgres（role "growth" 不存在）而失败；sqlite 分支的兜底路径又是
// **生产库**，所以测试态的兜底也必须是 :memory:，不能落到 growth_system.sqlite。
// 非测试环境行为不变（仍默认 postgres / 生产库路径）。
const isTestEnv = process.env.NODE_ENV === 'test';
const dialect = process.env.DB_DIALECT || (isTestEnv ? 'sqlite' : 'postgres');

let sequelize;

if (dialect === 'sqlite') {
  // 使用绝对路径避免 pm2 工作目录变化导致的路径问题
  const dbPath = process.env.DB_STORAGE || (isTestEnv ? ':memory:' : path.resolve(__dirname, '..', 'growth_system.sqlite'));
  console.log(`[DB] SQLite 路径: ${dbPath}`);

  sequelize = new Sequelize({
    dialect: 'sqlite',
    storage: dbPath,
    logging: process.env.NODE_ENV === 'development' ? console.log : false,
    dialectOptions: {
      mode: require('sqlite3').OPEN_READWRITE | require('sqlite3').OPEN_CREATE
    },
    // SQLite 连接模型（2026-10 M3 实测后改写本注释，原注释「单连接让启动 PRAGMA 对全部查询成立」不成立）：
    //  · sqlite 方言的 connection-manager 自己管连接、不走 pool（下面的 pool 配置对它不生效）：
    //    非事务查询共用 uuid='default' 那一条连接；**每个事务按事务 uuid 另开一条新连接**，提交后关闭
    //    （sequelize/lib/dialects/sqlite/connection-manager.js）。所以并发写事务之间、事务与普通查询之间
    //    仍会争 SQLite 的写锁；:memory: 库例外，所有查询共用同一条连接。
    //  · 下面的 afterConnect 钩子在本版本 sqlite 方言下**从不触发**（实测 0 次）；app.js 启动时那组 PRAGMA
    //    只作用于 default 连接。事务连接上 synchronous=FULL（驱动默认），busy_timeout 原为驱动默认 1000ms。
    //  · busy_timeout 现在由文件末尾的 getConnection 包装在**每条新连接**上设为 5000ms（实测生效）；
    //    事务开头执行 PRAGMA busy_timeout 没用——IMMEDIATE 在 BEGIN 时就要拿写锁，PRAGMA 晚了一步。
    //  · 写事务一律走 utils/writeTx（IMMEDIATE）：DEFERRED 事务「先读后写」在并发下会 SQLITE_BUSY_SNAPSHOT，
    //    busy_timeout 与 sequelize 的 SQLITE_BUSY 重试都救不回来（test/sqliteWriteTxConcurrency.test.js）。
    //  · journal_mode=WAL 是库级持久设置，对所有连接成立。
    pool: {
      max: 1,
      min: 0,
      acquire: 30000,
      idle: 10000
    },
    hooks: {
      // ⚠️ 实测：本版本 Sequelize 的 sqlite 方言**不会**调用 afterConnect（hooks 与 addHook 两种写法都不触发）。
      // 这段保留是为了「将来换驱动/升级版本时它能自动生效」，但**不能依赖它**；
      // busy_timeout 靠文件末尾的 getConnection 包装，其余 PRAGMA 靠 app.js 启动时设置（只对 default 连接）。
      afterConnect: (connection) => new Promise((resolve, reject) => {
        try { connection.configure('busyTimeout', 5000); } catch (_) { /* 老版本驱动忽略 */ }
        connection.exec(
          'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;',
          (err) => (err ? reject(err) : resolve())
        );
      }),
    },
  });
  // 每条新连接（含每个事务新开的那条）设 busyTimeout=5000ms。node-sqlite3 的 configure('busyTimeout') 没有被
  // 驱动钉死，只是 afterConnect 不触发、没人调用（M3 实测：事务连接 1000ms → 包装后 5000ms，
  // 另一连接持写锁 9s 时 IMMEDIATE 由失败变为成功）。:memory: 只有一条连接，只设一次。
  const SQLITE_BUSY_TIMEOUT_MS = 5000;
  const cm = sequelize.connectionManager;
  const tuned = new WeakSet();
  const originalGetConnection = cm.getConnection.bind(cm);
  cm.getConnection = async function getConnectionWithBusyTimeout(options) {
    const connection = await originalGetConnection(options);
    if (connection && typeof connection === 'object' && !tuned.has(connection)) {
      tuned.add(connection);
      try { connection.configure('busyTimeout', SQLITE_BUSY_TIMEOUT_MS); } catch (_) { /* 老驱动无此项：保留默认 1000ms */ }
      if (typeof connection.exec === 'function') {
        await new Promise((resolve) => {
          connection.exec(
            'PRAGMA synchronous=NORMAL; PRAGMA cache_size=-16000; PRAGMA temp_store=MEMORY; PRAGMA mmap_size=67108864;',
            () => resolve()
          );
        });
      }
    }
    return connection;
  };
} else {
  const isProduction = process.env.NODE_ENV === 'production';
  const dbPassword = process.env.DB_PASSWORD;
  if (isProduction && !dbPassword) {
    throw new Error('DB_PASSWORD is required in production');
  }
  sequelize = new Sequelize(
    process.env.DB_NAME || 'growth_system',
    process.env.DB_USER || 'growth',
    dbPassword || (process.env.NODE_ENV === 'production' ? null : 'growth_dev_2026'),
    {
      host: process.env.DB_HOST || 'localhost',
      port: process.env.DB_PORT || 5432,
      dialect: 'postgres',
      logging: process.env.NODE_ENV === 'development' ? console.log : false,
      pool: {
        max: 10,
        min: 0,
        acquire: 30000,
        idle: 10000
      }
    }
  );
}

module.exports = sequelize;
