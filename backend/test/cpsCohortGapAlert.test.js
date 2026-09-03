/**
 * 队列断档告警 · 端到端（2026-09-03 一期）
 * ------------------------------------------------------------------
 * 复刻 2026 年 8 月那次事故的形状：新签塌方 93%，当月实收只掉两成
 * （收的是 5–7 月队列的续费），所有基于「当日/当月实收」的规则全程沉默。
 * 这条告警必须在断档发生的**当月**就把滞后影响算出来并推出去，
 * 而且正文要说清楚这是滞后影响，不是当月实收下滑 —— 否则收件人一对当月数字
 * 对不上，下次就不看了。
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const { sequelize, CpsChannel, CpsProduct, CpsDailyMetric } = require('../src/models');
const pushTargetService = require('../src/services/pushTargetService');
const adminAlertService = require('../src/services/adminAlertService');

// 先把外发替换掉再 require cron 服务：跑测试不该真的往 POPO 发东西
const sent = [];
pushTargetService.notifyTarget = async (payload) => { sent.push(payload); return { ok: true }; };
adminAlertService.notifyAdmin = async () => ({ ok: true });
const cpsCronService = require('../src/services/cpsCronService');

const daysIn = (m) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm, 0)).getUTCDate(); };

/**
 * 造一个月的日报行。
 * 单价固定 49.9；actual_amount 按房子里的口径 = 毛额 − 售后退款 × 单价。
 */
