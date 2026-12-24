const { User, NotificationPreference } = require('../models');
const notificationService = require('./notificationService');
const { todayString } = require('../utils/businessDate');

const TARGET_USERNAME = (process.env.GROWTH_PUSH_TARGET_USERNAME || 'yuanbo').trim();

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

/** 兼容旧调用名：只返回有外发地址的唯一目标，绝不按管理员角色扩散。 */
async function resolveFallbackUserIds() {
  // 保留调用兼容名，但兜底绝不扩大到其他管理员。
  const id = await resolveTargetUserId().catch(() => null);
  return id && await hasOutboundReach(id) ? [id] : [];
}

async function warnMisconfiguredOnce(targetId) {
  const day = todayString();
  if (misconfigWarnedDay === day) return;
  try {
    const { notifyAdmin } = require('./adminAlertService');
    const sent = await notifyAdmin(
      'push_target_unreachable',
      '推送目标账号收不到外发消息',
      `目标账号「${TARGET_USERNAME}」(id=${targetId}) 没有生效邮箱，POPO 与邮件都发不出去，`
      + '本次业务消息仅保留站内，未扩大收件人。\n'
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
 * 目标不可达时保留站内，并独立通知唯一运维地址；不扩大业务消息收件范围。
 */
async function notifyTarget(event) {
  const userId = await resolveTargetUserId();
  const { USER_ATTRS, canReadCompanyDigest } = require('../utils/recipientEligibility');
  const user = await User.findByPk(userId, { attributes: USER_ATTRS, raw: true });
  const access = user && require('../middleware/auth').buildAccess(user);
  const allowed = event.type === 'cps_alert'
    ? user?.status === 'active' && access.cpsDataScopeType === 'all' && access.permissions.includes('cps.read')
    : canReadCompanyDigest(user);
  if (!allowed) return { skipped: true, reason: 'target_out_of_scope', inapp: 0, emailed: 0, popo: 0, pushed: 0 };
  const wantsOutbound = !Array.isArray(event.channels)
    || event.channels.some((c) => OUTBOUND_CHANNELS.includes(c));

  const userIds = [userId];
  if (wantsOutbound && !(await hasOutboundReach(userId))) {
    warnMisconfiguredOnce(userId).catch(() => {});
  }
  return notificationService.notify(userIds, { ...event, expectedAccess: require('../utils/accessFingerprint').accessFingerprint(user) });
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
