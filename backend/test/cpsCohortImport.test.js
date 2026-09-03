/**
 * CPS 导入模板 · 期数列 + 支付通道列（2026-09-03 预测升级一期）
 * ------------------------------------------------------------------
 * 两件事必须锁死：
 *  1. **表头容错**：新增的三列一律走 normalizeHeaderKey 归一匹配，不用精确匹配。
 *     ASO 那边 2026-09-02 刚踩过——用户模板里写的是「日期`」，精确匹配落空后日期
 *     被兜底成导入当天，整批数据记错日子且毫无提示。同样的坑不该再挖一次。
 *  2. **带期数的行分流到队列台账**，绝不落 cps_daily_metrics：
 *     日报表唯一键是 (日期,渠道,产品)，同一天同产品的第 1/2/3 期会互相覆盖，
 *     最后只剩一行，还看不出少了什么。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const {
  sequelize, CpsChannel, CpsProduct, CpsPayChannel, CpsDailyMetric, CpsRenewalCohort,
} = require('../src/models');
const service = require('../src/services/cpsImportService');
const { normalizeHeaderKey, getCell, parseCohortMonth, PERIOD_KEYS, PAY_CHANNEL_KEYS } = service.__private;

let dir; let channel; let product; let payChannel;

test.before(async () => {
  await sequelize.sync({ force: true });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-cohort-import-'));
  channel = await CpsChannel.create({ code: 'ch_a', name: '山东谷本', status: 'active' });
  product = await CpsProduct.create({ code: 'pr_a', name: '连包产品A', unit_price: 49.9, status: 'active' });
  payChannel = await CpsPayChannel.create({ code: 'pay_alipay', name: '支付宝代扣', status: 'active' });
});

test.after(async () => {
  if (dir && fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    fs.rmdirSync(dir);
  }
  await sequelize.close();
});

function csv(name, header, rows) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, [header, ...rows].join('\n'));
  return file;
}

/* --------------------------- 表头归一 --------------------------- */

test('表头归一：反引号/括号注释/冒号/零宽字符/全角空白都能匹配上', () => {
  const n = normalizeHeaderKey;
  assert.equal(n('期数'), '期数');
  assert.equal(n('期数`'), '期数');
  assert.equal(n('期数(必填)'), '期数');
  assert.equal(n('期数：'), '期数');
  assert.equal(n('﻿期数'), '期数');
  assert.equal(n(' 期 数 '), '期数');
  assert.equal(n('支付通道【必填】'), '支付通道');
  assert.equal(n('Period_No'), 'period_no');
});

test('getCell 精确匹配落空时回退到归一匹配（不再静默取空）', () => {
  assert.equal(getCell({ '期数`': 3 }, PERIOD_KEYS), 3);
  assert.equal(getCell({ '期数(必填)': 2 }, PERIOD_KEYS), 2);
  assert.equal(getCell({ '支付通道：': '支付宝代扣' }, PAY_CHANNEL_KEYS), '支付宝代扣');
  assert.equal(getCell({ '无关列': 1 }, PERIOD_KEYS), '', '匹配不上返回空串，由调用方决定怎么办');
});

test('签约月解析：2026-05 / 2026/5 / 202605 / 2026年5月 都认', () => {
  assert.equal(parseCohortMonth('2026-05'), '2026-05');
  assert.equal(parseCohortMonth('2026/5'), '2026-05');
  assert.equal(parseCohortMonth('202605'), '2026-05');
  assert.equal(parseCohortMonth('2026年5月'), '2026-05');
  assert.equal(parseCohortMonth(''), '');
  assert.equal(parseCohortMonth('乱写'), '');
  assert.equal(parseCohortMonth('2026-13'), '', '月份越界不许蒙混过关');
});

/* --------------------------- 期数分流 --------------------------- */

test('带期数的行写进队列台账，且不污染日报表', async () => {
  const file = csv('cohort.csv',
    '日期,渠道名称,产品名称,期数`,签约月,应扣数,扣费成功数,成功金额',
    [
      '2026-08-31,山东谷本,连包产品A,1,2026-07,60000,45000,1800000',
      '2026-08-31,山东谷本,连包产品A,2,2026-06,55000,33000,1320000',
    ]);
  const before = await CpsDailyMetric.count();
  const res = await service.importFromExcel(file, { can_admin_dim: true, uploader_id: 1, uploader_name: 't' });
  assert.equal(res.cohort_rows, 2, '两行都该进队列台账');
  assert.equal(await CpsDailyMetric.count(), before, '队列行绝不能落日报表（会互相覆盖）');

  const rows = await CpsRenewalCohort.findAll({ order: [['period_no', 'ASC']], raw: true });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].cohort_month, '2026-07');
  assert.equal(rows[0].period_no, 1);
  assert.equal(rows[0].paid_count, 45000);
  assert.equal(Number(rows[0].paid_amount), 1800000);
  assert.equal(rows[1].cohort_month, '2026-06');
});

