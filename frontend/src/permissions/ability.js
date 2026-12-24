/**
 * V4 统一权限中心
 * 所有菜单、按钮、Tab、快捷入口统一走 can(permission) / canUser(user, permission)
 * 禁止在各页面散落使用 isAdmin / isDeptManager 做零碎显隐
 *
 * 注意：此文件维护了一份与后端 middleware/auth.js 重复的权限定义
 * （ROLE_PERMISSIONS, ROLE_COMPAT, CPS_ROLE_PERMS, ASO_ROLE_PERMS）。
 *
 * 【2026-09-02 r7 M-23】下面四张表已与 backend/src/middleware/auth.js 逐条对齐，
 * 后端是唯一事实源；改后端权限表时必须同步改这里，否则又会出现
 * 「前端放行 → 点了 403」（正向漂移）或「后端有能力 → 前端全藏」（反向漂移）。
 * 与后端的差异清单必须为空，本轮修掉的差异：
 *   · super_admin 缺 department.create/update/delete、ai.use
 *   · department_manager 缺 5 个 *.delete、department.read、ai.use
 *   · department_member 缺 department.read、ai.use
 *   · supervisor / cps_* / aso_* 缺 ai.use
 *   · ROLE_COMPAT 缺 cps_channel_viewer
 * TODO：终态应由 /api/auth/me 直接返回 permissions 数组，前端不再维护副本。
 */

// 角色兼容映射（与后端 ROLE_COMPAT 一致）
const ROLE_COMPAT = {
  admin: 'super_admin',
  dept: 'department_manager',
  dept_manager: 'department_manager',
  dept_staff: 'department_member',
  cps_admin: 'cps_admin',
  cps_ops: 'cps_ops',
  cps_channel_user: 'cps_channel_user',
  // 后端 ROLE_COMPAT 有这一条；前端漏写时靠「找不到就用原值」兜住，
  // 但那是巧合不是设计——补齐，别让下一个改名的人踩空。
  cps_channel_viewer: 'cps_channel_viewer',
  aso_admin: 'aso_admin',
  aso_ops: 'aso_ops',
  aso_viewer: 'aso_viewer',
  supervisor: 'supervisor',
};

// 角色权限定义（与后端 ROLE_PERMISSIONS 一致）
const ROLE_PERMISSIONS = {
  super_admin: [
    'dashboard.read', 'kpi.read', 'kpi.create', 'kpi.update', 'kpi.delete',
    'project.read', 'project.create', 'project.update', 'project.delete', 'project.quick_update',
    'performance.read', 'performance.create', 'performance.update', 'performance.delete',
    'monthly_task.read', 'monthly_task.create', 'monthly_task.update', 'monthly_task.delete',
    'achievement.read', 'achievement.create', 'achievement.update', 'achievement.delete',
    'weekly_report.read', 'weekly_report.generate', 'weekly_report.update',
    'user.read', 'user.create', 'user.update', 'user.disable', 'user.reset_password',
    // 部门四件套只有超管有：/departments 页的可见性门槛就取自这里
    'department.read', 'department.create', 'department.update', 'department.delete',
    'audit.read', 'archive.read', 'archive.create', 'archive.delete',
    'import.excel', 'export.data', 'search.use', 'ai.use', 'agent.use', 'agent.admin',
    'cps.read', 'cps.write', 'cps.admin', 'cps.channel_upload', 'cps.channel_read_own',
    'aso.read', 'aso.write', 'aso.admin',
    'action_item.read', 'action_item.create', 'action_item.update', 'action_item.delete',
    'risk_register.read', 'risk_register.create', 'risk_register.update'
  ],
  cps_admin: ['cps.read', 'cps.write', 'cps.admin', 'ai.use', 'agent.use'],
  cps_ops: ['cps.read', 'cps.write', 'ai.use', 'agent.use'],
  cps_channel_user: ['cps.read', 'cps.channel_upload', 'cps.channel_read_own', 'agent.use'],
  // 渠道只读观察者：只能查询授权产品的签约数据，无录入/导入/导出（与后端 ROLE_PERMISSIONS 保持一致）
  cps_channel_viewer: ['cps.read', 'cps.channel_read_own'],
  aso_admin: ['aso.read', 'aso.write', 'aso.admin', 'ai.use', 'agent.use'],
  aso_ops: ['aso.read', 'aso.write', 'ai.use', 'agent.use'],
  aso_viewer: ['aso.read', 'ai.use', 'agent.use'],
  supervisor: [
    'dashboard.read', 'kpi.read', 'project.read', 'performance.read', 'monthly_task.read',
    'achievement.read', 'weekly_report.read', 'department.read', 'audit.read', 'archive.read',
    'export.data', 'search.use', 'ai.use', 'agent.use', 'cps.read', 'aso.read',
    'action_item.read', 'risk_register.read',
    'user.read'
  ],
  department_manager: [
    // 后端给部门负责人的是完整的增删改（含 5 个 *.delete）——前端此前只写到 update，
    // 于是「删除」按钮对部门负责人一律不渲染，而他们本来有权删自己部门的数据。
    'dashboard.read', 'kpi.read', 'kpi.create', 'kpi.update', 'kpi.delete',
    'project.read', 'project.create', 'project.update', 'project.delete', 'project.quick_update',
    'performance.read', 'performance.create', 'performance.update', 'performance.delete',
    'monthly_task.read', 'monthly_task.create', 'monthly_task.update', 'monthly_task.delete',
    'achievement.read', 'achievement.create', 'achievement.update', 'achievement.delete',
    'weekly_report.read', 'weekly_report.generate', 'weekly_report.update',
    'department.read',
    'export.data', 'search.use', 'ai.use', 'agent.use',
    'action_item.read', 'action_item.create', 'action_item.update', 'action_item.delete',
    'risk_register.read', 'risk_register.create', 'risk_register.update'
  ],
  department_member: [
    // 部门成员有月度/成果的建改与项目快更（后端一直放行），前端此前按 isDeptManager 全藏
    'dashboard.read', 'kpi.read',
    'project.read', 'project.quick_update',
    'performance.read',
    'monthly_task.read', 'monthly_task.create', 'monthly_task.update',
    'achievement.read', 'achievement.create', 'achievement.update',
    'weekly_report.read',
    'department.read',
    'export.data', 'search.use', 'ai.use', 'agent.use',
    'action_item.read', 'action_item.create', 'action_item.update',
    'risk_register.read'
  ],
};

