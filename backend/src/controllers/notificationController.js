/**
 * 站内通知 + 通知偏好（均为"本人"资源，不涉及跨用户数据）
 */
const { Op } = require('sequelize');
const { Notification, NotificationPreference, User, Department } = require('../models');
const { success, error } = require('../utils/response');
const { NOTIFICATION_TYPES } = require('../services/notificationService');

// authenticate 注入的 req.user 不含 email，回退邮箱需回表取
async function accountEmail(userId) {
  const u = await User.findByPk(userId, { attributes: ['email'], raw: true });
  return (u?.email || '').trim();
}

const flag = (v) => String(v) === '1' || String(v) === 'true';

/** 「稍后」未到期：snoozed_until > now；到期后重新出现 */
const notSnoozed = (now) => ({ [Op.or]: [{ snoozed_until: null }, { snoozed_until: { [Op.lte]: now } }] });

/**
 * 对外 JSON 契约（Web 与 iOS 共用，字段名不得改）：
 *   id, type, level, title, body, link, data_json, read_at, feedback, feedback_at, created_at, updated_at,
 *   reason（owner/collaborator/manager/threshold/deadline/digest/system/mention，旧数据为 null）,
 *   critical（boolean）, snoozed_until（ISO|null）, archived_at（ISO|null）, digest_count（≥1）, digest_key（string|null）
 */
function serialize(row) {
  const o = typeof row.toJSON === 'function' ? row.toJSON() : { ...row };
  delete o.access_fingerprint;
  o.critical = o.critical === true || o.critical === 1 || o.critical === '1';
  o.digest_count = Number(o.digest_count) > 0 ? Number(o.digest_count) : 1;
  o.reason = o.reason || null;
  o.snoozed_until = o.snoozed_until || null;
  o.archived_at = o.archived_at || null;
  o.digest_key = o.digest_key || null;
  return o;
}

/**
 * GET /notifications?unread_only=1&type=&limit=&before_id=&include_snoozed=1&include_archived=1&archived_only=1
 * 默认排除「稍后」未到期与已归档；按 coalesce(snoozed_until, created_at) 倒序（稍后到期的回到顶部）。
 * before_id 仍按 id 截断（保留兼容；Web / iOS 均只取首屏 50 条）。
 */
async function inboxWhere(req) {
  const id = req.user.id;
  const { USER_ATTRS, canReadCompanyDigest, canBeDeptManager } = require('../utils/recipientEligibility');
  const user = await User.findByPk(id, { attributes: USER_ATTRS, raw: true });
  const { accessFingerprint, managedFingerprint } = require('../utils/accessFingerprint');
  const fp = accessFingerprint(user);
  if (!fp) return { user_id: id, id: -1 };
  const managed = canBeDeptManager(user) ? await Department.findAll({
    where: { manager_user_id: id, status: 'active' }, attributes: ['id'], raw: true,
  }) : [];
  const valid = [fp, ...managed.map(d => managedFingerprint(fp, d.id))];
  // 旧记录不能证明其部门、渠道或产品范围，只允许仍有完整公司权限的管理员查看自己的旧通知。
  const legacy = canReadCompanyDigest(user) && ['admin', 'super_admin'].includes(user.role);
  if (legacy) valid.push(null);
  return { user_id: id, access_fingerprint: { [Op.or]: valid } };
}

async function getNotifications(req, res) {
  try {
    const { unread_only, type, limit, before_id, include_snoozed, include_archived, archived_only } = req.query || {};
    const now = new Date();
    const and = [await inboxWhere(req)];
    if (flag(unread_only)) and.push({ read_at: null });
    if (type) and.push({ type: String(type) });
    if (before_id && Number(before_id) > 0) and.push({ id: { [Op.lt]: Number(before_id) } });
    if (flag(archived_only)) and.push({ archived_at: { [Op.ne]: null } });
    else if (!flag(include_archived)) and.push({ archived_at: null });
    if (!flag(include_snoozed) && !flag(archived_only)) and.push(notSnoozed(now));
    const size = Math.min(Math.max(parseInt(limit, 10) || 30, 1), 100);
    const sortKey = Notification.sequelize.fn('COALESCE', Notification.sequelize.col('snoozed_until'), Notification.sequelize.col('created_at'));
    const rows = await Notification.findAll({ where: { [Op.and]: and }, order: [[sortKey, 'DESC'], ['id', 'DESC']], limit: size });
    return success(res, { items: rows.map(serialize), has_more: rows.length === size });
  } catch (err) {
    console.error('getNotifications error:', err);
    return error(res, '获取通知失败');
  }
}

