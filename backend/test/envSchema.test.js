/**
 * L13：env 清单与代码同步守卫 + 启动警告只打印不退出。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { ENV_SCHEMA, warnMissingCritical, criticalKeys } = require('../src/config/envSchema');

const ROOT = path.resolve(__dirname, '..');
function readKeys() {
  const keys = new Set();
  const walk = (d) => {
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name);
      if (fs.statSync(p).isDirectory()) { walk(p); continue; }
      if (!p.endsWith('.js') || p.endsWith('envSchema.js')) continue;
      const src = fs.readFileSync(p, 'utf8');
      for (const m of src.matchAll(/process\.env\.([A-Z0-9_]+)/g)) keys.add(m[1]);
      for (const m of src.matchAll(/process\.env\[['"]([A-Z0-9_]+)['"]\]/g)) keys.add(m[1]);
    }
  };
  walk(path.join(ROOT, 'src'));
  walk(path.join(ROOT, 'config'));
  return keys;
}

test('清单与代码同步：代码读的键都登记了，登记的键都有人读', () => {
  const inCode = readKeys();
  const listed = new Set(ENV_SCHEMA.map((e) => e.key));
  const unlisted = [...inCode].filter((k) => !listed.has(k)).sort();
  const stale = [...listed].filter((k) => !inCode.has(k)).sort();
  assert.deepEqual(unlisted, [], `代码读取了未登记的 env：${unlisted.join(', ')}（补进 src/config/envSchema.js）`);
  assert.deepEqual(stale, [], `清单里有代码不再读取的 env：${stale.join(', ')}`);
  assert.equal(listed.size, ENV_SCHEMA.length, '清单不能重复登记');
  for (const e of ENV_SCHEMA) assert.ok(e.desc && e.default !== undefined, `${e.key} 缺说明或默认值`);
});

test('启动警告：只打印缺失的关键键，不抛错；测试环境不打印', () => {
  const lines = [];
  const env = { NODE_ENV: 'production', DB_DIALECT: 'sqlite', JWT_SECRET: 'x' };
  const missing = warnMissingCritical(env, (l) => lines.push(l));
  assert.deepEqual(missing.sort(), criticalKeys().filter((k) => !['DB_DIALECT', 'JWT_SECRET'].includes(k)).sort());
  assert.equal(lines.length, 1);
  assert.match(lines[0], /AI_LLM_API_KEY/);
  assert.deepEqual(warnMissingCritical({ NODE_ENV: 'test' }, (l) => lines.push(l)), []);
  const full = Object.fromEntries(criticalKeys().map((k) => [k, 'v']));
  assert.deepEqual(warnMissingCritical({ ...full, NODE_ENV: 'production' }, (l) => lines.push(l)), []);
  assert.equal(lines.length, 1);
});

test('.env.example 有「env schema 补全」段落，且覆盖全部关键键', () => {
  const example = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  assert.match(example, /# --- env schema 补全 ---/);
  const keysInExample = new Set([...example.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));
  const missing = criticalKeys().filter((k) => !keysInExample.has(k));
  assert.deepEqual(missing, []);
});
