/**
 * safeCron 去重键按触发时段区分（2026-09-23 v1.101.0）
 * ------------------------------------------------------------------
 * 旧键 `${pattern}:${业务日}`：日报补发 '10 12,15 * * 1-5' 一天触发两次却共用一个键，
 * 12:10 跑完记 done，15:10 在 runOnce 里被当重复跳过 —— 两次补发实际只剩一次。
 * 锁死：一天多次的表达式按时段各跑一次；一天一次的表达式键不变（不影响存量 scheduled_runs 行）。
 */
process.env.DB_DIALECT = 'sqlite'; process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test'; process.env.AUDIT_MODE = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../src/models');
const safeCron = require('../src/services/safeCron');
const { firesOncePerDay, slotOf, runName } = safeCron.__private;

test.after(() => m.sequelize.close());

test('一天一次的表达式键保持原样；一天多次的按上海时区的触发时刻区分', () => {
  for (const p of ['40 9 * * 1-5', '30 18 * * *', '0 9 * * 1', '0 18 * * 5', '30 3 * * *', '0 9 * * *']) {
    assert.equal(firesOncePerDay(p), true, p);
    assert.equal(runName(p, new Date()), p, `${p} 的键不许变，否则存量去重行失效`);
  }
  for (const p of ['10 12,15 * * 1-5', '*/5 * * * *', '0 9-18 * * *', '0 0 */2 * * *']) {
    assert.equal(firesOncePerDay(p), false, p);
  }
  // 2026-09-23 12:10 / 15:10 上海时间 = 04:10 / 07:10 UTC
  const noon = new Date('2026-09-23T04:10:00Z');
  const afternoon = new Date('2026-09-23T07:10:00Z');
  assert.equal(slotOf(noon, 'Asia/Shanghai'), '12:10');
  assert.equal(slotOf(afternoon, 'Asia/Shanghai'), '15:10');
  assert.equal(runName('10 12,15 * * 1-5', noon, 'Asia/Shanghai'), '10 12,15 * * 1-5@12:10');
  assert.notEqual(runName('10 12,15 * * 1-5', noon, 'Asia/Shanghai'), runName('10 12,15 * * 1-5', afternoon, 'Asia/Shanghai'));
});

test('同一业务日两个补发时段都真正执行；同一时段重复触发仍只执行一次', async () => {
  await m.ScheduledRun.sync({ force: true });
  const pattern = '10 12,15 * * 1-5';
  const noon = runName(pattern, new Date('2026-09-23T04:10:00Z'), 'Asia/Shanghai');
  const afternoon = runName(pattern, new Date('2026-09-23T07:10:00Z'), 'Asia/Shanghai');
  let runs = 0;
  const body = async () => { runs += 1; };
  await safeCron.runOnce(noon, body);
  await safeCron.runOnce(noon, body);        // 同一时段的重复触发（如补跑）照旧合并
  await safeCron.runOnce(afternoon, body);   // 15:10 这一轮必须执行 —— 旧键下它被吞掉
  assert.equal(runs, 2);
});

test('生产里注册的表达式：一天多次的只有日报补发，且它确实走按时段的键', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = path.join(__dirname, '../src/services');
  const multi = [];
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, file), 'utf8');
    if (!/require\('\.\/safeCron'\)/.test(src)) continue;
    for (const match of src.matchAll(/cron\.schedule\('([^']+)'/g)) {
      if (!firesOncePerDay(match[1])) multi.push(match[1]);
    }
  }
  assert.deepEqual(multi, ['10 12,15 * * 1-5']);
});