/** GET /notifications/unread-count 未读数（轻量，供角标轮询）：不计「稍后」未到期与已归档 */
async function getUnreadCount(req, res) {
  try {
    const count = await Notification.count({
      where: { [Op.and]: [await inboxWhere(req), { read_at: null, archived_at: null }, notSnoozed(new Date())] },
    });
    return success(res, { count });
  } catch (err) {
    console.error('getUnreadCount error:', err);
    return error(res, '获取未读数失败');
  }
}

const SNOOZE_MAX_MS = 7 * 86400000;

/**
 * POST /notifications/:id/snooze { until: ISO } | { minutes: int }（仅本人）
 * 稍后：到期前不在列表与未读数里出现，到期后回到列表顶部。上限 7 天。
 */
async function snooze(req, res) {
  try {
    const body = req.body || {};
    const now = Date.now();
    let until = null;
    if (body.minutes !== undefined && body.minutes !== null && body.minutes !== '') {
      const m = Number(body.minutes);
      if (!Number.isInteger(m) || m < 1) return error(res, 'minutes 须为正整数', 400, 400);
      until = new Date(now + m * 60000);
    } else if (body.until) {
      const t = Date.parse(String(body.until));
      if (!Number.isFinite(t)) return error(res, 'until 不是合法时间', 400, 400);
      until = new Date(t);
    } else {
      return error(res, '需要 until 或 minutes', 400, 400);
    }
    if (until.getTime() <= now) return error(res, '稍后时间必须晚于现在', 400, 400);
    if (until.getTime() - now > SNOOZE_MAX_MS) return error(res, '最多稍后 7 天', 400, 400);
    const row = await Notification.findOne({ where: { id: Number(req.params.id), ...await inboxWhere(req) } });
    if (!row) return error(res, '通知不存在', 404, 404);
    await row.update({ snoozed_until: until });
    return success(res, serialize(row));
  } catch (err) {
    console.error('snooze error:', err);
    return error(res, '稍后提醒设置失败');
  }
}

/** POST /notifications/:id/archive（仅本人）：归档后默认列表与未读数都不再出现 */
async function archive(req, res) {
  try {
    const row = await Notification.findOne({ where: { id: Number(req.params.id), ...await inboxWhere(req) } });
    if (!row) return error(res, '通知不存在', 404, 404);
    if (!row.archived_at) await row.update({ archived_at: new Date() });
    return success(res, serialize(row));
  } catch (err) {
    console.error('archive error:', err);
    return error(res, '归档失败');
  }
}

/** POST /notifications/:id/unarchive（仅本人） */
async function unarchive(req, res) {
  try {
    const row = await Notification.findOne({ where: { id: Number(req.params.id), ...await inboxWhere(req) } });
    if (!row) return error(res, '通知不存在', 404, 404);
    if (row.archived_at) await row.update({ archived_at: null });
    return success(res, serialize(row));
  } catch (err) {
    console.error('unarchive error:', err);
    return error(res, '取消归档失败');
  }
}

/** GET /notifications/effectiveness?days=30（admin）：各类型发送 / 已读率 / 反馈 + 连续低阅读率建议名单（只建议，不停发） */
async function getEffectiveness(req, res) {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 7), 90);
    const { notificationEffectiveness } = require('../services/reminderEffectivenessService');
    return success(res, await notificationEffectiveness({ days }));
  } catch (err) {
    console.error('getEffectiveness error:', err);
    return error(res, '获取提醒成效失败');
  }
}

/** POST /notifications/:id/read 单条已读（仅本人） */
async function markRead(req, res) {
  try {
    const row = await Notification.findOne({ where: { id: Number(req.params.id), ...await inboxWhere(req) } });
    if (!row) return error(res, '通知不存在', 404, 404);
    if (!row.read_at) await row.update({ read_at: new Date() });
    return success(res, { read: true });
  } catch (err) {
    console.error('markRead error:', err);
    return error(res, '标记已读失败');
  }
}

/** POST /notifications/read-all 全部已读（可选 body.type 按类批量已读；仅影响未归档且未处于稍后期的本人未读通知） */
async function markAllRead(req, res) {
  try {
    const rawType = req.body && req.body.type;
    let type = null;
    if (rawType !== undefined && rawType !== null && rawType !== '') {
      if (typeof rawType !== 'string' || !NOTIFICATION_TYPES.includes(rawType)) {
        return error(res, 'type 取值不合法', 400, 400);
      }
      type = rawType;
    }
    const now = new Date();
    const and = [await inboxWhere(req), { read_at: null, archived_at: null }, notSnoozed(now)];
    if (type) and.push({ type });
    const [count] = await Notification.update(
      { read_at: now },
      { where: { [Op.and]: and } }
    );
    return success(res, { marked: count, type });
  } catch (err) {
    console.error('markAllRead error:', err);
    return error(res, '全部已读失败');
  }
}

const FEEDBACK_KINDS = ['useful', 'false_alarm', 'snooze'];