test('缺签约月时按「扣费月 − 期数」反推', async () => {
  await CpsRenewalCohort.destroy({ where: {} });
  const file = csv('cohort-derive.csv',
    '日期,渠道名称,产品名称,期数,扣费成功数',
    ['2026-08-31,山东谷本,连包产品A,3,20000']);
  const res = await service.importFromExcel(file, { can_admin_dim: true });
  assert.equal(res.cohort_rows, 1);
  const row = await CpsRenewalCohort.findOne({ raw: true });
  assert.equal(row.cohort_month, '2026-05', '8 月的第 3 期来自 5 月的队列');
});

test('同一 (签约月,渠道,产品,通道,期数) 重复导入是幂等更新，不产生第二行', async () => {
  await CpsRenewalCohort.destroy({ where: {} });
  const mk = (paid) => csv(`cohort-idem-${paid}.csv`,
    '日期,渠道名称,产品名称,期数,签约月,扣费成功数',
    [`2026-08-31,山东谷本,连包产品A,1,2026-07,${paid}`]);
  await service.importFromExcel(mk(40000), { can_admin_dim: true });
  await service.importFromExcel(mk(45000), { can_admin_dim: true });
  const rows = await CpsRenewalCohort.findAll({ raw: true });
  assert.equal(rows.length, 1, '重复导入必须覆盖同一行 —— 台账重复会让队列曲线直接翻倍');
  assert.equal(rows[0].paid_count, 45000);
});

test('期数非法或渠道账号写入：明确报错，不静默吞掉', async () => {
  await CpsRenewalCohort.destroy({ where: {} });
  const bad = csv('cohort-bad.csv',
    '日期,渠道名称,产品名称,期数,签约月,扣费成功数',
    ['2026-08-31,山东谷本,连包产品A,0,2026-07,100']);
  const r1 = await service.importFromExcel(bad, { can_admin_dim: true });
  assert.equal(r1.cohort_rows, 0);
  assert.match(r1.errors.join('|'), /期数需为/);

  const ok = csv('cohort-chan.csv',
    '日期,渠道名称,产品名称,期数,签约月,扣费成功数',
    ['2026-08-31,山东谷本,连包产品A,1,2026-07,100']);
  const r2 = await service.importFromExcel(ok, { can_admin_dim: false, source: 'channel_excel_import', forced_channel_id: channel.id, default_product_id: product.id });
  assert.equal(r2.cohort_rows, 0, '队列台账是内部研究台，渠道账号不得写入');
  assert.match(r2.errors.join('|'), /无权写入续费队列台账/);
  assert.equal(await CpsRenewalCohort.count(), 0);
});

/* --------------------------- 支付通道列 --------------------------- */

test('支付通道列能写进日报表（这是 8 月事故的根因维度，此前全 NULL）', async () => {
  const file = csv('pay.csv',
    '日期,渠道名称,产品名称,支付通道(必填),新签数,续费数',
    ['2026-08-30,山东谷本,连包产品A,支付宝代扣,100,200']);
  const res = await service.importFromExcel(file, { can_admin_dim: true });
  assert.equal(res.success, 1);
  assert.deepEqual(res.pay_channel_matched, [payChannel.id]);
  const row = await CpsDailyMetric.findOne({ where: { stat_date: '2026-08-30' }, raw: true });
  assert.equal(row.pay_channel_id, payChannel.id);
});

test('支付通道名匹配不上时必须报出来（静默丢弃 = 根因维度继续全 NULL）', async () => {
  const file = csv('pay-unknown.csv',
    '日期,渠道名称,产品名称,支付通道,新签数,续费数',
    ['2026-08-29,山东谷本,连包产品A,某不存在通道,100,200']);
  const res = await service.importFromExcel(file, { can_admin_dim: true });
  assert.deepEqual(res.pay_channel_unknown, ['某不存在通道']);
  assert.match(res.errors.join('|'), /支付通道未匹配/);
  const row = await CpsDailyMetric.findOne({ where: { stat_date: '2026-08-29' }, raw: true });
  assert.equal(row.pay_channel_id, null, '匹配不上就留空，绝不自动建通道（红线分母不能由上报方定义）');
});

test('渠道账号不得自报支付通道（红线分母不能被上报方左右）', async () => {
  const file = csv('pay-chan.csv',
    '日期,产品名称,支付通道,新签数,续费数',
    ['2026-08-28,连包产品A,支付宝代扣,100,200']);
  const res = await service.importFromExcel(file, {
    can_admin_dim: false, source: 'channel_excel_import',
    forced_channel_id: channel.id, default_product_id: product.id,
  });
  assert.equal(res.success, 1, '日报本身照常导入');
  const row = await CpsDailyMetric.findOne({ where: { stat_date: '2026-08-28' }, raw: true });
  assert.equal(row.pay_channel_id, null, '渠道账号提交的支付通道一律剥除');
});
