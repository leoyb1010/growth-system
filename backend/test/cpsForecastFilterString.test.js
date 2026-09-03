/**
 * CPS 预测的渠道/产品过滤必须接受逗号字符串（2026-09-03 热修 v1.92.1）
 * ------------------------------------------------------------------
 * 前端 CpsForecastTab 把多选拼成 'channel_ids=1,2' 发出来；日预测服务把它原样传给
 * cpsRetentionModel.estimateRetention，后者此前直接 `{[Op.in]: filters.channel_ids}`，
 * 字符串有 .length 绕过判空，Sequelize 在 value.map 处抛 TypeError → 接口 400。
 * 生产错误日志 11 次「CPS forecast error: TypeError: value.map is not a function」全出自这里。
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize } = require('../src/models');
const retention = require('../src/services/cpsRetentionModel');
const forecast = require('../src/services/cpsForecastService');

test.before(async () => { await sequelize.sync({ force: true }); });
test.after(async () => { await sequelize.close(); });

test('estimateRetention 接受逗号字符串 / 单值字符串 / 数组三种过滤形态而不抛错', async () => {
  for (const filters of [
    { channel_ids: '1,2', product_ids: '3' },
    { channel_ids: '1' },
    { channel_ids: [1, 2], product_ids: [3] },
    { channel_ids: ['1', '2'] },
    {},
  ]) {
    const r = await retention.estimateRetention(filters, '2026-06-01', '2026-08-31');
    assert.ok(r && typeof r === 'object', `过滤 ${JSON.stringify(filters)} 应返回对象`);
    assert.ok('monthly_retention' in r, '结果需带 monthly_retention 字段（空库为 null）');
  }
});

test('getForecast 带逗号字符串渠道过滤不抛错（空库返回 insufficient_data）', async () => {
  const r = await forecast.getForecast({ channel_ids: '1,2', product_ids: '3' });
  assert.ok(r && typeof r === 'object');
  assert.equal(r.insufficient_data, true);
});