/**
 * POST /notifications/:id/feedback { kind }（仅本人）
 * useful 只记录；false_alarm / snooze 额外把这条通知携带的告警键静音（14 天 / 3 天），
 * 期间同一告警不再作为新提醒出现。工作日报等没有告警键的通知只记录反馈。
 */
async function submitFeedback(req, res) {
  try {
    const kind = String((req.body || {}).kind || '');
    if (!FEEDBACK_KINDS.includes(kind)) return error(res, 'kind 取值不合法', 400, 400);
    const row = await Notification.findOne({ where: { id: Number(req.params.id), ...await inboxWhere(req) } });
    if (!row) return error(res, '通知不存在', 404, 404);
    let data = {};
    try { data = JSON.parse(row.data_json || '{}') || {}; } catch { data = {}; }
    const keys = Array.isArray(data.mute_keys) ? data.mute_keys : [];
    const { muteKeys } = require('../services/alertMemoryService');
    const mutedUntil = kind === 'useful' ? null : await muteKeys(req.user.id, keys, kind);
    await row.update({ feedback: kind, feedback_at: new Date(), read_at: row.read_at || new Date() });
    return success(res, { feedback: kind, muted_until: mutedUntil, muted_count: mutedUntil ? new Set(keys).size : 0 });
  } catch (err) {
    console.error('submitFeedback error:', err);
    return error(res, '提交反馈失败');
  }
}

/** GET /notifications/feedback-summary?days=30（admin）各类通知的反馈分布，用来判断哪类规则太吵 */
async function getFeedbackSummary(req, res) {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 180);
    const since = new Date(Date.now() - days * 86400000);
    const rows = await Notification.findAll({
      where: { created_at: { [Op.gte]: since } },
      attributes: ['type', 'feedback'], raw: true,
    });
    const byType = {};
    for (const r of rows) {
      const t = byType[r.type] || (byType[r.type] = { total: 0, useful: 0, false_alarm: 0, snooze: 0 });
      t.total += 1;
      if (r.feedback && t[r.feedback] !== undefined) t[r.feedback] += 1;
    }
    return success(res, { days, by_type: byType });
  } catch (err) {
    console.error('getFeedbackSummary error:', err);
    return error(res, '获取反馈统计失败');
  }
}

const PREF_DEFAULTS = { email_enabled: true, popo_enabled: true, push_enabled: true, digest_enabled: true, min_level: 'info' };

// ==================== 通知邮箱白名单（2026-09-02 审计 L-4） ====================
// 这个字段是 POPO/邮件的实际投递地址，日报正文里带部门 KPI、项目进展、风险台账。
// 旧实现只校验「长得像邮箱」，任何账号都能把它改成任意外部地址，一条 PUT 就把部门数据
// 定向外发到私人邮箱——这是纯粹的数据外带通道，且不留任何痕迹。
//
// 采用最小改动的收敛方案（三选一放行）：
//  1. 清空 → 允许（回退到账号邮箱，行为不变）；
//  2. 与本人账号邮箱相同 → 允许（这是最常见的正常用法）；
//  3. 其他地址 → 必须同时满足：域名在白名单内（默认取本人账号邮箱的域名，可用
//     NOTIFY_EMAIL_DOMAINS 追加企业别名域），且不是任何其他账号已注册的邮箱
//     （防止把日报投给同事的收件箱冒名行事）。
// 本人账号无邮箱且未配 NOTIFY_EMAIL_DOMAINS 时只能留空 —— 失败关闭，让管理员先补账号邮箱。
const EXTRA_EMAIL_DOMAINS = String(process.env.NOTIFY_EMAIL_DOMAINS || '')
  .split(',')
  .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
  .filter(Boolean);

function emailDomain(value) {
  return String(value || '').toLowerCase().split('@')[1] || '';
}

/**
 * @returns {string|null} 不为 null 即拒绝原因（中文用户文案）
 */
async function rejectNotificationEmail(userId, email) {
  const target = String(email || '').trim().toLowerCase();
  if (!target) return null;

  const own = (await accountEmail(userId)).toLowerCase();
  if (own && target === own) return null;

  const allowedDomains = [...EXTRA_EMAIL_DOMAINS];
  if (own) allowedDomains.push(emailDomain(own));
  if (!allowedDomains.includes(emailDomain(target))) {
    return own
      ? '通知邮箱只能使用与账号邮箱相同域名的地址，请联系管理员调整账号邮箱'
      : '当前账号未设置邮箱，无法自定义通知邮箱，请联系管理员补充账号邮箱';
  }

  // 大小写不敏感地比对已注册邮箱：SQLite 的 `=` 对非 ASCII 不折叠大小写，
  // 直接 where email=target 会漏判（漏判方向是放行 = 不安全）。用户表只有十几行，全表比对代价可忽略。
  const others = await User.findAll({
    where: { email: { [Op.ne]: null }, id: { [Op.ne]: userId } },
    attributes: ['id', 'email'],
    raw: true,
  });
  if (others.some((u) => String(u.email || '').trim().toLowerCase() === target)) {
    return '该邮箱已属于其他账号，不能作为你的通知邮箱';
  }
  return null;
}

