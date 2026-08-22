const cron = require('node-cron');
const cpsAlertService = require('./cpsAlertService');
const cpsSentinelService = require('./cpsSentinelService');
const popoService = require('./popoService');
const adminAlertService = require('./adminAlertService');
const { yesterdayString } = require('../utils/businessDate');

// 哨兵简报收件人。2026-08 上线阶段先只推 Leo 一人，误报率验证稳定后再扩大到
// 袁博 / liuziting / suzehong。留成环境变量以便调整时不必改代码发版。
const SENTINEL_RECEIVER = process.env.CPS_SENTINEL_RECEIVER || process.env.POPO_ADMIN_RECEIVER || '';

/**
 * 跑哨兵并推 POPO。best-effort：任何失败只记日志，绝不影响既有预警检测。
 * 无异动时也发一行「今日无异动」——让"没消息"和"系统挂了"可区分。
 */
async function runSentinelAndNotify(date) {
  try {
    const result = await cpsSentinelService.runSentinel(date, null);
    const text = cpsSentinelService.formatReport(result);
    console.log(`[CPS 哨兵] ${date} 异动 ${result.summary.total}（坏 ${result.summary.bad}）断供 ${result.summary.stale} 空白 ${result.summary.blank}`);
    if (!SENTINEL_RECEIVER) {
      console.warn('[CPS 哨兵] 未配置收件人(CPS_SENTINEL_RECEIVER)，仅记录日志');
      return result;
    }
    await popoService.sendTextSafe({ receiver: SENTINEL_RECEIVER, content: text });
    return result;
  } catch (err) {
    console.error('[CPS 哨兵] 执行失败(已忽略，不影响预警检测):', err.message);
    adminAlertService.notifyAdmin('cps_sentinel_failed', 'CPS 哨兵执行失败', err.message).catch(() => {});
    return null;
  }
}

function initCpsCron() {
  // 每天 09:00 执行 CPS 预警检测
  cron.schedule('0 9 * * *', async () => {
    console.log('[CPS Cron] 开始执行预警检测...');
    try {
      const date = yesterdayString();
      const events = await cpsAlertService.checkAlertsForDate(date);
      console.log(`[CPS Cron] 检测完成，产生 ${events.length} 条预警`);
      await runSentinelAndNotify(date);
    } catch (err) {
      console.error('[CPS Cron] 执行失败:', err.message);
      // 死人开关:cron 挂了必须有人知道。红线段曾因下游抛错被 catch 静默吞掉数月,
      // "没有推送"和"没有异常"在收件人眼里长得一模一样 —— 失败本身要成为一条推送。
      adminAlertService.notifyAdmin('cps_cron_failed', 'CPS 每日检测失败', err.message)
        .catch(() => {});
    }
  }, { timezone: 'Asia/Shanghai' });

  // 错过补偿：进程若在 09:00 因部署/宕机错过定时点，当天检测会被静默跳过。
  // 启动后延迟补跑一次；checkAlertsForDate 内部按 (rule_code, channel) 去重，重复跑幂等、不会产生重复预警。
  setTimeout(async () => {
    try {
      const date = yesterdayString();
      const events = await cpsAlertService.checkAlertsForDate(date);
      console.log(`[CPS Cron] 启动补偿检测完成(${date})，产生/确认 ${events.length} 条预警`);
      // 补偿只算不推：避免每次部署重启都给收件人重发一遍当天简报。
      const r = await cpsSentinelService.runSentinel(date, null).catch(() => null);
      if (r) console.log(`[CPS 哨兵] 启动补偿(仅计算，不推送) ${date} 异动 ${r.summary.total}`);
    } catch (err) {
      console.error('[CPS Cron] 启动补偿检测失败:', err.message);
    }
  }, 90 * 1000); // 延迟 90s 避开启动/迁移负载

  console.log('[CPS Cron] 定时任务已注册 (每日 09:00 预警 + 异动哨兵 + 启动补偿)');
}

module.exports = { initCpsCron };
