const { Op } = require('sequelize');
const { User, NotificationPreference } = require('../models');
const notificationService = require('./notificationService');

const TARGET_USERNAME = (process.env.GROWTH_PUSH_TARGET_USERNAME || 'admin').trim();

// 需要真实外发通道（邮箱）的通道名。站内与 APNs 不依赖邮箱。
const OUTBOUND_CHANNELS = ['popo', 'email'];

// 「目标账号收不到外发」这件事每天最多提醒一次，而且只有真发出去了才算提醒过：
// 发送失败就占坑 = 告警发不出去的那一刻恰好是最需要它的时候（notifyAdmin 自带 30 分钟节流，不会刷屏）
let misconfigWarnedDay = null;

function isTargetUser(user) {
  return !!user && String(user.username || '') === TARGET_USERNAME;
}

async function resolveTargetUserId() {
  if (!TARGET_USERNAME) throw new Error('GROWTH_PUSH_TARGET_USERNAME 未配置');
  const rows = await User.findAll({
    where: { username: TARGET_USERNAME, status: 'active' },
    attributes: ['id'],
    raw: true,
  });
  if (rows.length !== 1) {
    throw new Error(`推送目标必须唯一且有效，当前匹配 ${rows.length} 个账号`);
  }
  return Number(rows[0].id);
}

/**
 * 这个账号在 POPO / 邮件上到底收不收得到？
 *
 * 判据与 notificationService.loadRecipients 一致：生效邮箱 = 偏好邮箱 || 账号邮箱。
 * 没有邮箱时，notify 里的 popo/email 两段会被 `r.email` 过滤掉，
 * 事件只剩站内——而站内是「必达但没人看」的通道。
 */
const chanOn = (v) => v !== false && v !== 0;
async function hasOutboundReach(userId) {
  const [user, pref] = await Promise.all([
    User.findByPk(userId, { attributes: ['email'], raw: true }),
    NotificationPreference.findOne({ where: { user_id: userId }, attributes: ['email', 'popo_enabled', 'email_enabled'], raw: true }),
  ]);
  // 与 loadRecipients 同一判据：偏好邮箱（去空白后非空）优先，否则账号邮箱；
  // 且 POPO / 邮件至少一个通道没被本人关掉——两个都关了，有邮箱也发不出去。
  const email = String((pref && pref.email) || '').trim() || String((user && user.email) || '').trim();
  if (!email) return false;
  return !pref || chanOn(pref.popo_enabled) || chanOn(pref.email_enabled);
}

/**
 * 兜底收件人：有真实邮箱的在职管理员。
 *
 * 为什么需要（2026-09-03 主动能力审计 S1）：
 * `GROWTH_PUSH_TARGET_USERNAME` 是**每机自维护的 .env 键**，不进 git。
 * 生产上它从未被设置，于是缺省落到 `admin` —— 而 admin 没有邮箱、没有设备、
 * 30 天 61 条通知 0 已读。哨兵简报、预测周报、两条 cron 的「死人开关」
 * 全部发进了这个死信箱：系统挂了和今天没异动，收件人看到的一模一样。
 *
 * 只改 .env 治不了根：换台机器、或者哪天目标账号的邮箱被清掉，同样的静默会再发生一次。
 * 所以这里做成「目标账号收不到外发时，自动补上收得到的管理员」，
 * 并且外发一次配置告警——让「发不出去」这件事本身也能被听见。
 */
async function resolveFallbackUserIds() {
  const admins = await User.findAll({
    where: { status: 'active', role: { [Op.in]: ['admin', 'super_admin'] } },
    attributes: ['id', 'username', 'email'],
    raw: true,
  });
  if (!admins.length) return [];
  const prefs = await NotificationPreference.findAll({
    where: { user_id: { [Op.in]: admins.map((a) => a.id) } },
    attributes: ['user_id', 'email', 'popo_enabled', 'email_enabled'],
    raw: true,
  });
  const prefEmail = new Map(prefs.map((p) => [p.user_id, String(p.email || '').trim()]));
  const prefRow = new Map(prefs.map((p) => [p.user_id, p]));
  return admins
    .filter((a) => (prefEmail.get(a.id) || String(a.email || '').trim()))
    .filter((a) => { const p = prefRow.get(a.id); return !p || chanOn(p.popo_enabled) || chanOn(p.email_enabled); })
    .map((a) => Number(a.id));
}

async function warnMisconfiguredOnce(targetId) {
  const day = new Date().toISOString().slice(0, 10);
  if (misconfigWarnedDay === day) return;
  try {
    const { notifyAdmin } = require('./adminAlertService');
    const sent = await notifyAdmin(
      'push_target_unreachable',
      '推送目标账号收不到外发消息',
      `目标账号「${TARGET_USERNAME}」(id=${targetId}) 没有生效邮箱，POPO 与邮件都发不出去，`
      + '本次已自动改发给有邮箱的管理员。\n'
      + '根治：在 backend/.env 设置 GROWTH_PUSH_TARGET_USERNAME 为真实在用的账号，'
      + '或给该账号补一个邮箱（用户管理 → 编辑）。',
    );
    if (sent) misconfigWarnedDay = day;
  } catch (e) {
    console.error('[推送目标] 配置告警未送达:', e.message);
  }
}

/**
 * 给「唯一目标账号」推一条事件。
 * 事件需要外发通道、而目标账号收不到时，自动并入有邮箱的管理员（站内仍然只按名单落）。
 */
async function notifyTarget(event) {
  const userId = await resolveTargetUserId();
  const wantsOutbound = !Array.isArray(event.channels)
    || event.channels.some((c) => OUTBOUND_CHANNELS.includes(c));

  let userIds = [userId];
  if (wantsOutbound && !(await hasOutboundReach(userId))) {
    const fallback = await resolveFallbackUserIds();
    if (fallback.length) {
      userIds = [...new Set([userId, ...fallback])];
      warnMisconfiguredOnce(userId).catch(() => {});
    }
  }
  return notificationService.notify(userIds, event);
}

module.exports = {
  TARGET_USERNAME,
  isTargetUser,
  resolveTargetUserId,
  resolveFallbackUserIds,
  hasOutboundReach,
  notifyTarget,
  __private: { OUTBOUND_CHANNELS, resetWarn: () => { misconfigWarnedDay = null; } },
};
