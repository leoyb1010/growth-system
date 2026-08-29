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

/** POST /notifications/work-reminders/push-now（admin）:手动触发当日工作提醒推送(当日去重,幂等) */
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

module.exports = { getNotifications, getUnreadCount, markRead, markAllRead, getPreference, updatePreference, pushWorkRemindersNow };