async function seedMonth(channelId, productId, month, { newPerDay, renewPerDay, refundRatio = 0.16, afterSaleRatio = 0.2 }) {
  const price = 49.9;
  const rows = [];
  for (let d = 1; d <= daysIn(month); d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`;
    const ns = newPerDay;
    const rc = renewPerDay;
    const nr = Math.round(ns * refundRatio);
    const asr = Math.round((ns + rc) * afterSaleRatio);
    rows.push({
      stat_date: date, channel_id: channelId, product_id: productId,
      new_sign_count: ns, new_refund_count: nr, renewal_count: rc,
      renewal_refund_count: 0, after_sale_refund_count: asr,
      unit_price: price,
      new_sign_amount: ns * price, new_refund_amount: nr * price,
      renewal_amount: rc * price, renewal_refund_amount: 0,
      actual_count: ns + rc - asr, actual_amount: (ns + rc - asr) * price,
    });
  }
  await CpsDailyMetric.bulkCreate(rows);
}

test.before(async () => {
  await sequelize.sync({ force: true });
  const ch = await CpsChannel.create({ code: 'ch1', name: '渠道一', status: 'active' });
  const pr = await CpsProduct.create({ code: 'pr1', name: '产品一', unit_price: 49.9, status: 'active' });
  // 5–7 月：新签 2000/日，续费池稳定在 7000/日
  for (const m of ['2026-05', '2026-06', '2026-07']) {
    await seedMonth(ch.id, pr.id, m, { newPerDay: 2000, renewPerDay: 7000 });
  }
  // 8 月前 5 天：新签塌到 120/日（−94%），续费照收 —— 正是 8 月的形状
  const price = 49.9;
  for (let d = 1; d <= 5; d++) {
    const date = `2026-08-0${d}`;
    const ns = 120; const rc = 7200; const nr = 19; const asr = Math.round((ns + rc) * 0.2);
    await CpsDailyMetric.create({
      stat_date: date, channel_id: ch.id, product_id: pr.id,
      new_sign_count: ns, new_refund_count: nr, renewal_count: rc,
      renewal_refund_count: 0, after_sale_refund_count: asr, unit_price: price,
      new_sign_amount: ns * price, new_refund_amount: nr * price,
      renewal_amount: rc * price, renewal_refund_amount: 0,
      actual_count: ns + rc - asr, actual_amount: (ns + rc - asr) * price,
    });
  }
});

test.after(async () => { await sequelize.close(); });

test('新签塌方后第 5 天即触发（生产 2026-08-05 复现），正文说明这是滞后影响', async () => {
  sent.length = 0;
  const gap = await cpsCronService.runCohortGapAlert('2026-08-05');
  assert.ok(gap, '8 月这种形状必须在当月就触发，不能等到 9 月续费掉下来才说');
  assert.equal(sent.length, 1, '必须外发一条');
  const p = sent[0];
  // 第 5 天时当月还有 26 天要用近 14 日均值补齐（那 14 天里有 9 天是塌方前的正常量），
  // 所以幅度先落在 warning 档；证据越攒越多才升 critical（见下一条）。
  assert.equal(p.level, 'warning', '仅凭 5 天证据应先报 warning，不该一上来就 critical');
  assert.deepEqual(p.channels, ['inapp', 'popo']);
  assert.equal(p.collapseId, 'cps_cohort_gap_2026-08', '按月折叠：同一个月每天重发只会让人学会忽略它');
  assert.match(p.title, /队列断档 2026-08/);
  assert.match(p.body, /滞后/, '正文必须点明是滞后影响，不是当月实收下滑');
  assert.match(p.body, /2026-09/, '必须给出未来第 1 个月');
  assert.match(p.body, /2026-11/, '必须给出未来第 3 个月');
  assert.match(p.body, /月留存/, '必须写清用了什么参数');
  assert.ok(gap.drop_pct >= 40, `触发线是 40%，实际 ${gap.drop_pct}%`);
  assert.equal(gap.impacts.length, 3);
});

test('断档持续时升级为 critical（证据攒够了才升级，不是一上来就喊）', async () => {
  const price = 49.9;
  for (let d = 6; d <= 12; d++) {
    const date = `2026-08-${String(d).padStart(2, '0')}`;
    const ns = 100; const rc = 7200; const nr = 16; const asr = Math.round((ns + rc) * 0.2);
    await CpsDailyMetric.create({
      stat_date: date, channel_id: 1, product_id: 1,
      new_sign_count: ns, new_refund_count: nr, renewal_count: rc,
      renewal_refund_count: 0, after_sale_refund_count: asr, unit_price: price,
      new_sign_amount: ns * price, new_refund_amount: nr * price,
      renewal_amount: rc * price, renewal_refund_amount: 0,
      actual_count: ns + rc - asr, actual_amount: (ns + rc - asr) * price,
    });
  }
  sent.length = 0;
  const gap = await cpsCronService.runCohortGapAlert('2026-08-12');
  assert.ok(gap);
  assert.equal(gap.level, 'critical', '下滑 ≥70% 应升为 critical');
  assert.ok(gap.drop_pct > 70, `实际 ${gap.drop_pct}%`);
  // 缺口逐月递减（第 1 期是队列贡献最大的一期）
  assert.ok(gap.impacts[0].lost_gmv > gap.impacts[2].lost_gmv);
});

test('新签正常的月份不误报（不能变成每天一条的狼来了）', async () => {
  sent.length = 0;
  const gap = await cpsCronService.runCohortGapAlert('2026-07-20');
  assert.equal(gap, null, '7 月新签正常，不该触发');
  assert.equal(sent.length, 0, '不触发就一条都不发');
});

test('检测失败不外发误导性内容，也不把异常抛给上游 cron', async () => {
  sent.length = 0;
  const orig = require('../src/services/cpsCohortForecastService').checkCohortGap;
  require('../src/services/cpsCohortForecastService').checkCohortGap = async () => { throw new Error('boom'); };
  try {
    const r = await cpsCronService.runCohortGapAlert('2026-08-05');
    assert.equal(r, null, '失败返回 null，绝不冒充「未触发」以外的结论');
    assert.equal(sent.length, 0, '失败时不得发一条内容不明的告警（走 notifyAdmin 那条独立路径）');
  } finally {
    require('../src/services/cpsCohortForecastService').checkCohortGap = orig;
  }
});
