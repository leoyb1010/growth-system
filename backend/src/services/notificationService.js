/**
 * 通知中枢：统一"给谁、发什么、走哪些通道"。
 * ------------------------------------------------------------------
 *  - 站内 Notification 行是必达落点（除非用户 min_level 过滤）；
 *  - 邮件 / APNs 按 NotificationPreference 扇出，全部 best-effort；
 *  - 飞书 webhook 仅用于管理员级广播（复用 adminAlertService，本服务不直接持有 webhook）；
 *  - 同 throttleKey 节流（默认 30 分钟，进程内 Map，与 adminAlertService 同模式）。
 *
 * event: {
 *   type: 'forecast_alert' | 'cps_alert' | 'digest' | 'work_reminder' | 'system',
 *   level: 'info' | 'warning' | 'critical',
 *   title, body, link, data,            // data 会 JSON 序列化进 data_json / 推送 payload
 *   email: { subject, html } | null,    // 不传则按 title/body 生成极简邮件
 *   popo: { content } | null,           // 通道专属排版文本;不传则回退 【title】\nbody
 *   collapseId,                         // APNs 折叠
 *   throttleKey,                        // 传了才节流
 *   muteKey,                            // 告警稳定身份；用户静音期内不投递，并写进 data.mute_keys 供反馈使用
 *   deliveryClass,                      // 'system_critical' | 'business_critical'（仅 critical 级生效）
 * }
 */
const { Op } = require('sequelize');
const { User, Notification, NotificationPreference } = require('../models');
const pushService = require('./pushService');
const emailService = require('./emailService');
const popoService = require('./popoService');

const THROTTLE_MS = 30 * 60 * 1000;
const lastSentAt = new Map();

const LEVEL_RANK = { info: 0, warning: 1, critical: 2 };

function levelPass(eventLevel, minLevel) {
  return (LEVEL_RANK[eventLevel] ?? 0) >= (LEVEL_RANK[minLevel] ?? 0);
}

function throttled(key) {
  if (!key) return false;
  const now = Date.now();
  const last = lastSentAt.get(key) || 0;
  if (now - last < THROTTLE_MS) return true;
  lastSentAt.set(key, now);
  // Map 只增不减的兜底：超过 500 键时清掉过期项
  if (lastSentAt.size > 500) {
    for (const [k, t] of lastSentAt) { if (now - t >= THROTTLE_MS) lastSentAt.delete(k); }
  }
  return false;
}

/** 该地址今天（业务时区）已发出的非日报邮件是否达到关键业务每日上限 */
async function emailCapReached(to) {
  try {
    const { EmailLog } = require('../models');
    const { todayString } = require('../utils/businessDate');
    const { BUSINESS_DAILY_CAP } = require('./popoDeliveryService');
    const n = await EmailLog.count({
      where: {
        to_address: to, status: 'sent',
        // email_logs.template 存的是「提供方:模板」（如 claw:work_reminder）
        [Op.and]: [{ template: { [Op.notLike]: '%work_reminder' } }, { template: { [Op.notLike]: '%digest' } }],
        created_at: { [Op.gte]: new Date(Date.parse(`${todayString()}T00:00:00+08:00`)) },
      },
    });
    return n >= BUSINESS_DAILY_CAP;
  } catch (e) {
    return false;
  }
}

/** 返回今天（工作日）还没收到工作日报的收件人 id；非工作日不会有日报，不拦。 */
async function workReminderPendingToday(recipients) {
  const { todayString } = require('../utils/businessDate');
  const { isWorkday } = require('../utils/cnHolidays');
  const today = todayString();
  if (!recipients.length || !isWorkday(today)) return new Set();
  const sent = await Notification.findAll({
    where: {
      user_id: { [Op.in]: recipients.map((r) => r.user_id) },
      type: 'work_reminder',
      created_at: { [Op.gte]: new Date(Date.parse(`${today}T00:00:00+08:00`)) },
    },
    attributes: ['user_id'], raw: true,
  });
  const done = new Set(sent.map((s) => s.user_id));
  return new Set(recipients.map((r) => r.user_id).filter((id) => !done.has(id)));
}