// CPS 权限叠加映射
const CPS_ROLE_PERMS = {
  admin: ['cps.read', 'cps.write', 'cps.admin', 'cps.channel_upload', 'cps.channel_read_own'],
  ops: ['cps.read', 'cps.write', 'cps.channel_upload', 'cps.channel_read_own'],
  channel_user: ['cps.read', 'cps.channel_upload', 'cps.channel_read_own'],
};

// ASO 权限叠加映射
const ASO_ROLE_PERMS = {
  admin: ['aso.read', 'aso.write', 'aso.admin'],
  ops: ['aso.read', 'aso.write'],
  viewer: ['aso.read'],
};

/**
 * 获取规范角色名
 */
export function getCanonicalRole(role) {
  return ROLE_COMPAT[role] || role;
}

/**
 * 获取角色权限列表
 */
export function getPermissions(role) {
  const canonicalRole = getCanonicalRole(role);
  return ROLE_PERMISSIONS[canonicalRole] || [];
}

/**
 * 判断角色是否拥有指定权限
 * @param {string} role - 用户角色（原始值）
 * @param {string} permission - 权限点，如 'kpi.create'
 * @returns {boolean}
 */
export function can(role, permission, cpsRole, asoRole) {
  const permissions = getPermissions(role);
  // CPS权限叠加。渠道主角色（渠道用户 / 只读观察者）叠加内部运营角色时只保留渠道读取权限，
  // 与后端 middleware/auth.js 同口径：否则观察者会被叠加出 cps.write / cps.admin。
  const channelMain = role === 'cps_channel_user' || role === 'cps_channel_viewer';
  if (channelMain) {
    if (cpsRole && permission === 'cps.read') return true;
  } else if (cpsRole && CPS_ROLE_PERMS[cpsRole] && CPS_ROLE_PERMS[cpsRole].includes(permission)) {
    return true;
  }
  // ASO权限叠加
  if (asoRole && ASO_ROLE_PERMS[asoRole] && ASO_ROLE_PERMS[asoRole].includes(permission)) {
    return true;
  }
  return permissions.includes(permission);
}

/**
 * 页面里判按钮显隐的唯一入口（r7 M-23）。
 * 直接吃 useAuth() 给的 user 对象，省得每个调用点自己去拆 role / cps_role / aso_role
 * —— 少拆一个参数就是少一次「叠加权限没算进去」的漏判。
 *
 *   const { user } = useAuth();
 *   {canUser(user, 'kpi.delete') && <Button danger>删除</Button>}
 */
export function canUser(user, permission) {
  if (!user) return false;
  return can(user.role, permission, user.cps_role, user.aso_role);
}

