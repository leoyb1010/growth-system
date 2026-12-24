/**
 * 业务负责人路由（2026-10 主动能力 P0-1）
 * ------------------------------------------------------------------
 * 用户拍板：「提醒发给之前配置的业务负责人，谁负责的业务提醒发给谁，按照之前规则来」。
 * 这里不新造规则，只把系统里**已经存在**的归属口径收拢成一个出口：
 *
 *   公司级（GMV 总计 / 全年预测 / 哨兵 / 周报）→ GROWTH_PUSH_TARGET_USERNAME 唯一目标账号
 *        （pushTargetService：「绝不按管理员角色扩散」，生产 = yuanbo）
 *   部门级（dept scope 的 KPI / 预测）       → departments.manager_user_id（显式配置，可为管理员角色，2026-10-12）
 *        + 该部门 role ∈ {dept_manager, dept} 的在职账号
 *        （forecastAlertService.resolveRecipients 与 workReminderService.isMgr 的同一口径）；
 *        部门没有在职经理 → 上卷到公司级负责人，不扩散给其他管理员
 *   CPS 业务                                → cps_role ∈ {admin, ops} 或 role ∈ {cps_admin, cps_ops}
 *        （cpsAlertService 内部组的业务部分）+ 公司级负责人；
 *        单纯 role=admin 不再算 CPS 负责人（2026-10 前内部组含全部管理员）
 *   项目                                    → projects.owner_user_id（在职）+ 协作人 member_user_ids（在职、非渠道）；
 *        缺失或已停用 → 部门负责人 → 公司级负责人
 *   行动项                                  → action_items.owner_id
 *   渠道账号（cps_channel_user / viewer）    → 只收本渠道的有信号消息，「今日正常」不发
 *
 * 不发明邮箱、不发明负责人：解析不到就上卷，上卷到底仍为空就返回空数组（调用方只落站内或跳过）。
 */
const { Op } = require('sequelize');
const { User, Department } = require('../models');
const { parseMemberIds } = require('../utils/projectMembers');
const pushTargetService = require('./pushTargetService');

const DEPT_MANAGER_ROLES = ['dept_manager', 'dept'];
const CPS_OWNER_CPS_ROLES = ['admin', 'ops'];
const CPS_OWNER_ROLES = ['cps_admin', 'cps_ops'];
const CHANNEL_ROLES = ['cps_channel_user', 'cps_channel_viewer'];

const uniq = (ids) => [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];

function isChannelAccount(u) {
  return !!u && (CHANNEL_ROLES.includes(u.role) || u.cps_role === 'channel_user');
}

function isCpsOwner(u) {
  return !!u && (CPS_OWNER_CPS_ROLES.includes(u.cps_role || '') || CPS_OWNER_ROLES.includes(u.role));
}

/** 公司级负责人：唯一目标账号（不可解析时为空，绝不回退到「全部管理员」） */
async function companyOwner() {
  const id = await pushTargetService.resolveTargetUserId().catch(() => null);
  if (!id) return null;
  const { USER_ATTRS, canReadCompanyDigest } = require('../utils/recipientEligibility');
  const target = await User.findByPk(id, { attributes: USER_ATTRS, raw: true });
  return canReadCompanyDigest(target) ? target : null;
}

async function companyOwnerIds() {
  const user = await companyOwner();
  return user ? [user.id] : [];
}

/** 显式配置的部门负责人（departments.manager_user_id，在职才算） */
async function configuredDeptManagerId(deptId) {
  const dept = await Department.findOne({ where: { id: Number(deptId), status: 'active' }, attributes: ['id', 'manager_user_id'], raw: true }).catch(() => null);
  const mid = Number(dept && dept.manager_user_id);
  if (!Number.isInteger(mid) || mid <= 0) return null;
  // 读取时也复核资格：存量配置可能指向已改成渠道 / 专项角色的账号
  const { USER_ATTRS, canBeDeptManager } = require('../utils/recipientEligibility');
  const u = await User.findOne({ where: { id: mid, status: 'active' }, attributes: USER_ATTRS, raw: true });
  return u && canBeDeptManager(u) ? u.id : null;
}

