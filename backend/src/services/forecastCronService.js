/**
 * 主动预测定时任务：
 *  - 每日 18:30 生成预测快照 + 评估告警（避开 09–11 点录入高峰；日内新鲜度由录入后重拍保证）
 *  - 每周一 09:00 经营预测周报（先确保当日快照存在）
 *  - 启动补偿（照 cpsCronService 模式）：部署/宕机错过定时点时，启动后补跑一次；
 *    快照 upsert 幂等 + 告警冷却期去重，重复跑无副作用。
 *    判据是「当日是否已评估」（forecast_eval_runs），不是「当日有没有快照」——
 *    录入后重拍也会留下当日快照，拿它判会让 18:30 之前重启过的日子告警评估缺席（2026-09-04 M8）。
 *  - FORECAST_CRON_ENABLED=false 可整体关闭。
 */
const cron = require('./safeCron');
const pushTargetService = require('./pushTargetService');
const adminAlertService = require('./adminAlertService');
const { ForecastEvalRun } = require('../models');
const { takeDailySnapshots } = require('./forecastSnapshotService');
const { evaluateForDate, ensureDefaultRules } = require('./forecastAlertService');
const { sendWeeklyDigest } = require('./forecastDigestService');
const { todayString } = require('../utils/businessDate');

// 18:30 每日任务当天是否已外发过失败告警（进程内；重启后至多再发一次，可接受）
let dailyFailureNotifiedDay = null;

function notifyForecastFailure(detail) {
  // 双路外发（2026-09-03 审计 S2）：notifyTarget 依赖目标账号有邮箱，而生产上没有，
  // 于是这条「死人开关」自己也是哑的。notifyAdmin 走 .env 的 POPO_ADMIN_RECEIVER，
  // 不依赖用户表配置，是唯一不会被账号问题连累的路径。
  // 串联（2026-09-03 复审 H2）：管理员 receiver 与目标账号在生产是同一个人，并联 = 每次两条。
  // 目标路径送出了 POPO 就到此为止；没送出（或抛错）才走不依赖用户表的管理员通道。
  const adminFallback = () => adminAlertService.notifyAdmin('forecast_cron_failed', '预测定时任务失败', detail)
    .catch((error) => console.error('[预测 Cron] 管理员告警未送达:', error.message));
  return pushTargetService.notifyTarget({
    type: 'forecast_alert', channels: ['inapp', 'popo'], level: 'critical', reason: 'system', critical: true,
    title: '预测定时任务失败', body: detail, link: '/forecast',
    collapseId: 'forecast_cron_failed',
  })
    .then((r) => ((r && r.popo > 0) ? r : adminFallback()))
    .catch((error) => { console.error('[预测 Cron] 失败通知未送达:', error.message); return adminFallback(); });
}

/** 当日是否已经跑过「快照 + 告警评估」（不是「有没有快照」）。 */
async function hasEvaluatedForDate(day) {
  const row = await ForecastEvalRun.findOne({ where: { eval_date: day }, attributes: ['id'], raw: true });
  return !!row;
}

/** 记下「这一天评估过了」；同日重复跑只是原地更新。 */
async function markEvaluated(day, alerts = 0, source = 'cron') {
  const [row, created] = await ForecastEvalRun.findOrCreate({
    where: { eval_date: day },
    defaults: { alerts, source },
  });
  if (!created) await row.update({ alerts, source });
  return row;
}

/** 业务时区（Asia/Shanghai）是否已过当日 18:30 的评估点。 */
function isAfterDailyEvalTime(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === 'hour')?.value);
  const m = Number(parts.find((p) => p.type === 'minute')?.value);
  return h > 18 || (h === 18 && m >= 30);
}

/** 启动补偿是否需要补跑：当日尚未评估即补（快照存在与否不作数）。 */
async function shouldRunStartupCompensation(day) {
  return !(await hasEvaluatedForDate(day));
}

async function runDailyForecastJob(source = 'cron') {
  const day = todayString();
  // 先刷新离线回放（区间/概率的残差来源）：季度刚过补录窗那天，新季度的样本当晚就进区间。
  // best-effort：回放失败只记日志，快照照常用上一份残差模型（或经验常数）。
  try {
    const bt = require('./forecastBacktestService');
    bt.resetCache();
    await bt.runAndPersist({ today: day });
  } catch (e) { console.error('[预测 Cron] 离线回放失败（不影响快照）:', e.message); }
  const batch = await takeDailySnapshots(day);
  if (!batch || batch.saved === 0 || batch.errors?.length) {
    throw new Error(`预测快照未完整生成：${(batch?.errors || ['没有快照']).join('；')}`);
  }
  const events = await evaluateForDate(day);
  await markEvaluated(day, events.length, source);
  return { day, alerts: events.length };
}

