const cron = require('node-cron');
const cpsAlertService = require('./cpsAlertService');
const { yesterdayString } = require('../utils/businessDate');

function initCpsCron() {
  // 每天 09:00 执行 CPS 预警检测
  cron.schedule('0 9 * * *', async () => {
    console.log('[CPS Cron] 开始执行预警检测...');
    try {
      const date = yesterdayString();
      const events = await cpsAlertService.checkAlertsForDate(date);
      console.log(`[CPS Cron] 检测完成，产生 ${events.length} 条预警`);
    } catch (err) {
      console.error('[CPS Cron] 执行失败:', err.message);
    }
  }, { timezone: 'Asia/Shanghai' });

  // 错过补偿：进程若在 09:00 因部署/宕机错过定时点，当天检测会被静默跳过。
  // 启动后延迟补跑一次；checkAlertsForDate 内部按 (rule_code, channel) 去重，重复跑幂等、不会产生重复预警。
  setTimeout(async () => {
    try {
      const date = yesterdayString();
      const events = await cpsAlertService.checkAlertsForDate(date);
      console.log(`[CPS Cron] 启动补偿检测完成(${date})，产生/确认 ${events.length} 条预警`);
    } catch (err) {
      console.error('[CPS Cron] 启动补偿检测失败:', err.message);
    }
  }, 90 * 1000); // 延迟 90s 避开启动/迁移负载

  console.log('[CPS Cron] 定时任务已注册 (每日 09:00 + 启动补偿)');
}

module.exports = { initCpsCron };
