/**
 * 每日工作提醒推送（v1.38.0）：把「登录才看到的每日提醒」升级为主动推送。
 * ------------------------------------------------------------------
 *  - 计算逻辑与 GET /me/daily-reminders 完全同源（buildRemindersForUser 单一实现,
 *    reminderController 也调用它），归属范围天然按人收窄：
 *    管理员→全局；部门经理→本部门；其他成员→自己负责/创建/跟进的内容。
 *  - 推送范围：全部活跃用户,唯独排除 supervisor(督导)——业务方要求。
 *  - 每人每天最多一条汇总（当日已有 work_reminder 站内通知则跳过,重启/重跑幂等）。
 *  - 节奏：工作日(周一~五) 09:40,Asia/Shanghai；启动补偿覆盖部署错过定时点的场景。
 *  - 通道：走通知中枢（站内必达 + POPO/邮件/APNs 按各人偏好），level=info。
 */
const cron = require('node-cron');
const { Op } = require('sequelize');
const moment = require('moment');
const { User, Project, Department, ActionItem, CpsAlertEvent, CpsChannel, Notification } = require('../models');
const notificationService = require('./notificationService');

const EXCLUDED_ROLES = ['supervisor']; // 督导不推送（也不弹录入窗,前端同口径）

function currentQuarter() {
  const m = new Date().getMonth();
  return m < 3 ? 'Q1' : m < 6 ? 'Q2' : m < 9 ? 'Q3' : 'Q4';
}

function projectScope(user) {
  const role = user.role;
  if (role === 'admin' || role === 'super_admin') return {};
  if ((role === 'dept_manager' || role === 'dept') && user.dept_id) return { dept_id: user.dept_id };
  return { [Op.or]: [{ owner_user_id: user.id }, { creator_id: user.id }, { action_owner_user_id: user.id }] };
}

/**
 * 计算某用户的每日提醒（与 /me/daily-reminders 同一实现）。
 * @param {{id:number, role:string, dept_id?:number, cps_role?:string, cps_channel_id?:number}} user
 * @returns {Promise<{date:string, count:number, groups:Array}>}
 */
async function buildRemindersForUser(user) {
  const quarter = currentQuarter();
  const scope = projectScope(user);
  const staleDate = moment().subtract(3, 'days').toDate();
  const dueLimit = moment().add(3, 'days').endOf('day').toDate();
  const today = moment().startOf('day');

  const deptInclude = [{ model: Department, attributes: ['id', 'name'] }];

  // 1) 风险项目
  const riskProjects = await Project.findAll({
    where: { ...scope, quarter, status: '风险' },
    include: deptInclude,
    attributes: ['id', 'name', 'dept_id', 'progress_pct', 'updated_at'],
    order: [['updated_at', 'ASC']],
    limit: 30,
  });

  // 2) 进度未更新(>3天、未完成)
  const staleProjects = await Project.findAll({
    where: { ...scope, quarter, status: { [Op.ne]: '完成' }, updated_at: { [Op.lt]: staleDate } },
    include: deptInclude,
    attributes: ['id', 'name', 'dept_id', 'updated_at'],
    order: [['updated_at', 'ASC']],
    limit: 30,
  });

  // 3) 动作项临期/逾期(本人 owner，待办/进行中，截止<=今天+3)
  const actionItems = await ActionItem.findAll({
    where: {
      owner_id: user.id,
      status: { [Op.in]: ['pending', 'in_progress'] },
      due_date: { [Op.ne]: null, [Op.lte]: dueLimit },
    },
    attributes: ['id', 'title', 'due_date', 'priority'],
    order: [['due_date', 'ASC']],
    limit: 30,
  });

  // 4) 我负责的业务(CPS)预警
  let cpsAlerts = [];
  const cpsRole = user.cps_role;
  const isCpsChannel = user.role === 'cps_channel_user' || cpsRole === 'channel_user';
  const canSeeAllCps = ['admin', 'super_admin'].includes(user.role) || ['cps_admin', 'cps_ops'].includes(cpsRole);
  if (isCpsChannel && user.cps_channel_id) {
    cpsAlerts = await CpsAlertEvent.findAll({
      where: { status: 'open', channel_id: user.cps_channel_id },
      include: [{ model: CpsChannel, as: 'channel', attributes: ['id', 'name'] }],
      attributes: ['id', 'title', 'level', 'channel_id', 'stat_date'],
      order: [['created_at', 'DESC']], limit: 30,
    });
  } else if (canSeeAllCps) {
    cpsAlerts = await CpsAlertEvent.findAll({
      where: { status: 'open' },
      include: [{ model: CpsChannel, as: 'channel', attributes: ['id', 'name'] }],
      attributes: ['id', 'title', 'level', 'channel_id', 'stat_date'],
      order: [['created_at', 'DESC']], limit: 30,
    });
  }

  const groups = [];
  if (riskProjects.length) {
    groups.push({
      type: 'risk', title: '风险项目', count: riskProjects.length,
      items: riskProjects.map(p => ({ id: p.id, name: p.name, dept: p.Department?.name || '', progress_pct: p.progress_pct, link: `/projects?focus=${p.id}` })),
    });
  }
  if (staleProjects.length) {
    groups.push({
      type: 'stale', title: '进度未更新（超3天）', count: staleProjects.length,
      items: staleProjects.map(p => ({ id: p.id, name: p.name, dept: p.Department?.name || '', days: moment().diff(moment(p.updated_at), 'days'), link: `/week` })),
    });
  }
  if (actionItems.length) {
    groups.push({
      type: 'action_due', title: '动作项临期/逾期', count: actionItems.length,
      items: actionItems.map(a => {
        const overdue = moment(a.due_date).isBefore(today);
        return { id: a.id, name: a.title, due_date: a.due_date, overdue, priority: a.priority, link: `/action-items` };
      }),
    });
  }
  if (cpsAlerts.length) {
    groups.push({
      type: 'cps_alert', title: '业务预警（CPS）', count: cpsAlerts.length,
      items: cpsAlerts.map(a => ({ id: a.id, name: a.title, level: a.level, channel: a.channel?.name || '', link: `/cps` })),
    });
  }

  const count = groups.reduce((s, g) => s + g.count, 0);
  return { date: moment().format('YYYY-MM-DD'), count, groups };
}