// 取用户偏好（无行=全默认开）+ 有效邮箱（偏好.email 优先，回退 users.email）
async function loadRecipients(userIds) {
  const ids = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).map(Number).filter(Boolean))];
  if (!ids.length) return [];
  const users = await User.findAll({
    where: { id: { [Op.in]: ids }, status: 'active' },
    attributes: ['id', 'email', 'username', 'role', 'cps_role'],
    raw: true,
  });
  const prefs = await NotificationPreference.findAll({
    where: { user_id: { [Op.in]: users.map((u) => u.id) } },
    raw: true,
  });
  const prefMap = new Map(prefs.map((p) => [p.user_id, p]));
  return users.map((u) => {
    const p = prefMap.get(u.id) || {};
    return {
      user_id: u.id,
      username: u.username,
      target: u.username === (process.env.GROWTH_PUSH_TARGET_USERNAME || 'yuanbo'),
      external: ['cps_channel_user', 'cps_channel_viewer'].includes(u.role) || ['channel_user', 'channel_viewer'].includes(u.cps_role),
      daily_summary_opt_in: p.daily_summary_opt_in === true || p.daily_summary_opt_in === 1,
      email: String(p.email || '').trim() || String(u.email || '').trim(),
      email_enabled: p.email_enabled !== false && p.email_enabled !== 0,
      popo_enabled: p.popo_enabled !== false && p.popo_enabled !== 0,
      push_enabled: p.push_enabled !== false && p.push_enabled !== 0,
      digest_enabled: p.digest_enabled !== false && p.digest_enabled !== 0,
      min_level: p.min_level || 'info',
    };
  });
}

/**
 * 主入口：给一组用户分发一个事件。
 * 返回 { inapp, emailed, pushed, throttled }，全程不抛出。
 */