function initForecastCron() {
  if (String(process.env.FORECAST_CRON_ENABLED).toLowerCase() === 'false') {
    console.log('[预测 Cron] FORECAST_CRON_ENABLED=false，已禁用');
    return;
  }

  // 默认告警规则补种（异步 best-effort，不阻塞启动）
  ensureDefaultRules().catch((e) => console.error('[预测 Cron] 默认规则补种失败:', e.message));

  // 每日 18:30 快照 + 告警（2026-09-03 二期 M-7，原 09:30）
  // 改时间的理由：audit_logs 显示 KPI 录入集中在 09–11 点，09:30 正落在录入高峰中间，
  // 拍到的是「今天录了一半」的状态；7 日对比于是变成「半截 vs 半截」，噪声全进了告警。
  // 18:30 在录入结束之后，是当天最完整的一次；日内的新鲜度由「录入后 debounce 重拍」
  // （forecastSnapshotService.scheduleSnapshotRebuild，kpiController 触发）保证，两者互补：
  // 重拍管「刚录完就要看到」，18:30 管「没人录的日子也有一份基线」。
  // 告警仍只在这一次统一评估：重拍不评估告警，否则每改一个数就刷一批通知。
  cron.schedule('30 18 * * *', async () => {
    console.log('[预测 Cron] 开始每日快照与告警评估...');
    try {
      const r = await runDailyForecastJob();
      console.log(`[预测 Cron] 完成：${r.day}，新告警 ${r.alerts} 条`);
    } catch (err) {
      console.error('[预测 Cron] 每日任务失败:', err.message);
      // safeCron 会按 5/10/20 分钟自动重试（2026-10-17）：同一天只在第一次失败时外发，
      // 避免 35 分钟内连发 4 条；3 次都失败时由 safeCron 的死信告警再通知一次。
      const day = todayString();
      if (dailyFailureNotifiedDay !== day) {
        dailyFailureNotifiedDay = day;
        await notifyForecastFailure(err.message);
      }
      throw err;
    }
  }, { timezone: 'Asia/Shanghai', recoverMissedExecutions: true });  // 错过整点即补跑（无夏令时，安全；快照/告警幂等）

  // 每周一 09:00 经营预测周报（先补当日快照，保证周报数据是新鲜的）
  // 周一早上还没人录数据，这一份快照与上周日 18:30 那份同底，「较上周」比的是两个完整日，
  // 不再是「衰减到第 N 天 vs 衰减到第 M 天」（收官公式改成观测口径后，同底即同值）。
  cron.schedule('0 9 * * 1', async () => {
    console.log('[预测 Cron] 开始周一经营预测周报...');
    try {
      await takeDailySnapshots(todayString());
      const sent = await sendWeeklyDigest(todayString());
      // sendWeeklyDigest 自己吞错返回 {ok:false}：不看返回值，「周报没发出去」和「发出去了」长得一样
      if (!sent || sent.ok === false) throw new Error(`周报未发出：${(sent && sent.error) || '未知原因'}`);
    } catch (err) {
      console.error('[预测 Cron] 周报任务失败:', err.message);
      notifyForecastFailure(err.message);
    }
  }, { timezone: 'Asia/Shanghai', recoverMissedExecutions: true });

  // 启动补偿：当天还没评估过则补跑（延迟 3 分钟避开启动/迁移负载，且排在 CPS 补偿(90s)之后）。
  // 判据必须是「已评估」而不是「有快照」：录入后重拍留下的快照会让这里误以为今天跑过了。
  setTimeout(async () => {
    try {
      if (!(await shouldRunStartupCompensation(todayString()))) return;
      // 18:30 之前的补偿只拍快照、不评估告警（2026-09-11 审计）：白天发版会落在录入高峰里，
      // 用「录了一半」的快照建告警正是 M-7 把定时点挪到 18:30 要避开的；而且事件一建就有
      // 7 天冷却，当晚 18:30 反而无法再建纠正事件。18:30 之后才做完整评估。
      if (!isAfterDailyEvalTime()) {
        const batch = await takeDailySnapshots(todayString());
        console.log(`[预测 Cron] 启动补偿（未到 18:30）：只刷新快照 ${batch?.saved ?? 0} 份，告警留待 18:30 统一评估`);
        return;
      }
      console.log('[预测 Cron] 启动补偿：当日尚未评估，补跑...');
      // 与 18:30 定时共用同一把 safeCron 锁：18:27–18:30 之间发版时两者会同时评估，
      // 冷却期「先查后建」挡不住并发，会建出重复事件、发出重复通知。
      const r = await cron.runOnce('30 18 * * *', () => runDailyForecastJob('startup'));
      if (r && r.skipped) { console.log('[预测 Cron] 启动补偿：定时任务已在跑或已完成，跳过'); return; }
      console.log(`[预测 Cron] 启动补偿完成：${r.day}，新告警 ${r.alerts} 条`);
    } catch (err) {
      console.error('[预测 Cron] 启动补偿失败:', err.message);
      notifyForecastFailure(err.message);
    }
  }, 3 * 60 * 1000);

  console.log('[预测 Cron] 定时任务已注册（每日 18:30 快照告警 + 周一 09:00 周报 + 录入后重拍 + 启动补偿）');
}

module.exports = {
  isAfterDailyEvalTime,
  initForecastCron, runDailyForecastJob,
  hasEvaluatedForDate, markEvaluated, shouldRunStartupCompensation,
};