/** userId → 其负责的部门 id（只认显式配置）；日报按部门经理视角出数用 */
async function managedDeptMap() {
  const rows = await Department.findAll({ where: { status: 'active', manager_user_id: { [Op.ne]: null } }, attributes: ['id', 'manager_user_id'], raw: true }).catch(() => []);
  const { USER_ATTRS, canBeDeptManager } = require('../utils/recipientEligibility');
  const users = await User.findAll({ where: { id: { [Op.in]: rows.map((r) => r.manager_user_id) } }, attributes: USER_ATTRS, raw: true }).catch(() => []);
  const eligible = new Set(users.filter((u) => canBeDeptManager(u)).map((u) => Number(u.id)));
  return new Map(rows.filter((r) => eligible.has(Number(r.manager_user_id))).map((r) => [Number(r.manager_user_id), r.id]));
}

/** 部门负责人：显式配置的负责人 + 该部门在职经理角色；都没有则上卷公司级 */
async function deptOwnerIds(deptId, { escalate = true } = {}) {
  const id = Number(deptId);
  if (Number.isInteger(id) && id > 0) {
    const rows = await User.findAll({
      where: { status: 'active', role: { [Op.in]: DEPT_MANAGER_ROLES }, dept_id: id },
      attributes: ['id'], raw: true,
    });
    const configured = await configuredDeptManagerId(id);
    const ids = uniq([...(configured ? [configured] : []), ...rows.map((r) => r.id)]);
    if (ids.length) return ids;
  }
  return escalate ? companyOwnerIds() : [];
}

/** CPS 业务负责人：CPS 管理/运营 + 公司级负责人 */
async function cpsOwnerIds() {
  const rows = await User.findAll({
    where: {
      status: 'active',
      [Op.or]: [{ cps_role: { [Op.in]: CPS_OWNER_CPS_ROLES } }, { role: { [Op.in]: CPS_OWNER_ROLES } }],
    },
    attributes: ['id', 'role', 'cps_role'], raw: true,
  });
  return uniq([...(await companyOwnerIds()), ...rows.filter((r) => !isChannelAccount(r)).map((r) => r.id)]);
}

/** 项目负责人：owner_user_id + 协作人（在职、非渠道）；都没有则部门负责人 → 公司级 */
async function projectOwnerIds(project) {
  if (!project) return [];
  const candidates = uniq([project.owner_user_id, ...parseMemberIds(project.member_user_ids)]);
  if (candidates.length) {
    const rows = await User.findAll({ where: { id: { [Op.in]: candidates }, status: 'active' }, attributes: ['id', 'role', 'cps_role'], raw: true });
    const ok = new Set(rows.filter((u) => !isChannelAccount(u)).map((u) => u.id));
    const ids = candidates.filter((id) => ok.has(id));
    if (ids.length) return ids;
  }
  return deptOwnerIds(project.dept_id);
}

/** 预测告警：company → 公司级；dept → 部门负责人（无则公司级）；cps → CPS 负责人 */
async function forecastAlertOwnerIds(evt) {
  if (!evt) return [];
  if (evt.scope_type === 'dept') return deptOwnerIds(evt.scope_id);
  if (evt.scope_type === 'cps') return cpsOwnerIds();
  return companyOwnerIds();
}

module.exports = {
  companyOwner,
  companyOwnerIds,
  deptOwnerIds,
  cpsOwnerIds,
  projectOwnerIds,
  forecastAlertOwnerIds,
  managedDeptMap,
  configuredDeptManagerId,
  isChannelAccount,
  isCpsOwner,
  DEPT_MANAGER_ROLES,
};
