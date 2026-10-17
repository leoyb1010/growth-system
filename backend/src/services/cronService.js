const cron = require('./safeCron');
const { Op } = require('sequelize');
const { generateWeeklyReportData } = require('./weeklyReportService');
const { sendWeeklyReportToFeishu } = require('./feishuService');
const {
  WeeklyReport, RefreshToken, AiResultCache, AiUserDigest, AiUserDigestItem, AuditLog, EmailLog, Notification,
  AiCallLog, AgentRequest, ScheduledRun, NotificationDelivery,
} = require('../models');
const sequelize = require('../../config/database');
const { notifyAdmin } = require('./adminAlertService');
const moment = require('moment');

/**
 * 异地副本兜底(应用内执行)：把 backend/backups 下最新的 daily 备份复制到 iCloud 目录。
 * 背景：系统 crontab 里的 rsync 因 macOS TCC 无权写 iCloud(cron 无用户会话授权)连败多日；
 * 本 node 进程由用户会话拉起，有权限。幂等：目标已存在同名同大小文件则跳过。失败告警(飞书)。
 */
async function syncLatestBackupOffsite() {
  try {
    const result = await require('./backupWorkerService').runOffsiteBackup();
    console.log('[' + new Date().toISOString() + '] 异地副本: ' + result);
    return result;
  } catch (e) {
    console.error('[' + new Date().toISOString() + '] 异地副本同步失败:', e.message);
    notifyAdmin('offsite_backup_failed', '异地备份副本同步失败', String(e.message)).catch(() => {});
    return 'failed:' + e.message;
  }
}

/**
 * 上传目录清理：DB 清理管不到磁盘。
 * uploads/temp 是 multer 的落地目录——导入流程正常结束会自己 unlink，但请求中断/超限
 * (10MB 上限打断)/解析抛错都会留下孤儿文件，没人删就一直堆（实测最早的残留躺了三个多月）。
 * uploads/exports 是导出产物，用完即走，只对近期下载链接有意义。
 * 只删文件不删目录；目录不存在直接跳过（新机器 / 隔离实例）。
 */
const UPLOAD_CLEAN_RULES = [
  { dir: 'temp', ttlMs: 24 * 60 * 60 * 1000 },
  { dir: 'exports', ttlMs: 7 * 24 * 60 * 60 * 1000 },
];
function cleanupUploadDirs() {
  const fs = require('fs');
  const path = require('path');
  const now = Date.now();
  const out = {};
  for (const rule of UPLOAD_CLEAN_RULES) {
    const root = path.join(__dirname, '../../uploads', rule.dir);
    let removed = 0;
    let failed = 0;
    const walk = (d) => {
      let entries;
      try {
        entries = fs.readdirSync(d, { withFileTypes: true });
      } catch (e) {
        return; // 目录不存在或不可读：这是清理任务，不该因此中断
      }
      for (const ent of entries) {
        const p = path.join(d, ent.name);
        if (ent.isDirectory()) { walk(p); continue; }
        try {
          if (now - fs.statSync(p).mtimeMs <= rule.ttlMs) continue;
          fs.unlinkSync(p);
          removed += 1;
        } catch (e) {
          failed += 1;
        }
      }
    };
    if (fs.existsSync(root)) walk(root);
    out[`uploads_${rule.dir}`] = failed ? `${removed} 删除/${failed} 失败` : removed;
  }
  return out;
}

/**
 * 运维 / 日志类表的保留期（2026-10-17 L9）：此前只增不减。每项单独 try，任一失败只记进 stats，
 * 不连累后面的 WAL 收敛与异地副本（那两步比清理本身更重要）。
 *   ai_call_logs 180 天 · agent_requests 90 天（仍被操作草稿引用的保留）· scheduled_runs 90 天（running 不删）
 *   · notification_deliveries 180 天（POPO 当日去重账本，旧行只剩审计意义）
 * 对账影响：03:30 之后这几张表行数会下降，发布前后对账若跨过 03:30 会看到它们减少——属预期；
 * 发布本就避开 02:00–04:00（见 docs/production-safety-checklist.md）。
 */