const GROUP_ICON = { risk: '🔴', stale: '⏸', action_due: '⏰', cps_alert: '📉' };
const GROUP_EMAIL_COLOR = { risk: '#DC2626', stale: '#F59E0B', action_due: '#3B5AFB', cps_alert: '#8B5CF6' };
const APP_URL = (process.env.APP_PUBLIC_URL || '').replace(/\/+$/, '');

// 条目备注（各通道共用）：断更天数/逾期/渠道等上下文
function itemNote(g, it) {
  if (g.type === 'stale' && it.days) return `${it.days}天未更新`;
  if (g.type === 'action_due') return it.overdue ? '已逾期' : '临期';
  if (g.type === 'cps_alert' && it.channel) return it.channel;
  if (g.type === 'risk' && it.dept) return it.dept;
  return '';
}

/** 站内摘要：一行计数 + 最多 3 个具体条目（通知抽屉 line-clamp 场景,保持紧凑） */
function buildSummary(reminders) {
  const counts = reminders.groups.map((g) => `${g.title} ${g.count}`).join('、');
  const samples = [];
  for (const g of reminders.groups) {
    for (const it of g.items) {
      if (samples.length >= 3) break;
      samples.push(`· ${String(it.name || '').slice(0, 40)}${g.type === 'stale' && it.days ? `（${it.days}天未更新）` : ''}${g.type === 'action_due' && it.overdue ? '（已逾期）' : ''}`);
    }
    if (samples.length >= 3) break;
  }
  return `${counts}${samples.length ? `\n${samples.join('\n')}` : ''}\n登录系统查看全部明细`;
}

/** POPO 排版文本：分组标题+图标+缩进条目（纯文本内做结构,不依赖富文本接口） */
function buildPopoText(reminders) {
  const DIV = '——————————————';
  const weekday = ['日', '一', '二', '三', '四', '五', '六'][new Date().getDay()];
  const lines = [`📋 今日工作提醒 · ${reminders.count} 项需关注`, `${reminders.date}（周${weekday}）`, DIV];
  for (const g of reminders.groups) {
    lines.push(`${GROUP_ICON[g.type] || '▪'} ${g.title}（${g.count}）`);
    for (const it of g.items.slice(0, 4)) {
      const note = itemNote(g, it);
      lines.push(`    · ${String(it.name || '').slice(0, 40)}${note ? `｜${note}` : ''}`);
    }
    if (g.count > 4) lines.push(`    …等 ${g.count} 项`);
  }
  lines.push(DIV);
  lines.push(APP_URL ? `▶ 处理入口：${APP_URL}` : '▶ 登录系统查看明细与处理');
  return lines.join('\n');
}

