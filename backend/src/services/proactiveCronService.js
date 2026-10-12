/**
 * 主动能力定时任务（2026-10）
 *  - 周一 08:30  项目体检批量：当期风险 / 阻塞 / 7 天未更新的项目（结果进 09:40 日报「本周体检」）
 *  - 周一 09:20  商机雷达巡查：当期进行中 / 合作中且写了目标的项目（结果进日报「本周新商机」）
 *  - 周五 18:45  周度经营洞察草稿（排在 18:30 预测快照+告警评估之后；管理员确认后才分发）
 * 均按法定节假日日历跳过休息日；PROACTIVE_CRON_ENABLED=false 整体关闭。
 * 失败只告警运维（notifyAdmin，节流），不影响其它任务。
 */
const cron = require('./safeCron');
const { todayString } = require('../utils/businessDate');
const { isWorkday } = require('../utils/cnHolidays');

function enabled() {
  return String(process.env.PROACTIVE_CRON_ENABLED || '').toLowerCase() !== 'false';
}

async function guarded(label, fn) {
  if (!isWorkday(todayString())) { console.log(`[主动能力] ${todayString()} 非工作日，跳过${label}`); return null; }
  try {
    return await fn();
  } catch (err) {
    console.error(`[主动能力] ${label}失败:`, err.message);
    require('./adminAlertService').notifyAdmin(`proactive_${label}`, `${label}失败`, String(err.message || err)).catch(() => {});
    return null;
  }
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

  cron.schedule('45 18 * * 5', () => guarded('周度经营洞察', async () => {
    await ensureForecastEvaluated().catch((e) => console.error('[主动能力] 洞察前补跑预测评估失败(继续生成):', e.message));
    const row = await require('./weeklyInsightService').generate();
    console.log(`[主动能力] 周度经营洞察草稿已生成：${row.week_start}（${row.generated_by}），待管理员确认`);
    return row;
  }), { timezone: 'Asia/Shanghai', recoverMissedExecutions: true });

  console.log('[主动能力] 定时任务已注册（周一 08:30 项目体检 + 09:20 商机巡查 + 周五 18:45 周度洞察）');
}

module.exports = { initProactiveCron, _internal: { guarded, enabled, ensureForecastEvaluated } };
