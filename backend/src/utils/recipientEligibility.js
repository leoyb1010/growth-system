/**
 * 「谁能被指派 / 谁能当负责人」的单一事实源
 * ------------------------------------------------------------------
 * 权限与数据范围一律取 auth.js 的 buildAccess（与 HTTP 请求同一份口径），不在各模块手写角色表：
 *   · 行动项 / 风险台账的接收者：必须自己读得到（渠道账号、ASO / CPS 专项账号读不到，
 *     把带项目名与经营数字的标题派给它们，等于经由日报 / 每日提醒 / AI 个人提醒外泄）；
 *   · 部门负责人：必须是能读项目与 KPI 的内部在职账号（渠道范围一律不行）。
 * 部门配置、账号变更、停用、实际收件人解析都走这里，避免「配置入口拦了、别的入口没拦」。
 */
const { User } = require('../models');

const USER_ATTRS = ['id', 'name', 'username', 'role', 'dept_id', 'status', 'cps_role', 'cps_channel_id', 'aso_role', 'cps_product_ids', 'cps_import_create_product'];

function accessOf(user) {
  return require('../middleware/auth').buildAccess(user);
}

const isChannelScoped = (a) => a.dataScopeType === 'cps_channel' || a.cpsDataScopeType === 'cps_channel';

/** 能不能接收行动项（默认）或风险台账（传 'risk_register.read'） */
function canReceive(user, perm = 'action_item.read') {
  if (!user || user.status !== 'active') return false;
  const a = accessOf(user);
  if (isChannelScoped(a)) return false;
  return a.permissions.includes(perm);
}

/** 按 id 取一个可指派的接收者；不存在 / 停用 / 读不到都返回 null */
async function findAssignableOwner(userId, perm = 'action_item.read', transaction) {
  if (!userId) return null;
  const u = await User.findByPk(Number(userId), { attributes: USER_ATTRS, transaction });
  return canReceive(u ? u.toJSON() : null, perm) ? u : null;
}

/** 能不能被配置为部门负责人 */
function canBeDeptManager(user) {
  if (!user || user.status !== 'active') return false;
  const a = accessOf(user);
  if (isChannelScoped(a)) return false;
  return a.permissions.includes('project.read') && a.permissions.includes('kpi.read');
}

// 公司摘要混合经营预测、项目和全渠道 CPS 信息，必须同时能看这些来源。
function canReadCompanyDigest(user) {
  if (user?.status !== 'active') return false;
  const a = accessOf(user);
  return a.dataScopeType === 'all' && a.cpsDataScopeType === 'all'
    && ['dashboard.read', 'project.read', 'cps.read'].every(p => a.permissions.includes(p));
}

module.exports = { USER_ATTRS, canReceive, findAssignableOwner, canBeDeptManager, isChannelScoped, canReadCompanyDigest };
