const { Sequelize } = require('sequelize');
const path = require('path');

const dialect = process.env.DB_DIALECT || 'postgres';

let sequelize;

if (dialect === 'sqlite') {
  // 使用绝对路径避免 pm2 工作目录变化导致的路径问题
  const dbPath = process.env.DB_STORAGE || path.resolve(__dirname, '..', 'growth_system.sqlite');
  console.log(`[DB] SQLite 路径: ${dbPath}`);

  sequelize = new Sequelize({
    dialect: 'sqlite',
    storage: dbPath,
    logging: process.env.NODE_ENV === 'development' ? console.log : false,
    dialectOptions: {
      mode: require('sqlite3').OPEN_READWRITE | require('sqlite3').OPEN_CREATE
    },
    pool: {
      max: 5,
      min: 0,
      acquire: 30000,
      idle: 10000
    },
    hooks: {
      // 每个新连接（含连接池里为事务新建的连接）都设 PRAGMA，而不是只在启动时对默认连接设一次，
      // 保证所有连接都是 WAL + synchronous=NORMAL（synchronous 是连接级设置，必须逐连接设）。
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