/** 邮件 HTML：分区列表 + 处理按钮（配了 APP_PUBLIC_URL 才有按钮） */
function buildEmailHtml(reminders) {
  const emailService = require('./emailService');
  return emailService.renderBasicEmail({
    title: `今日工作提醒 · ${reminders.count} 项需关注（${reminders.date}）`,
    level: reminders.groups.some((g) => g.type === 'risk') ? 'warning' : 'info',
    paragraphs: ['以下是系统按你的负责范围汇总的今日待关注事项：'],
    sections: reminders.groups.map((g) => ({
      heading: `${g.title}（${g.count}）`,
      color: GROUP_EMAIL_COLOR[g.type],
      items: g.items.slice(0, 6).map((it) => ({
        text: String(it.name || '').slice(0, 60),
        note: itemNote(g, it),
      })).concat(g.count > 6 ? [{ text: `…等 ${g.count} 项`, note: '' }] : []),
    })),
    ctaUrl: APP_URL || undefined,
    ctaText: '打开系统处理',
    footerNote: '每个工作日 9:40 自动发送;可在系统「通知偏好」中调整通道或退订。',
  });
}

/**
 * 给所有应推送用户推当日工作提醒。幂等：当日已有 work_reminder 站内通知的用户跳过。
 * @returns {Promise<{pushed:number, skipped:number, empty:number}>}
 */
async function pushDailyWorkReminders() {
  const stats = { pushed: 0, skipped: 0, empty: 0 };
  const users = await User.findAll({
    where: { status: 'active', role: { [Op.notIn]: EXCLUDED_ROLES } },
    attributes: ['id', 'role', 'dept_id', 'cps_role', 'cps_channel_id'],
    raw: true,
  });
  const dayStart = moment().startOf('day').toDate();

  for (const u of users) {
    try {
      // 当日去重（重启补偿/重复触发不重复打扰）
      const exists = await Notification.findOne({
        where: { user_id: u.id, type: 'work_reminder', created_at: { [Op.gte]: dayStart } },
        attributes: ['id'], raw: true,
      });
      if (exists) { stats.skipped++; continue; }

      const reminders = await buildRemindersForUser(u);
      if (!reminders.count) { stats.empty++; continue; }

      const r = await notificationService.notify([u.id], {
        type: 'work_reminder',
        level: 'info',
        title: `今日工作提醒 · ${reminders.count} 项需关注`,
        body: buildSummary(reminders),
        link: '/week',
        collapseId: `work_reminder_${u.id}`,
        // 分通道排版:POPO 结构化文本、邮件分区 HTML(站内保持紧凑摘要)
        popo: { content: buildPopoText(reminders) },
        email: {
          subject: `【增长系统】今日工作提醒 · ${reminders.count} 项需关注`,
          html: buildEmailHtml(reminders),
        },
      });
      // 站内落了才算推送成功;用户 min_level 设为"仅预警及以上"时 info 级提醒被其偏好过滤,单独计数
      if (r.inapp > 0) stats.pushed++;
      else stats.filtered = (stats.filtered || 0) + 1;
    } catch (e) {
      console.error(`[工作提醒] 用户 ${u.id} 推送失败(已忽略):`, e.message);
    }
  }
  console.log(`[工作提醒] 完成: 推送 ${stats.pushed}、当日已推跳过 ${stats.skipped}、无内容 ${stats.empty}`);
  return stats;
}

/** 注册定时任务：工作日 09:40 + 启动补偿（当天工作日且已过 09:40 时补跑,去重保证幂等） */
function initWorkReminderCron() {
  cron.schedule('40 9 * * 1-5', async () => {
    console.log('[工作提醒] 开始每日推送...');
    try { await pushDailyWorkReminders(); }
    catch (err) { console.error('[工作提醒] 推送失败:', err.message); }
  }, { timezone: 'Asia/Shanghai' });

  setTimeout(async () => {
    try {
      const now = moment();
      const isWeekday = now.isoWeekday() <= 5;
      const past = now.isAfter(moment().startOf('day').add(9, 'hours').add(40, 'minutes'));
      const before18 = now.hour() < 18; // 晚间部署不补推,避免打扰
      if (!isWeekday || !past || !before18) return;
      console.log('[工作提醒] 启动补偿检查...');
      await pushDailyWorkReminders();
    } catch (err) { console.error('[工作提醒] 启动补偿失败:', err.message); }
  }, 4 * 60 * 1000);

  console.log('[工作提醒] 定时任务已注册（工作日 09:40 + 启动补偿）');
}

module.exports = { buildRemindersForUser, pushDailyWorkReminders, initWorkReminderCron, EXCLUDED_ROLES, _internal: { buildSummary, buildPopoText, buildEmailHtml, itemNote, projectScope } };
