/**
 * 主动能力定时任务（2026-10）
 *  - 周一 08:30  项目体检批量：当期风险 / 阻塞 / 7 天未更新的项目（结果进 09:40 日报「本周体检」）
 *  - 周一 09:20  商机雷达巡查：当期进行中 / 合作中且写了目标的项目（结果进日报「本周新商机」）
 *  - 周一 10:00  闭环提醒：周度洞察待确认、商机超 14 天未处理时告警管理员（每周最多一条）
 *  - 周五 18:45  周度经营洞察草稿（排在 18:30 预测快照+告警评估之后；管理员确认后才分发）
 * 均按法定节假日日历跳过休息日；PROACTIVE_CRON_ENABLED=false 整体关闭。
 * 失败只告警运维（notifyAdmin，节流），不影响其它任务。
 */
const cron = require('./safeCron');
const { todayString } = require('../utils/businessDate');
const { isWorkday } = require('../utils/cnHolidays');

const PENDING_INSIGHT_HOURS = 48;    // 洞察生成 48 小时后仍未确认（周五 18:45 生成 → 周一 10:00 正好 63 小时，能被检出）
const UNTOUCHED_OPP_DAYS = 14;       // 商机发现 14 天后仍未处理
const REMIND_WINDOW_MS = 6 * 24 * 3600 * 1000;
const REMIND_RETRY_MS = 5 * 60 * 1000;
const remindThrottle = require('./notificationThrottle').createThrottle('proactive');

function enabled() {
  return String(process.env.PROACTIVE_CRON_ENABLED || '').toLowerCase() !== 'false';
}

async function guarded(label, fn) {
  if (!isWorkday(todayString())) { console.log(`[主动能力] ${todayString()} 非工作日，跳过${label}`); return null; }
  try {
    return await fn();
  } catch (err) {
    // 告警运维后继续抛出：让 safeCron 记 failed、按 5/10/20 分钟重试，重试耗尽才进死信
    console.error(`[主动能力] ${label}失败:`, err.message);
    require('./adminAlertService').notifyAdmin(`proactive_${label}`, `${label}失败`, String(err.message || err)).catch(() => {});
    throw err;
  }
}

/** 主动分析有没有被接住：洞察待确认、商机长期未处理 → 告警管理员（每周最多一条） */
async function remindPending() {
  const moment = require('moment');
  const { Op } = require('sequelize');
  const { WeeklyInsight, ProjectOpportunity, Project } = require('../models');
  const { markScoped } = require('../utils/scopeWhere');
  const pending = await WeeklyInsight.findAll({
    where: { status: 'pending', created_at: { [Op.lte]: moment().subtract(PENDING_INSIGHT_HOURS, 'hours').toDate() } },
    order: [['week_start', 'ASC']], raw: true,
  });
  // 只数还能处理的商机：项目已软删或已完成的，台账里看不到，不该一直告警
  const untouched = await ProjectOpportunity.count({
    where: { status: 'new', found_at: { [Op.lte]: moment().subtract(UNTOUCHED_OPP_DAYS, 'days').toDate() } },
    include: [{ model: Project, required: true, attributes: [], where: markScoped({ status: { [Op.ne]: '完成' } }) }],
  });
  if (!pending.length && !untouched) return null;
  if (!(await remindThrottle.claim('pending', REMIND_WINDOW_MS))) return null;
  const lines = [];
  if (pending.length) lines.push(`周度经营洞察 ${pending.length} 期待确认（最早 ${pending[0].week_start} 周）：到「闭环」页确认后才会变成行动项`);
  if (untouched) lines.push(`商机 ${untouched} 条超过 ${UNTOUCHED_OPP_DAYS} 天未处理：请到商机台账采纳或忽略`);
  const sent = await require('./adminAlertService').notifyAdmin('proactive_pending', '主动分析待处理', lines.join('\n'));
  if (!sent && process.env.AUDIT_MODE !== '1') {
    // 没发出去就不算提醒过：缩短窗口并抛错，交给 safeCron 的 5/10/20 分钟自动重试
    await remindThrottle.setWindow('pending', REMIND_RETRY_MS, 'failed').catch(() => {});
    console.warn('[主动能力] 闭环提醒发送失败，交给调度器重试');
    throw new Error('闭环提醒发送失败');
  }
  console.log(`[主动能力] 闭环提醒已发：洞察待确认 ${pending.length} 期，商机未处理 ${untouched} 条`);
  return { pending: pending.length, untouched, pending_weeks: pending.map((r) => r.week_start), sent: true };
}

/** 周五洞察要等 18:30 的预测评估跑完：当天没有评估记录就先补跑一次（共用 18:30 的锁） */
async function ensureForecastEvaluated() {
  const fc = require('./forecastCronService');
  if (await fc.hasEvaluatedForDate(todayString())) return;
  await cron.runOnce('30 18 * * *', () => fc.runDailyForecastJob('insight'));
}

function initProactiveCron() {
  if (!enabled()) { console.log('[主动能力] PROACTIVE_CRON_ENABLED=false，已禁用'); return; }

  cron.schedule('30 8 * * 1', () => guarded('项目体检批量', () => require('./projectHealthCheckService').runWeeklyBatch()),
    { timezone: 'Asia/Shanghai', recoverMissedExecutions: true });

  cron.schedule('20 9 * * 1', () => guarded('商机巡查', () => require('./opportunitySearchService').patrolInProgressProjects()),
    { timezone: 'Asia/Shanghai', recoverMissedExecutions: true });

  cron.schedule('0 10 * * 1', () => guarded('闭环提醒', remindPending),
    { timezone: 'Asia/Shanghai', recoverMissedExecutions: true });

  cron.schedule('45 18 * * 5', () => guarded('周度经营洞察', async () => {
    await ensureForecastEvaluated().catch((e) => console.error('[主动能力] 洞察前补跑预测评估失败(继续生成):', e.message));
    const row = await require('./weeklyInsightService').generate();
    console.log(`[主动能力] 周度经营洞察草稿已生成：${row.week_start}（${row.generated_by}），待管理员确认`);
    return row;
  }), { timezone: 'Asia/Shanghai', recoverMissedExecutions: true });

  console.log('[主动能力] 定时任务已注册（周一 08:30 项目体检 + 09:20 商机巡查 + 10:00 闭环提醒，周五 18:45 周度洞察）');
}

module.exports = { initProactiveCron, _internal: { guarded, enabled, ensureForecastEvaluated, remindPending, remindThrottle } };
