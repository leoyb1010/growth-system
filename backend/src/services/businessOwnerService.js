/**
 * 业务负责人路由（2026-10 主动能力 P0-1）
 * ------------------------------------------------------------------
 * 用户拍板：「提醒发给之前配置的业务负责人，谁负责的业务提醒发给谁，按照之前规则来」。
 * 这里不新造规则，只把系统里**已经存在**的归属口径收拢成一个出口：
 *
 *   公司级（GMV 总计 / 全年预测 / 哨兵 / 周报）→ GROWTH_PUSH_TARGET_USERNAME 唯一目标账号
 *        （pushTargetService：「绝不按管理员角色扩散」，生产 = yuanbo）
 *   部门级（dept scope 的 KPI / 预测）       → 该部门 role ∈ {dept_manager, dept} 的在职账号
 *        （forecastAlertService.resolveRecipients 与 workReminderService.isMgr 的同一口径）；
 *        部门没有在职经理 → 上卷到公司级负责人，不扩散给其他管理员
 *   CPS 业务                                → cps_role ∈ {admin, ops} 或 role ∈ {cps_admin, cps_ops}
 *        （cpsAlertService 内部组的业务部分）+ 公司级负责人；
 *        单纯 role=admin 不再算 CPS 负责人（2026-10 前内部组含全部管理员）
 *   项目                                    → projects.owner_user_id（在职）；
 *        缺失或已停用 → 部门负责人 → 公司级负责人
 *   行动项                                  → action_items.owner_id
 *   渠道账号（cps_channel_user / viewer）    → 只收本渠道的有信号消息，「今日正常」不发
 *
 * 不发明邮箱、不发明负责人：解析不到就上卷，上卷到底仍为空就返回空数组（调用方只落站内或跳过）。
 */
const { Op } = require('sequelize');
const { User } = require('../models');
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
async function companyOwnerIds() {
  const id = await pushTargetService.resolveTargetUserId().catch(() => null);
  return id ? [id] : [];
}

/** 部门负责人：该部门在职经理；没有则上卷公司级 */
async function deptOwnerIds(deptId, { escalate = true } = {}) {
  const id = Number(deptId);
  if (Number.isInteger(id) && id > 0) {
    const rows = await User.findAll({
      where: { status: 'active', role: { [Op.in]: DEPT_MANAGER_ROLES }, dept_id: id },
      attributes: ['id'], raw: true,
    });
    if (rows.length) return uniq(rows.map((r) => r.id));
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

/** 项目负责人：owner_user_id 在职即本人；否则部门负责人 → 公司级 */
async function projectOwnerIds(project) {
  if (!project) return [];
  const oid = Number(project.owner_user_id);
  if (Number.isInteger(oid) && oid > 0) {
    const u = await User.findOne({ where: { id: oid, status: 'active' }, attributes: ['id', 'role', 'cps_role'], raw: true });
    if (u && !isChannelAccount(u)) return [u.id];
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
  companyOwnerIds,
  deptOwnerIds,
  cpsOwnerIds,
  projectOwnerIds,
  forecastAlertOwnerIds,
  isChannelAccount,
  isCpsOwner,
  DEPT_MANAGER_ROLES,
};