async function cleanupOpsTables(daysAgo) {
  const out = {};
  const step = async (label, fn) => {
    try { out[label] = await fn(); } catch (e) { out[label] = 'failed:' + e.message; }
  };
  await step('ai_call_logs', () => AiCallLog.destroy({ where: { created_at: { [Op.lt]: daysAgo(180) } } }));
  await step('agent_requests', () => AgentRequest.destroy({
    where: {
      created_at: { [Op.lt]: daysAgo(90) },
      // 外键在生产是关的（foreign_keys=0），CASCADE 不会触发：仍被草稿引用的请求不删，免得留下孤儿草稿
      id: { [Op.notIn]: sequelize.literal('(SELECT request_id FROM agent_operation_drafts WHERE request_id IS NOT NULL)') },
    },
  }));
  await step('scheduled_runs', () => ScheduledRun.destroy({
    where: { created_at: { [Op.lt]: daysAgo(90) }, status: { [Op.ne]: 'running' } },
  }));
  await step('notification_deliveries', () => NotificationDelivery.destroy({ where: { created_at: { [Op.lt]: daysAgo(180) } } }));
  return out;
}

/**
 * 每日清理：控制只增不减的表无限增长（refresh_tokens / ai_result_cache / ai digest / audit_logs）。
 * 全部按保留策略硬删除，均为非 paranoid 表。用 Sequelize + Op 保持 SQLite/Postgres 双方言可移植。
 */
async function runDailyCleanup() {
  const now = Date.now();
  const daysAgo = (n) => new Date(now - n * 24 * 60 * 60 * 1000);
  const stats = {};
  // 磁盘侧先做：它和 DB 无关，放在 DB 事务块外面，任何一条 destroy 失败都不该连累它
  try {
    Object.assign(stats, cleanupUploadDirs());
  } catch (e) {
    stats.uploads = 'failed:' + e.message;
  }
  try {
    // refresh_tokens：只删「过期超过 7 天」的行（2026-09-02 审计 M-13）。
    // 旧条件里的 `revoked: true` 分支每天把所有已撤销行删光，
    // refreshTokenService 的重放检测（已撤销但未过期的 token 又被出示）因此永远无从命中 ——
    // 注释声称的「保留近 7 天已撤销行用于重放检测」从未成立过。
    // 表里没有 revoked_at 列（models/index.js 的 RefreshToken 是 updatedAt:false），
    // 撤销时刻拿不到；但 refresh token 自签发起最长只活 7 天（REFRESH_EXPIRES_MS），
    // 而重放检测只对「已撤销且尚未过期」的行有意义，所以按 expires_at 保留就完整覆盖了检测窗口，
    // 行数上界也只是「7 天寿命 + 7 天留存」，不会失控。
    stats.refresh_tokens = await RefreshToken.destroy({
      where: { expires_at: { [Op.lt]: daysAgo(7) } },
    });
    // ai_result_cache：已过期
    stats.ai_result_cache = await AiResultCache.destroy({ where: { expires_at: { [Op.lt]: new Date(now) } } });
    // AI 个人摘要：保留 90 天（先删子项再删主表）
    stats.ai_user_digest_items = await AiUserDigestItem.destroy({ where: { created_at: { [Op.lt]: daysAgo(90) } } });
    stats.ai_user_digests = await AiUserDigest.destroy({ where: { created_at: { [Op.lt]: daysAgo(90) } } });
    // 审计日志：保留 365 天
    stats.audit_logs = await AuditLog.destroy({ where: { created_at: { [Op.lt]: daysAgo(365) } } });
    // 邮件日志：保留 90 天
    stats.email_logs = await EmailLog.destroy({ where: { created_at: { [Op.lt]: daysAgo(90) } } });
    // 站内通知：已读 90 天后删；未读也最多留 180 天（防长期不登录用户的通知无限堆积）
    stats.notifications = await Notification.destroy({
      where: {
        [Op.or]: [
          { read_at: { [Op.lt]: daysAgo(90) } },
          { created_at: { [Op.lt]: daysAgo(180) } },
        ],
      },
    });
    Object.assign(stats, await cleanupOpsTables(daysAgo));
    // WAL 收敛：大量删除后把 -wal 回写主库并截断，避免 WAL 长期膨胀（仅 SQLite）。
    if (sequelize.getDialect && sequelize.getDialect() === 'sqlite') {
      try {
        await sequelize.query('PRAGMA wal_checkpoint(TRUNCATE);');
        stats.wal_checkpoint = 'ok';
      } catch (e) {
        stats.wal_checkpoint = 'failed:' + e.message;
      }
    }
    // 异地副本兜底：cron 直接 rsync 到 iCloud 目录会被 macOS TCC 拦截(实测连败多日)，
    // 而本进程(pm2/node，用户会话上下文)可以写。把最新 daily 备份复制到 iCloud，幂等(同名跳过)。
    stats.offsite = await syncLatestBackupOffsite();
    console.log('[' + new Date().toISOString() + '] 每日清理完成:', JSON.stringify(stats));
  } catch (err) {
    // 清理失败会让 WAL 与日志无限增长、异地副本停更（磁盘余量本就吃紧），
    // 而它此前只写 console —— 没人盯 pm2 日志时等于静默（2026-09-03 审计 S2）。
    console.error('[' + new Date().toISOString() + '] 每日清理失败:', err.message);
    require('./adminAlertService')
      .notifyAdmin('daily_cleanup_failed', '每日清理任务失败', `清理/异地副本未完成：${err.message}`)
      .catch((e) => console.error('[每日清理] 管理员告警未送达:', e.message));
  }
  return stats;
}