async function notify(userIds, event) {
  const result = { inapp: 0, emailed: 0, pushed: 0, popo: 0, throttled: false };
  try {
    if (throttled(event.throttleKey)) { result.throttled = true; return result; }

    // 通道白名单：event.channels = ['inapp','push','popo','email'] 的子集；未指定 = 全通道。
    // 用于把「实时事件」限制在站内，外发(邮件/POPO/推送)统一交给每日摘要一次性送达，
    // 避免同一个人一早收到十几条零碎推送。
    const allow = (ch) => !Array.isArray(event.channels) || event.channels.includes(ch);
    // 隔离验收兜底（2026-09-03 复审 M5）：AUDIT_MODE 下站内照落（隔离库里无害），
    // 外发三通道一律不走——不再指望每个新增的调用点都记得自己判一次。
    const audit = process.env.AUDIT_MODE === '1';
    const allowOut = (ch) => !audit && allow(ch);

    const recipients = await loadRecipients(userIds);
    if (!recipients.length) return result;

    const level = event.level || 'info';
    const isDigest = event.type === 'digest';
    // digest 走 digest_enabled 开关，不受 min_level 过滤（订阅了就整期收）
    let targets = recipients.filter((r) => event.type === 'work_reminder' || (isDigest ? r.digest_enabled : levelPass(level, r.min_level)));
    if (event.muteKey) {
      const { NotificationMute } = require('../models');
      const muted = await NotificationMute.findAll({
        where: { user_id: { [Op.in]: targets.map((r) => r.user_id) }, mute_key: event.muteKey, until: { [Op.gt]: new Date() } },
        attributes: ['user_id'], raw: true,
      });
      const mutedIds = new Set(muted.map((m) => m.user_id));
      targets = targets.filter((r) => !mutedIds.has(r.user_id));
    }
    if (!targets.length) return result;
    const { canDeliver } = require('./popoDeliveryService');
    const channelAllowlist = new Set((process.env.POPO_CHANNEL_SUMMARY_USERS || '').split(',').map(s => s.trim()).filter(Boolean));
    const businessCritical = event.deliveryClass === 'business_critical' && level === 'critical';
    const deliveryPolicy = (r) => ({
      kind: event.type === 'work_reminder' ? 'daily_summary'
        : event.deliveryClass === 'system_critical' && r.target ? 'critical_system'
          : businessCritical && r.target ? 'critical_business' : 'inapp_only',
      key: event.muteKey || event.throttleKey || event.collapseId || event.title,
      target: r.target, optedIn: r.daily_summary_opt_in,
      external: r.external, channelAuthorized: channelAllowlist.has(r.username),
    });
    // 关键业务告警在当天工作日报发出之前只落站内：日报会把它一并带上，单发等于同一件事说两遍。
    const reportPending = businessCritical ? await workReminderPendingToday(targets.filter((r) => r.target)) : new Set();
    // 所有外发通道共用订阅/时间策略；普通业务事件只落站内，下一份工作摘要集中送达。
    const externalTargets = targets.filter(r => !reportPending.has(r.user_id) && canDeliver(r.email, deliveryPolicy(r)));

    // 1) 站内（必达）。externalOnly 是「站内已落、只补外发」的重试路径专用（2026-09-11 审计：
    //    工作日报 POPO 失败后当天永久静默），此时不能再落一条站内，否则每次重试都多一条。
    if (!event.externalOnly) {
      const data = event.muteKey ? { ...(event.data || {}), mute_keys: [event.muteKey] } : event.data;
      const dataJson = data ? JSON.stringify(data) : null;
      const rows = targets.map((r) => ({
        user_id: r.user_id,
        type: event.type || 'system',
        level,
        title: String(event.title || '').slice(0, 255),
        body: event.body || null,
        link: event.link || null,
        data_json: dataJson,
      }));
      const created = await Notification.bulkCreate(rows);
      result.inapp = created.length;
    }

    // 2) APNs（best-effort）
    const pushIds = allowOut('push') ? externalTargets.filter((r) => r.push_enabled).map((r) => r.user_id) : [];
    if (pushIds.length) {
      const pr = await pushService.sendToUsers(pushIds, {
        title: event.title,
        body: event.body || '',
        data: { type: event.type, level, ...(event.data || {}) },
        collapseId: event.collapseId,
      });
      result.pushed = pr?.sent || 0;
    }

    // 3) POPO 机器人私聊（best-effort；receiver=生效邮箱=POPO 账号，同邮箱去重）。
    // 对方未添加机器人时 65611 → popoService 内部按预期失败跳过，不影响其他通道。
    const popoReceivers = allowOut('popo') ? [...new Set(externalTargets.filter((r) => r.popo_enabled && r.email).map((r) => r.email.toLowerCase()))] : [];
    if (popoReceivers.length && popoService.isConfigured()) {
      const popoText = event.popo?.content || `【${event.title}】${event.body ? `\n${event.body}` : ''}`;
      for (const to of popoReceivers) {
        // eslint-disable-next-line no-await-in-loop
        const recipient = externalTargets.find(r => r.email.toLowerCase() === to);
        const r = await popoService.sendTextSafe({ receiver: to, content: popoText, policy: deliveryPolicy(recipient) });
        if (r.ok) result.popo += 1;
      }
    }

    // 4) 邮件（best-effort；同一邮箱去重，避免共享邮箱重复收）
    const emails = allowOut('email') ? [...new Set(externalTargets.filter((r) => r.email_enabled && r.email).map((r) => r.email))] : [];
    if (emails.length) {
      const subject = event.email?.subject || `【增长系统】${event.title}`;
      const html = event.email?.html || emailService.renderBasicEmail({
        title: event.title,
        level,
        paragraphs: event.body ? [event.body] : [],
      });
      // 逐封发送（BCC 会被部分企业邮箱限流/进垃圾箱；量级小，串行即可）
      for (const to of emails) {
        // 关键业务告警的每人每日外发上限同样约束邮件（2026-10：此前只有 POPO 账本计数，邮件不受限）
        const recipient = externalTargets.find((r) => r.email === to);
        // eslint-disable-next-line no-await-in-loop
        if (recipient && deliveryPolicy(recipient).kind === 'critical_business' && await emailCapReached(to)) continue;
        // eslint-disable-next-line no-await-in-loop
        const r = await emailService.sendMail({ to, subject, html, template: event.type });
        if (r.ok) result.emailed += 1;
      }
    }
    return result;
  } catch (err) {
    console.error('notificationService.notify 失败(已忽略):', err.message);
    return result;
  }
}

/** 按角色找用户再分发（管理员/管理层广播的便捷入口） */
async function notifyRoles(roles, event) {
  try {
    const users = await User.findAll({
      where: { role: { [Op.in]: roles }, status: 'active' },
      attributes: ['id'],
      raw: true,
    });
    return notify(users.map((u) => u.id), event);
  } catch (err) {
    console.error('notificationService.notifyRoles 失败(已忽略):', err.message);
    return { inapp: 0, emailed: 0, pushed: 0, popo: 0 };
  }
}

module.exports = { notify, notifyRoles, _internal: { levelPass, throttled, loadRecipients, workReminderPendingToday, emailCapReached } };
