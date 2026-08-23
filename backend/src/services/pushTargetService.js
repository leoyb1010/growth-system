const { User } = require('../models');
const notificationService = require('./notificationService');

const TARGET_USERNAME = (process.env.GROWTH_PUSH_TARGET_USERNAME || 'admin').trim();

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

async function notifyTarget(event) {
  const userId = await resolveTargetUserId();
  return notificationService.notify([userId], event);
}

module.exports = {
  TARGET_USERNAME,
  isTargetUser,
  resolveTargetUserId,
  notifyTarget,
};
