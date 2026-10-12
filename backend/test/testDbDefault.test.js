/**
 * 测试进程默认用 SQLite 内存库（2026-10 运维流）：只设 DB_STORAGE 或什么都不设的测试文件，
 * 不能再去连 Postgres，更不能落到 sqlite 分支的兜底路径（生产库 growth_system.sqlite）。
 * 非测试环境的默认值（postgres）保持不变。各用例在子进程里加载 config/database.js，环境变量互不污染。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const CONFIG = path.join(__dirname, '..', 'config', 'database.js');

function probe(env) {
  const clean = { ...process.env };
  delete clean.DB_DIALECT; delete clean.DB_STORAGE; delete clean.NODE_ENV;
  const r = spawnSync(process.execPath, ['-e', `
    const sequelize = require(${JSON.stringify(CONFIG)});
    console.log('RESULT' + JSON.stringify({ dialect: sequelize.getDialect(), storage: sequelize.options.storage || null }));
  `], { encoding: 'utf8', env: { ...clean, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.split('RESULT')[1]);
}

test('NODE_ENV=test 且未设 DB_*：sqlite + :memory:（绝不落到生产库路径）', () => {
  assert.deepEqual(probe({ NODE_ENV: 'test' }), { dialect: 'sqlite', storage: ':memory:' });
});

test('NODE_ENV=test 只设 DB_STORAGE：sqlite + 该路径', () => {
  assert.deepEqual(probe({ NODE_ENV: 'test', DB_STORAGE: ':memory:' }), { dialect: 'sqlite', storage: ':memory:' });
});

test('非测试环境默认值不变：未设 DB_DIALECT 仍是 postgres', () => {
  assert.equal(probe({ NODE_ENV: 'development' }).dialect, 'postgres');
  assert.equal(probe({ NODE_ENV: 'production', DB_PASSWORD: 'x' }).dialect, 'postgres');
});

test('npm test 脚本显式钉死 sqlite 内存库（与 CI 一致）', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.match(pkg.scripts.test, /NODE_ENV=test DB_DIALECT=sqlite DB_STORAGE=:memory: node --test/);
});
