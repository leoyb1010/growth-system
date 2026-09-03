const cron = require('node-cron');
const cpsAlertService = require('./cpsAlertService');
const cpsSentinelService = require('./cpsSentinelService');
const cpsCohortForecastService = require('./cpsCohortForecastService');
const pushTargetService = require('./pushTargetService');
const adminAlertService = require('./adminAlertService');
const { yesterdayString } = require('../utils/businessDate');

const wan = (v) => `${(Number(v || 0) / 10000).toFixed(1)} 万元`;

/**
 * 队列断档告警（2026-09-03 一期新增）。
 *
 * 要说的是一件现有告警说不出口的事：**当月新签塌了，塌的是未来几个月的续费**。
 * 2026 年 8 月新签 −93%，当月实收只 −20%（收的还是 5–7 月队列的续费），
 * 所有基于「当日/当月实收」的规则于是全程沉默；真正的窟窿在 9/10/11 月才逐月显形。
 * 这条告警在断档发生的当月就把滞后影响算出来，正文里必须写清楚这是滞后影响，
 * 免得收件人拿它去对当月的实收对不上再反过来怀疑系统。
 *
 * best-effort：任何失败只记日志 + 走 notifyAdmin，绝不影响上游的预警检测与哨兵。
 */
async function runCohortGapAlert(date) {
  try {
    const gap = await cpsCohortForecastService.checkCohortGap(date);
    if (!gap) {
      console.log(`[CPS 队列] ${date} 未触发断档（新签相对前 3 月均值下滑未达 40%）`);
      return null;
    }
    const lines = [
      `CPS 队列断档 · ${gap.anchor_month}`,
      `本月排退后新签 ${gap.current_cohort.toLocaleString()} 单，前 3 个月均值 ${gap.baseline_cohort.toLocaleString()} 单，下滑 ${gap.drop_pct}%。`,
      '',
      '影响是滞后的 —— 当月实收多半还看不出来（收的是往月队列的续费），',
      `按队列模型（月留存 ${gap.retention}，续费 ARPU ${gap.arpu_ren}）往后推：`,
      ...gap.impacts.map((i) => `· ${i.month}（第 ${i.horizon} 个月）续费预计 ${wan(i.renewal_gmv)}，比不断档少 ${wan(i.lost_gmv)}（${i.drop_pct}%）`),
      '',
      '要看的是「这个月还能签回多少」，不是「这个月收了多少」。',
    ];
    const text = lines.join('\n');
    // 真去重（2026-09-03 复审 S1）：collapseId 只是 APNs 的折叠键，站内与 POPO 都不认它——
    // 不查一下，同一个月的断档会从触发那天起每天一条 critical 直到月底，
    // 正是这条告警自己要防的「狼来了」。规则：同一个月只发一次；等级升高再发一次。
    const { Notification } = require('../models');
    const { Op } = require('sequelize');
    const already = await Notification.findOne({
      where: {
        type: 'cps_alert',
        created_at: { [Op.gte]: new Date(Date.now() - 45 * 86400000) },
        data_json: { [Op.like]: `%"cohort_gap_month":"${gap.anchor_month}"%` },
      },
      order: [['created_at', 'DESC']],
      raw: true,
    });
    if (already) {
      let prevLevel = null;
      try { prevLevel = JSON.parse(already.data_json || '{}').cohort_gap_level || null; } catch (e) { prevLevel = null; }
      const escalated = gap.level === 'critical' && prevLevel !== 'critical';
      if (!escalated) {
        console.log(`[CPS 队列] ${date} ${gap.anchor_month} 断档已通知过（${prevLevel || '?'}，${already.created_at}），本次不重发`);
        return { ...gap, deduped: true };
      }
    }
    await pushTargetService.notifyTarget({
      type: 'cps_alert',
      channels: ['inapp', 'popo'],
      level: gap.level,
      title: `CPS 队列断档 ${gap.anchor_month}（新签 −${gap.drop_pct}%）`,
      body: text,
      link: '/cps?tab=forecast',
      popo: { content: text },
      // 去重键落在 data_json 里（上面的 findOne 就查它），collapseId 只服务 APNs 折叠
      data: { cohort_gap_month: gap.anchor_month, cohort_gap_level: gap.level, drop_pct: gap.drop_pct },
      collapseId: `cps_cohort_gap_${gap.anchor_month}`,
    });
    console.log(`[CPS 队列] ${date} 断档告警已推送（${gap.level}，新签 −${gap.drop_pct}%）`);
    return gap;
  } catch (err) {
    console.error('[CPS 队列] 断档检测失败:', err.message);
    adminAlertService.notifyAdmin('cps_cohort_gap_failed', `CPS 队列断档检测失败 ${date}`, err.message)
      .catch((e) => console.error('[CPS 队列] 管理员告警未送达:', e.message));
    return null;
  }
}