/**
 * 系统管理组：入口只对超级管理员开放（2026-09-02 r7 S-5）。
 *
 * 后端确实给 supervisor 发了 user.read / department.read / audit.read / archive.read
 * ——那是接口层的只读许可。但这四个页面的主体是写操作（建号/改权限/重置密码/建部门/
 * 封存季度），前端若照「读权限」放行入口，督导看到的是一整组点了必 403 的按钮，
 * 实测确认过（r7 S-5 亲验）。所以门槛取「这一页真正要用的写权限」：
 *   /users       → user.create      （仅 super_admin）
 *   /departments → department.create（仅 super_admin）
 *   /archives    → archive.create   （仅 super_admin）
 * 审计日志没有对应的写权限点，无法用同样方式表达，显式列在下面这张表里。
 * 若产品上决定把审计日志重新开放给督导，删掉这一行即可（后端本来就允许）。
 */
const ADMIN_ONLY_MENUS = new Set(['/audit-logs']);

/**
 * 按角色开放的页面（2026-10）：闭环页只给管理员与部门经理——
 * 它讲的是「洞察有没有转成行动、行动有没有效果」，是管理视角；
 * 后端 /insights/* 同样只放这两类角色（失败关闭）。
 */
const ROLE_MENUS = { '/insights': ['super_admin', 'department_manager'] };

/**
 * 菜单可见性配置
 * 每个菜单项对应的权限点
 */
export const MENU_PERMISSIONS = {
  '/': 'dashboard.read',
  '/week': 'dashboard.read',
  '/kpis': 'kpi.read',
  '/projects': 'project.read',
  '/monthly-tasks': 'monthly_task.read',
  '/achievements': 'achievement.read',
  '/weekly-reports': 'weekly_report.read',
  '/users': 'user.create',
  '/audit-logs': 'audit.read',
  '/agent-admin': 'agent.use',
  '/archives': 'archive.create',
  // /action-items、/risks、/settlement 已改为重定向路由（内容分别并入
  // 重点工作详情的「风险与行动」页签、月度重点），不再单独做权限门槛：
  // 门槛留在重定向到的目标页上，否则旧链接会卡在一个空白的权限拒绝页。
  '/cps': 'cps.read',
  '/aso': 'aso.read',
  '/forecast': 'dashboard.read',
  '/insights': 'ai.use',
  '/today': 'dashboard.read',
  '/data-entry': 'project.create',
  '/performances': 'performance.read',
  '/departments': 'department.create',
};

/**
 * 判断菜单是否可见
 * 侧栏、⌘K 命令面板、登录后落地页都只走这一个函数——任何一处自己另写一套过滤，
 * 就等于开了一条绕过权限的旁路（r7 S-5 里 Layout 那三个死变量就是这么来的）。
 * @param {string} role
 * @param {string} menuKey
 * @param {string} cpsRole - 可选，CPS权限叠加
 */
export function canSeeMenu(role, menuKey, cpsRole, asoRole) {
  // 管理员专属页：读权限够不够都不放行，见 ADMIN_ONLY_MENUS 的说明
  if (ADMIN_ONLY_MENUS.has(menuKey) && getCanonicalRole(role) !== 'super_admin') return false;
  if (ROLE_MENUS[menuKey] && !ROLE_MENUS[menuKey].includes(getCanonicalRole(role))) return false;
  const permission = MENU_PERMISSIONS[menuKey];
  if (!permission) return true;
  return can(role, permission, cpsRole, asoRole);
}

/**
 * 判断用户是否为 CPS 渠道账号
 * 兼容主角色 cps_channel_user 和叠加角色 cps_role=channel_user
 */
/**
 * 这个账号的「工作台首页」——第一个他有权限看的页面。
 * 渠道账号没有 dashboard.read，登录后落到 / 只会看到一个报错页，
 * 会被当成系统故障。按导航顺序取第一个可见项即可。
 */
export function homeRouteFor(role, cpsRole, asoRole) {
  const ORDER = ['/', '/week', '/today', '/forecast', '/projects', '/kpis',
    '/monthly-tasks', '/achievements', '/weekly-reports', '/cps', '/aso', '/data-entry'];
  return ORDER.find((k) => canSeeMenu(role, k, cpsRole, asoRole)) || '/cps';
}

export function isCpsChannelUser(user) {
  return user?.role === 'cps_channel_user' || user?.cps_role === 'channel_user';
}

/**
 * 判断用户是否为 CPS 渠道「只读观察者」
 * 该角色只能查询后台授权产品的签约数量，无任何写入能力，且金额字段由后端脱敏
 */
export function isCpsChannelViewer(user) {
  return user?.role === 'cps_channel_viewer';
}

const ability = { can, canUser, getCanonicalRole, getPermissions, canSeeMenu, homeRouteFor, isCpsChannelUser, isCpsChannelViewer, MENU_PERMISSIONS };
export default ability;
