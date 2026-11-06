const cron = require('./safeCron');
const cpsAlertService = require('./cpsAlertService');
const cpsSentinelService = require('./cpsSentinelService');
const cpsCohortForecastService = require('./cpsCohortForecastService');
const pushTargetService = require('./pushTargetService');
const adminAlertService = require('./adminAlertService');
const alertMemory = require('./alertMemoryService');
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
 * （正文由下面的 formatCohortGapText 生成，外发与去重在 runCohortGapAlert。）
 */
/**
 * 断档推送正文（纯函数，便于单测）。
 * impacts[].drop_pct 是「相对不断档的反事实」的跌幅，本身就是负数（-14.1）；
 * 文案里已经写了「少」，再原样拼负号就成了「少 98.3 万元（-14.1%）」的双重否定
 * （2026-09-04 修）。符号只写一次：数字取绝对值，方向由「少」承担。
 */
function formatCohortGapText(gap) {
  const absPct = (v) => (Number.isFinite(Number(v)) ? Math.abs(Number(v)) : v);
  const lines = [
    `CPS 队列断档 · ${gap.anchor_month}`,
    `本月排退后新签 ${gap.current_cohort.toLocaleString()} 单，前 3 个月均值 ${gap.baseline_cohort.toLocaleString()} 单，下滑 ${absPct(gap.drop_pct)}%。`,
    '',
    '影响是滞后的 —— 当月实收多半还看不出来（收的是往月队列的续费），',
    `按队列模型（月留存 ${gap.retention}，续费 ARPU ${gap.arpu_ren}）往后推：`,
    ...gap.impacts.map((i) => `· ${i.month}（第 ${i.horizon} 个月）续费预计 ${wan(i.renewal_gmv)}，比不断档少 ${wan(i.lost_gmv)}（${i.drop_pct == null ? '—' : `${absPct(i.drop_pct)}%`}）`),
    '',
    '要看的是「这个月还能签回多少」，不是「这个月收了多少」。',
  ];
  return lines.join('\n');
}