/**
 * 跑哨兵并推 POPO。best-effort：任何失败只记日志，绝不影响既有预警检测。
 * 无异动时也发一行「今日无异动」——让"没消息"和"系统挂了"可区分。
 */
async function runSentinelAndNotify(date) {
  try {
    const result = await cpsSentinelService.runSentinel(date, null);
    const text = cpsSentinelService.formatReport(result);
    console.log(`[CPS 哨兵] ${date} 异动 ${result.summary.total}（坏 ${result.summary.bad}）断供 ${result.summary.stale} 空白 ${result.summary.blank}`);
    await pushTargetService.notifyTarget({
      type: 'cps_alert',
      channels: ['inapp', 'popo'],
      level: result.summary?.bad > 0 ? 'critical' : 'info',
      title: `CPS 异动哨兵 ${date}`,
      body: text,
      link: '/cps?tab=research',
      popo: { content: text },
      collapseId: `cps_sentinel_${date}`,
    });
    return result;
  } catch (err) {
    console.error('[CPS 哨兵] 执行失败:', err.message);
    // 这里不重抛（不能因为哨兵挂了就连带掐掉上游的预警检测），但**必须**外发一次。
    // 上面那句注释写着"无异动时也发一行，让没消息和系统挂了可区分"——
    // 而原来这个 catch 恰恰把"系统挂了"变回了"没消息"：detectStale / detectBlank /
    // aggregate / redline 任一抛错，当天一条推送都不会有，收件人看到的和"今日无异动"一模一样。
    // 双路外发（2026-09-03 审计 S2）：原来只走 notifyTarget，而 notifyTarget 依赖
    // 目标账号有邮箱——目标账号恰恰没有，于是「死人开关」自己也死在同一条链路上。
    // notifyAdmin 走的是 .env 里独立配置的 POPO_ADMIN_RECEIVER，与用户表无关，
    // 是当前唯一一条不依赖账号配置的外发路径。两路都发，重复一条远好过一条都没有。
    const failText = `哨兵未能产出当日报告：${err.message}\n今天没有「无异动」那行，不代表没有异动。`;
    // 串联而不是并联（2026-09-03 复审 H2）：生产上 POPO_ADMIN_RECEIVER 与目标账号是同一个人，
    // 两路同时发 = 同一个人每次收两条。先走目标路径；它没能送出 POPO（或抛错）时才走管理员通道，
    // 「死人开关」的独立性不变，重复没了。
    const adminFallback = () => adminAlertService.notifyAdmin('cps_sentinel_failed', `CPS 异动哨兵执行失败 ${date}`, failText)
      .catch((e) => console.error('[CPS 哨兵] 管理员告警未送达:', e.message));
    pushTargetService.notifyTarget({
      type: 'cps_alert', channels: ['inapp', 'popo'], level: 'critical',
      title: `CPS 异动哨兵执行失败 ${date}`,
      body: failText,
      link: '/cps?tab=research',
      collapseId: 'cps_sentinel_failed',
    })
      .then((r) => ((r && r.popo > 0) ? null : adminFallback()))
      .catch((notifyError) => { console.error('[CPS 哨兵] 失败通知未送达:', notifyError.message); return adminFallback(); });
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
      // 队列断档：独立 try（在函数内部），哨兵失败不该连带掐掉它，反之亦然
      await runCohortGapAlert(date);
    } catch (err) {
      console.error('[CPS Cron] 执行失败:', err.message);
      // 死人开关:cron 挂了必须有人知道。红线段曾因下游抛错被 catch 静默吞掉数月,
      // "没有推送"和"没有异常"在收件人眼里长得一模一样 —— 失败本身要成为一条推送。
      pushTargetService.notifyTarget({
        type: 'cps_alert', channels: ['inapp', 'popo'], level: 'critical',
        title: 'CPS 每日检测失败', body: err.message, link: '/cps',
        collapseId: 'cps_cron_failed',
      }).catch((notifyError) => console.error('[CPS Cron] 失败通知未送达:', notifyError.message));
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

  console.log('[CPS Cron] 定时任务已注册 (每日 09:00 预警 + 异动哨兵 + 队列断档 + 启动补偿)');
}

module.exports = { initCpsCron, runCohortGapAlert };