const DAILY_CLEANUP_PATTERN = '30 3 * * *';

function isAfterDailyCleanupTime(now = new Date()) {
  return cron.__private.slotOf(now) >= '03:30';
}

async function runStartupCleanupCompensation(now = new Date()) {
  if (!isAfterDailyCleanupTime(now)) {
    console.log('[' + new Date().toISOString() + '] 启动补偿清理：未到 03:30，交给当天定时轮');
    return { skipped: true, reason: 'before-0330' };
  }
  const r = await cron.runOnce(DAILY_CLEANUP_PATTERN, () => {
    console.log('[' + new Date().toISOString() + '] 启动补偿：今天 03:30 的清理未完成，补跑...');
    return runDailyCleanup();
  });
  if (r && r.skipped) console.log('[' + new Date().toISOString() + `] 启动补偿清理：今天已${r.status === 'done' ? '完成' : '在跑或已停止重试'}，跳过`);
  return r;
}

/**
 * 初始化定时任务
 * 每周五 18:00 自动生成周报草稿
 */
function initCronJobs() {
  // 每周五 18:00 执行
  cron.schedule('0 18 * * 5', async () => {
    console.log('[' + new Date().toISOString() + '] 开始自动生成周报...');
    try {
      // 与手动生成口径一致(weeklyReportController.resolveWeeklyReportRange 的默认区间)：
      // 上一个完整 ISO 周(周一~周日，全部为已过去日期)。
      // 旧写法用 moment 默认周(周日起)且 endOf('week').add(1) 会把本周六日算进去 → 14 天窗口且含 2 天未来日期。
      const weekStart = moment().subtract(1, 'week').startOf('isoWeek').toDate();
      const weekEnd = moment().subtract(1, 'week').endOf('isoWeek').toDate();

      // cron 是系统/管理员上下文，必须与管理员手动生成对齐传 options——
      // 否则 includeAso/includeCps 落 false，ASO/CPS 板块(含月度/季度回顾内小节)全部
      // 变成 enabled:false 占位，原地 update 会把手动生成的富版本降级覆盖。
      const reportData = await generateWeeklyReportData(weekStart, weekEnd, null, true, {
        includeAso: true,
        includeCps: true,
      });

      // 同一周已有报告则原地更新，避免自动生成堆积重复行（与手动生成口径一致）
      const existingReport = await WeeklyReport.findOne({
        where: { week_start: reportData.week_start, week_end: reportData.week_end },
        order: [['generated_at', 'DESC']],
      });
      if (existingReport) {
        // 不能整体覆盖：已有行可能是管理员手动生成并编辑过的（结论、显隐、PNG 设置都在
        // content_json 里）。数据面用新生成的，手工编辑过的 key 与 PNG 设置原样保留
        // （2026-08-29 审计：cron 覆盖曾把手工修改全灭，id=126 实证）。
        const oldContent = existingReport.content_json || {};
        const editedKeys = Array.isArray(oldContent.manual_edited_keys) ? oldContent.manual_edited_keys : [];
        const preserved = {};
        for (const k of [...editedKeys, 'png_overrides', 'png_sections']) {
          if (oldContent[k] !== undefined) preserved[k] = oldContent[k];
        }
        if (editedKeys.length) preserved.manual_edited_keys = editedKeys;
        // 版本号递增：cron 覆写期间还开着编辑器的人，保存时会撞 409 而不是盖掉 cron 数据
        preserved.content_rev = (Number(oldContent.content_rev) || 0) + 1;
        await existingReport.update({ content_json: { ...reportData, ...preserved }, generated_at: new Date() });
      } else {
        await WeeklyReport.create({
          week_start: reportData.week_start,
          week_end: reportData.week_end,
          content_json: reportData,
          generated_at: new Date()
        });
      }

      // 自动推送到飞书（配了 webhook 才走；办公 IM 已切 POPO，此为兜底）。周五逢法定节假日只生成不外发。
      const { isWorkday } = require('../utils/cnHolidays');
      const { todayString } = require('../utils/businessDate');
      const pushResult = isWorkday(todayString())
        ? await sendWeeklyReportToFeishu(reportData)
        : { success: false, reason: '法定节假日不外发' };
      if (pushResult.success) {
        console.log('[' + new Date().toISOString() + '] 飞书推送成功');
      } else {
        console.log('[' + new Date().toISOString() + '] 飞书推送跳过:', pushResult.reason);
      }

      // POPO 周报摘要（主 IM 通道；best-effort，未配置自动跳过）
      try {
        const pushTargetService = require('./pushTargetService');
        const s = reportData.summary || {};
        const kpiLines = (reportData.kpi_summary || []).slice(0, 6)
          .map(k => `${k.dept_name}·${k.indicator}: ${k.completion_rate}%`).join('；');
        await pushTargetService.notifyTarget({
          type: 'digest', channels: ['inapp'], level: 'info',
          title: `增长组周报 ${reportData.week_start} ~ ${reportData.week_end}`,
          body: `本周更新项目 ${s.total_updated_projects || 0} · 风险项目 ${s.total_risk_projects || 0} · 严重预警 ${s.total_severe_warnings || 0} · 新增成果 ${s.total_new_achievements || 0}`
          + (kpiLines ? `\nKPI 完成率：${kpiLines}` : '')
          + '\n详细内容请登录系统查看',
          data: { summary_extra: true }, link: '/weekly-reports',
        });
        console.log('[' + new Date().toISOString() + '] 周报摘要已收进下一份工作日通知');
      } catch (e) {
        console.error('[' + new Date().toISOString() + '] POPO 周报推送失败(已忽略):', e.message);
      }

      console.log('[' + new Date().toISOString() + '] 周报自动生成成功');
    } catch (err) {
      console.error('[' + new Date().toISOString() + '] 周报自动生成失败:', err);
      // 之前失败只写 pm2 日志、无外发，周五晚上没人看日志 → 静默漏发。补飞书告警。
      notifyAdmin('weekly_report_cron_failed', '周报自动生成失败', String(err && err.message || err)).catch(() => {});
    }
  }, {
    scheduled: true,
    timezone: 'Asia/Shanghai',
    recoverMissedExecutions: true,   // 错过整点即补跑（Asia/Shanghai 无夏令时；同周报告原地更新，幂等）
  });

  // 每天 03:30 清理过期/无用数据
  cron.schedule('30 3 * * *', () => {
    console.log('[' + new Date().toISOString() + '] 开始每日清理...');
    return runDailyCleanup();
  }, { scheduled: true, timezone: 'Asia/Shanghai', recoverMissedExecutions: true });

  // 启动补偿（2026-10-17 L8）：只补「今天 03:30 那一轮错过了」的情况，且与定时任务共用同一把
  // safeCron 锁（同一个 run key '30 3 * * *:业务日'）。此前每次重启都无条件再跑一遍，
  // 还可能与 03:30 的定时轮并发；而 03:30 之前重启时提前跑掉，会把当天的 key 记成 done，
  // 02:00 那份新备份就赶不上当天的 iCloud 同步——所以 03:30 之前一律不补。延迟 2 分钟避开启动负载。
  setTimeout(() => {
    runStartupCleanupCompensation()
      .catch((err) => console.error('[' + new Date().toISOString() + '] 启动补偿清理失败:', err.message));
  }, 2 * 60 * 1000);

  console.log('定时任务已启动：每周五 18:00 自动生成周报 + 每日 03:30 数据清理');
}

module.exports = { initCronJobs, runDailyCleanup, _internal: { cleanupOpsTables, runStartupCleanupCompensation, isAfterDailyCleanupTime } };
