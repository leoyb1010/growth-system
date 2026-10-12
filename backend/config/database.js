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
    // SQLite 用单连接池。
    // 原因有二：
    //  1. 下面那段 afterConnect 钩子在本版本 Sequelize 的 sqlite 方言下**从不触发**
    //     （已实测：触发 0 次，journal_mode 停在 delete、busy_timeout 1000、synchronous FULL）。
    //     而 synchronous / busy_timeout 是**连接级**设置，app.js 启动时设的那一次只作用于
    //     当时借到的那条连接；池里其余连接依旧是驱动默认值。单连接让启动时的加固对全部查询成立。
    //  2. SQLite 本来就是单写者模型，多连接并不提高写吞吐，反而制造自我竞争（SQLITE_BUSY）。
    //     本系统 15 个内部账号的负载，串行足够。
    pool: {
      max: 1,
      min: 0,
      acquire: 30000,
      idle: 10000
    },
    hooks: {
      // ⚠️ 实测：本版本 Sequelize 的 sqlite 方言**不会**调用 afterConnect（hooks 与 addHook 两种写法都不触发）。
      // 这段保留是为了「将来换驱动/升级版本时它能自动生效」，但**不能依赖它** ——
      // 真正的加固靠 pool.max=1 + app.js 启动时的那组 PRAGMA。改动这里前先跑一遍触发次数验证。
      // 原注释声称"每个新连接都设 PRAGMA"，那是从未成立过的描述。
      // busy_timeout：node-sqlite3 会给每个连接一个 1000ms 的默认下限（实测事务连接也是 1000ms，
      // 不是 0ms），已能避免并发写立即抛 SQLITE_BUSY；这里再尝试抬高到 5000ms（该栈下驱动可能仍钉在
      // 1000ms，属尽力而为，不影响非 0 的安全下限）。
      afterConnect: (connection) => new Promise((resolve, reject) => {
        try { connection.configure('busyTimeout', 5000); } catch (_) { /* 老版本驱动忽略 */ }
        connection.exec(
          'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;',
          (err) => (err ? reject(err) : resolve())
        );
      }),
    },
  });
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
