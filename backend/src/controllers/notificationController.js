/**
 * 站内通知 + 通知偏好（均为"本人"资源，不涉及跨用户数据）
 */
const { Op } = require('sequelize');
const { Notification, NotificationPreference, User } = require('../models');
const { success, error } = require('../utils/response');

// authenticate 注入的 req.user 不含 email，回退邮箱需回表取
async function accountEmail(userId) {
  const u = await User.findByPk(userId, { attributes: ['email'], raw: true });
  return (u?.email || '').trim();
}

/** GET /notifications?unread_only=1&type=&limit=&before_id= 通知列表（游标分页） */
async function getNotifications(req, res) {
  try {
    const { unread_only, type, limit, before_id } = req.query || {};
    const where = { user_id: req.user.id };
    if (String(unread_only) === '1' || String(unread_only) === 'true') where.read_at = null;
    if (type) where.type = String(type);
    if (before_id && Number(before_id) > 0) where.id = { [Op.lt]: Number(before_id) };
    const size = Math.min(Math.max(parseInt(limit, 10) || 30, 1), 100);
    const rows = await Notification.findAll({ where, order: [['id', 'DESC']], limit: size });
    return success(res, { items: rows, has_more: rows.length === size });
  } catch (err) {
    console.error('getNotifications error:', err);
    return error(res, '获取通知失败');
  }
}

/** GET /notifications/unread-count 未读数（轻量，供角标轮询） */
async function getUnreadCount(req, res) {
  try {
    const count = await Notification.count({ where: { user_id: req.user.id, read_at: null } });
    return success(res, { count });
  } catch (err) {
    console.error('getUnreadCount error:', err);
    return error(res, '获取未读数失败');
  }
}

/** POST /notifications/:id/read 单条已读（仅本人） */
async function markRead(req, res) {
  try {
    const row = await Notification.findOne({ where: { id: Number(req.params.id), user_id: req.user.id } });
    if (!row) return error(res, '通知不存在', 404, 404);
    if (!row.read_at) await row.update({ read_at: new Date() });
    return success(res, { read: true });
  } catch (err) {
    console.error('markRead error:', err);
    return error(res, '标记已读失败');
  }
}

/** POST /notifications/read-all 全部已读 */
async function markAllRead(req, res) {
  try {
    const [count] = await Notification.update(
      { read_at: new Date() },
      { where: { user_id: req.user.id, read_at: null } }
    );
    return success(res, { marked: count });
  } catch (err) {
    console.error('markAllRead error:', err);
    return error(res, '全部已读失败');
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
    if (!row) return success(res, { ...PREF_DEFAULTS, email: '', effective_email: fallbackEmail, exists: false });
    return success(res, {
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
 * 新录/变更邮箱时自动试发一条 POPO 欢迎消息,结果随响应返回（popo_test）:
 * ok=true 表示已连通;code=65611 表示还没在 POPO 添加机器人（邮箱照常保存,不阻塞）。 */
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
    for (const k of ['email_enabled', 'popo_enabled', 'push_enabled', 'digest_enabled']) {
      if (body[k] !== undefined) patch[k] = !!body[k];
    }
    if (body.min_level !== undefined) {
      if (!['info', 'warning', 'critical'].includes(body.min_level)) return error(res, 'min_level 取值不合法', 400, 400);
      patch.min_level = body.min_level;
    }
    const existing = await NotificationPreference.findOne({ where: { user_id: req.user.id } });
    const prevEmail = existing?.email || '';
    if (existing) await existing.update(patch);
    else await NotificationPreference.create({ user_id: req.user.id, ...PREF_DEFAULTS, ...patch });

    // 邮箱新录/变更 → best-effort 试发 POPO 欢迎消息验证可达性
    let popoTest = null;
    const newEmail = patch.email;
    if (newEmail && newEmail !== prevEmail) {
      const popoService = require('../services/popoService');
      if (popoService.isConfigured()) {
        popoTest = await popoService.sendTextSafe({
          receiver: newEmail,
          content: `【增长系统】通知已开通 ✅\n${req.user.name || req.user.username},你好!此后工作提醒、预测告警等将通过 POPO 推送给你。可在系统「通知偏好」中随时调整。`,
        });
      }
    }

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
  getNotifications, getUnreadCount, markRead, markAllRead,
  getPreference, updatePreference, pushWorkRemindersNow,
  __private: { rejectNotificationEmail, emailDomain },
};