/** GET /me/notification-preference 当前用户偏好（无行返回默认值 + 回退邮箱） */
async function getPreference(req, res) {
  try {
    const row = await NotificationPreference.findOne({ where: { user_id: req.user.id } });
    const fallbackEmail = await accountEmail(req.user.id);
    if (!row) return success(res, { ...PREF_DEFAULTS, daily_summary_opt_in: false, email: '', effective_email: fallbackEmail, exists: false });
    return success(res, {
      daily_summary_opt_in: !!row.daily_summary_opt_in,
      email: row.email || '',
      effective_email: (row.email || fallbackEmail || ''),
      email_enabled: !!row.email_enabled,
      popo_enabled: !!row.popo_enabled,
      push_enabled: !!row.push_enabled,
      digest_enabled: !!row.digest_enabled,
      min_level: row.min_level || 'info',
      exists: true,
    });
  } catch (err) {
    console.error('getPreference error:', err);
    return error(res, '获取通知偏好失败');
  }
}

/** PUT /me/notification-preference 更新偏好（幂等 upsert）。
 * 保存仅更新偏好，不自动发送验证或欢迎消息；摘要订阅从下一轮生效。 */
async function updatePreference(req, res) {
  try {
    const body = req.body || {};
    const patch = {};
    if (body.email !== undefined) {
      const email = String(body.email || '').trim();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return error(res, '邮箱格式不正确', 400, 400);
      // 格式合法还不够，必须过投递地址白名单（见 rejectNotificationEmail 的说明）
      const reason = await rejectNotificationEmail(req.user.id, email);
      if (reason) return error(res, reason, 403, 403);
      patch.email = email || null;
    }
    for (const k of ['email_enabled', 'popo_enabled', 'push_enabled', 'digest_enabled', 'daily_summary_opt_in']) {
      if (body[k] !== undefined) patch[k] = !!body[k];
    }
    if (body.min_level !== undefined) {
      if (!['info', 'warning', 'critical'].includes(body.min_level)) return error(res, 'min_level 取值不合法', 400, 400);
      patch.min_level = body.min_level;
    }
    const existing = await NotificationPreference.findOne({ where: { user_id: req.user.id } });
    if (existing) await existing.update(patch);
    else await NotificationPreference.create({ user_id: req.user.id, ...PREF_DEFAULTS, ...patch });

    // 保存偏好不外发欢迎/测试消息；订阅只从下一份工作日摘要生效。
    let popoTest = null;

    // 复用 getPreference 的返回体,附加 popo_test
    const row = await NotificationPreference.findOne({ where: { user_id: req.user.id } });
    const fallbackEmail = await accountEmail(req.user.id);
    return success(res, {
      email: row.email || '',
      effective_email: (row.email || fallbackEmail || ''),
      email_enabled: !!row.email_enabled,
      popo_enabled: !!row.popo_enabled,
      push_enabled: !!row.push_enabled,
      digest_enabled: !!row.digest_enabled,
      min_level: row.min_level || 'info',
      exists: true,
      popo_test: popoTest,
      daily_summary_opt_in: !!row.daily_summary_opt_in,
    });
  } catch (err) {
    console.error('updatePreference error:', err);
    return error(res, '保存通知偏好失败');
  }
}

/**
 * POST /notifications/work-reminders/push-now（admin）:手动触发当日工作提醒推送(当日去重,幂等)。
 * 并发保护在 workReminderService.pushDailyWorkReminders 里（进程内互斥 + 落库前二次校验，2026-09-04 M10）：
 * 连点两次 / 与 09:40 cron 撞车都只跑一轮，这里不需要再做任何判定。
 */
async function pushWorkRemindersNow(req, res) {
  try {
    const { pushDailyWorkReminders } = require('../services/workReminderService');
    const stats = await pushDailyWorkReminders();
    return success(res, stats);
  } catch (err) {
    console.error('pushWorkRemindersNow error:', err);
    return error(res, '手动推送失败');
  }
}

module.exports = {
  getNotifications, getUnreadCount, markRead, markAllRead, submitFeedback, getFeedbackSummary,
  snooze, archive, unarchive, getEffectiveness,
  getPreference, updatePreference, pushWorkRemindersNow,
  __private: { rejectNotificationEmail, emailDomain, serialize, SNOOZE_MAX_MS },
};