async function runCohortGapAlert(date) {
  try {
    const gap = await cpsCohortForecastService.checkCohortGap(date);
    if (!gap) {
      console.log(`[CPS 队列] ${date} 未触发断档（新签相对前 3 月均值下滑未达 40%）`);
      return null;
    }
    const text = formatCohortGapText(gap);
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
      deliveryClass: 'business_critical',
      reason: 'threshold',
      muteKey: `cps_cohort_gap:${gap.anchor_month}`,
      title: `CPS 队列断档 ${gap.anchor_month}（新签 −${gap.drop_pct}%）`,
      body: text,
      link: '/cps?tab=forecast',
      popo: { content: text },
      // 去重键落在 data_json 里（上面的 findOne 就查它），collapseId 只服务 APNs 折叠
      data: { summary_extra: true, cohort_gap_month: gap.anchor_month, cohort_gap_level: gap.level, drop_pct: gap.drop_pct },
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
/**
 * @param {string} date
 * @param {{ sentinelPromise?: Promise, appendix?: string|null }} opts
 *   sentinelPromise：与每日分析员段共用同一次哨兵计算（不传则自己算，行为与此前一致）
 *   appendix：今日简报 + P0 事项（活系统一期），拼在哨兵正文后面合并成一条推送，沿用同一个 collapseId
 */
async function runSentinelAndNotify(date, opts = {}) {
  try {
    const result = await (opts.sentinelPromise || cpsSentinelService.runSentinel(date, null));
    // 近 7 天以「新增」身份提醒过的、或被收件人静音的异动只计入「持续中」，不再逐条重复
    const targetId = await pushTargetService.resolveTargetUserId().catch(() => null);
    const known = await alertMemory.knownSentinelFingerprints(targetId).catch(() => null);
    const text = cpsSentinelService.formatReport(result, { known }) + (opts.appendix ? `\n${opts.appendix}` : '');
    const memory = cpsSentinelService.reportFingerprints(result, known);
    const fresh = memory.new_fingerprints.length;
    console.log(`[CPS 哨兵] ${date} 异动 ${result.summary.total}（坏 ${result.summary.bad}，新增 ${fresh}）断供 ${result.summary.stale} 空白 ${result.summary.blank}`);
    await pushTargetService.notifyTarget({
      type: 'cps_alert',
      channels: ['inapp', 'popo'],
      level: fresh > 0 || result.no_data ? 'critical' : (memory.fingerprints.length ? 'warning' : 'info'),
      deliveryClass: 'business_critical',
      reason: 'threshold',
      // 客诉红线越线：不可静音、立即发
      critical: Number(result.summary && result.summary.redline_over) > 0,
      title: fresh > 0 ? `CPS 异动哨兵 ${date} · ${fresh} 项新异动` : `CPS 异动哨兵 ${date}`,
      body: text,
      link: '/cps?tab=research',
      popo: { content: text },
      data: { sentinel_date: date, ...memory, mute_keys: memory.fingerprints },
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
      type: 'cps_alert', channels: ['inapp', 'popo'], level: 'critical', reason: 'system', critical: true,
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

/**
 * 每日四段各自独立（2026-09-04 L7；2026-11-06 加第四段每日分析员）：预警检测 / 每日分析员 / 异动哨兵 / 队列断档。
 * 此前三者写在同一个 try 里，注释却声称「独立」——checkAlertsForDate 一抛，
 * 哨兵与断档当天一个都不跑，收件人只收到一条「每日检测失败」，看不出另外两段其实没跑。
 * 现在：每段自己 try/catch，失败各自外发（目标账号 → 管理员通道兜底），后面的段照跑。
 * 返回各段结果便于单测与补偿路径核对。
 */
async function runDailyCpsJob(date = yesterdayString()) {
  const result = { date, alerts: null, sentinel: null, cohort_gap: null, insights: null, errors: [] };
  try {
    const events = await cpsAlertService.checkAlertsForDate(date);
    result.alerts = events.length;
    console.log(`[CPS Cron] 检测完成，产生 ${events.length} 条预警`);
  } catch (err) {
    result.errors.push(`alerts: ${err.message}`);
    console.error('[CPS Cron] 预警检测失败:', err.message);
    // 死人开关:cron 挂了必须有人知道。红线段曾因下游抛错被 catch 静默吞掉数月,
    // "没有推送"和"没有异常"在收件人眼里长得一模一样 —— 失败本身要成为一条推送。
    // 串联兜底（同哨兵）：目标路径没送出 POPO 才走不依赖用户表的管理员通道。
    const adminFallback = () => adminAlertService.notifyAdmin('cps_alert_check_failed', `CPS 预警检测失败 ${date}`, err.message)
      .catch((e) => console.error('[CPS Cron] 管理员告警未送达:', e.message));
    await pushTargetService.notifyTarget({
      type: 'cps_alert', channels: ['inapp', 'popo'], level: 'critical', reason: 'system', critical: true,
      title: 'CPS 每日检测失败', body: err.message, link: '/cps',
      collapseId: 'cps_cron_failed',
    })
      .then((r) => ((r && r.popo > 0) ? null : adminFallback()))
      .catch((notifyError) => { console.error('[CPS Cron] 失败通知未送达:', notifyError.message); return adminFallback(); });
  }
  // 哨兵只算一次：分析员段与哨兵推送段共用同一个 promise。.catch 只是防「未处理拒绝」，
  // 失败本身仍由两段各自处理（哨兵段照旧外发失败通知，分析员段降级为缺哨兵输入）。
  const sentinelPromise = cpsSentinelService.runSentinel(date, null);
  sentinelPromise.catch(() => {});
  // 第四段（活系统一期）：AI 每日分析员。放在哨兵推送之前，是为了把今日简报 + P0 事项并进同一条早报；
  // 它自己 try/catch、失败外发，并且有总超时——绝不拖垮或拦住后面的哨兵推送与队列断档。
  const insights = await runInsightsSegment(date, { sentinelPromise });
  // errors 只记预警检测段（既有约定）；分析员段的成败单独记在 insights 上，失败时 failed=true
  result.insights = insights
    ? { mode: insights.mode, items: insights.items.length, created: insights.created, ai_error: insights.ai_error }
    : { failed: true };
  // 哨兵与断档各自在函数内部 try/catch（失败走 notifyAdmin），这里只保证「前一段挂了后一段照跑」
  result.sentinel = await runSentinelAndNotify(date, { sentinelPromise, appendix: insights ? insights.popo_appendix : null });
  if (!result.sentinel && insights) await pushBriefAlone(date, insights);
  result.cohort_gap = await runCohortGapAlert(date);
  return result;
}

/**
 * 每日分析员段（2026-11-06 活系统一期）。best-effort：任何失败只记日志 + 外发，返回 null。
 * 外发走与其它段同一条串联兜底（目标账号 → 没送出 POPO 才走管理员通道）。
 * notify=false（启动补偿 / 手动重跑）时只算不推。
 */
async function runInsightsSegment(date, { sentinelPromise = null, notify = true } = {}) {
  try {
    const insightService = require('./cpsInsightService');
    const r = await insightService.runDailyInsights(date, { sentinelPromise });
    console.log(`[CPS 分析员] ${date} 完成：${r.mode === 'ai' ? 'AI' : `规则版（${r.ai_error}）`}，${r.items.length} 条（新 ${r.created}），丢弃 ${r.dropped.length}`);
    return r;
  } catch (err) {
    console.error('[CPS 分析员] 执行失败:', err.message);
    if (!notify) return null;
    const failText = `AI 每日分析员未能产出今日简报：${err.message}\n哨兵、预警与队列断档照常运行；作战室今天显示的是上一期简报。`;
    const adminFallback = () => adminAlertService.notifyAdmin('cps_insights_failed', `CPS 每日分析员失败 ${date}`, failText)
      .catch((e) => console.error('[CPS 分析员] 管理员告警未送达:', e.message));
    await pushTargetService.notifyTarget({
      type: 'cps_alert', channels: ['inapp', 'popo'], level: 'warning', reason: 'system',
      title: `CPS 每日分析员失败 ${date}`, body: failText, link: '/cps?tab=warroom',
      collapseId: 'cps_insights_failed',
    })
      .then((r) => ((r && r.popo > 0) ? null : adminFallback()))
      .catch((notifyError) => { console.error('[CPS 分析员] 失败通知未送达:', notifyError.message); return adminFallback(); });
    return null;
  }
}

/** 哨兵段失败、但简报已生成：简报单独发一条（哨兵失败通知已由哨兵段发出） */
async function pushBriefAlone(date, insights) {
  try {
    const text = `CPS 今日简报 · ${date}${insights.popo_appendix}`;
    await pushTargetService.notifyTarget({
      type: 'cps_alert', channels: ['inapp', 'popo'], level: 'info', reason: 'threshold',
      title: `CPS 今日简报 ${date}`, body: text, link: '/cps?tab=warroom', popo: { content: text },
      data: { brief_date: date }, collapseId: `cps_brief_${date}`,
    });
  } catch (e) {
    console.error('[CPS 分析员] 简报单独推送失败:', e.message);
  }
}

// 09:00 定时与启动补偿共用同一个 safeCron 去重键（L8）：补偿走 cron.runOnce(同一个键)，
// 部署恰在 09:00 前后时两者互斥，当天定时已跑完的就不再补。
const DAILY_CRON = '0 9 * * *';

async function dailyCronJob() {
  console.log('[CPS Cron] 开始执行预警检测...');
  try {
    await runDailyCpsJob(yesterdayString());
  } catch (err) {
    // runDailyCpsJob 内部已分段兜底，这里只防「兜底本身抛错」把 cron 回调变成未处理拒绝
    console.error('[CPS Cron] 执行失败:', err.message);
  }
}

/**
 * 启动补偿（只算不推）：阈值检测补跑 + 哨兵只计算。
 * 09:00 之前不补：定时任务稍后就会完整跑一遍；在它之前占用同一个键会让当天的哨兵简报被吞掉。
 * 09:00 之后走 runOnce(DAILY_CRON)：当天定时已跑过（done）就跳过；没跑过（进程当时不在）才补，且与定时互斥。
 */
async function compensationJob() {
  const date = yesterdayString();
  const events = await cpsAlertService.checkAlertsForDate(date);
  console.log(`[CPS Cron] 启动补偿检测完成(${date})，产生/确认 ${events.length} 条预警`);
  // 哨兵补偿只算不推：避免每次部署重启都给收件人重发一遍当天简报。
  // 上面的阈值检测若新建了事件，raiseAlert 仍会照常通知（已存在的事件不重发）。
  // 失败不能再 `catch(() => null)` 静默成「无异动」（M1）：记日志并告警管理员（节流）。
  let r = null;
  try {
    r = await cpsSentinelService.runSentinel(date, null);
  } catch (err) {
    console.error(`[CPS 哨兵] 启动补偿计算失败 ${date}:`, err.message);
    adminAlertService.notifyAdmin('cps_sentinel_failed', `CPS 异动哨兵执行失败 ${date}`,
      `启动补偿时哨兵未能产出结果：${err.message}\n这不代表没有异动。`)
      .catch((e) => console.error('[CPS 哨兵] 管理员告警未送达:', e.message));
    return { date, alerts: events.length, sentinel: null, sentinel_error: err.message };
  }
  console.log(`[CPS 哨兵] 启动补偿(仅计算，不推送) ${date} 异动 ${r.summary.total}`);
  // 分析员同样只算不推：进程错过 09:00 时，作战室当天也要有简报
  const insights = await runInsightsSegment(date, { sentinelPromise: Promise.resolve(r), notify: false });
  return { date, alerts: events.length, sentinel: r.summary.total, insights: insights ? insights.mode : null };
}

async function startupCompensation(now = new Date()) {
  const { slotOf } = cron.__private || {};
  const hhmm = slotOf ? slotOf(now) : `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  if (hhmm < '09:00') return { skipped: 'before_cron' };
  return cron.runOnce(DAILY_CRON, compensationJob);
}

function initCpsCron() {
  // 每天 09:00 执行 CPS 预警检测 + 异动哨兵 + 队列断档（三段独立，见 runDailyCpsJob）
  // recoverMissedExecutions：进程若在整点前后被事件循环阻塞/系统休眠错过了 09:00，醒来即补跑
  //（Asia/Shanghai 无夏令时，不存在重复触发的时钟回拨；各段内部均幂等/去重）。
  cron.schedule(DAILY_CRON, dailyCronJob, { timezone: 'Asia/Shanghai', recoverMissedExecutions: true });

  // 错过补偿：进程若在 09:00 因部署/宕机错过定时点，当天检测会被静默跳过。
  // 启动后延迟补跑一次；checkAlertsForDate 内部按 (rule_code, channel) 去重，重复跑幂等、不会产生重复预警。
  setTimeout(async () => {
    try {
      await startupCompensation();
    } catch (err) {
      console.error('[CPS Cron] 启动补偿检测失败:', err.message);
    }
  }, 90 * 1000); // 延迟 90s 避开启动/迁移负载

  console.log('[CPS Cron] 定时任务已注册 (每日 09:00 预警 + 每日分析员 + 异动哨兵 + 队列断档 + 启动补偿)');
}

module.exports = {
  initCpsCron, runCohortGapAlert, runDailyCpsJob, runInsightsSegment,
  _internal: { formatCohortGapText, runSentinelAndNotify, runInsightsSegment, pushBriefAlone, dailyCronJob, compensationJob, startupCompensation, DAILY_CRON },
};
