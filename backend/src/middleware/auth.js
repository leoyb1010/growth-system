const { verifyToken } = require('../utils/jwt');
const { error } = require('../utils/response');
// 曾经还解构了 Role / Permission / RolePermission —— models 并不导出这三个，
// 拿到的一直是 undefined，只是恰好全文没用到才没炸。删掉它们，
// 顺带让启动自检（app.js 的模型引用完整性检查）能真的覆盖到本文件。
const { User, Department } = require('../models');
const { Op } = require('sequelize');
const { buildScopeWhere, markScoped } = require('../utils/scopeWhere');

// ==================== 权限定义 ====================
// 角色权限映射。
// 注：这里曾写着「当 RBAC 表不存在时使用硬编码降级」，但代码里从来没有查 RBAC 表的那一路——
// 下面这张表是权限判定的唯一来源，不是什么降级方案。
const ROLE_PERMISSIONS = {
  super_admin: [
    'dashboard.read', 'kpi.read', 'kpi.create', 'kpi.update', 'kpi.delete',
    'project.read', 'project.create', 'project.update', 'project.delete', 'project.quick_update',
    'performance.read', 'performance.create', 'performance.update', 'performance.delete',
    'monthly_task.read', 'monthly_task.create', 'monthly_task.update', 'monthly_task.delete',
    'achievement.read', 'achievement.create', 'achievement.update', 'achievement.delete',
    'weekly_report.read', 'weekly_report.generate', 'weekly_report.update',
    'user.read', 'user.create', 'user.update', 'user.disable', 'user.reset_password',
    'department.read', 'department.create', 'department.update', 'department.delete',
    'audit.read', 'archive.read', 'archive.create', 'archive.delete',
    'import.excel', 'export.data', 'search.use', 'ai.use', 'agent.use', 'agent.admin',
    'cps.read', 'cps.write', 'cps.admin', 'cps.channel_upload', 'cps.channel_read_own',
    'aso.read', 'aso.write', 'aso.admin',
    'action_item.read', 'action_item.create', 'action_item.update', 'action_item.delete',
    'risk_register.read', 'risk_register.create', 'risk_register.update'
  ],
  supervisor: [
    'dashboard.read', 'kpi.read', 'project.read', 'performance.read', 'monthly_task.read',
    'achievement.read', 'weekly_report.read', 'department.read', 'audit.read', 'archive.read',
    'export.data', 'search.use', 'ai.use', 'agent.use', 'cps.read', 'aso.read', 'action_item.read', 'risk_register.read',
    'user.read'
  ],
  cps_admin: [ 'cps.read', 'cps.write', 'cps.admin', 'ai.use', 'agent.use' ],
  cps_ops: [ 'cps.read', 'cps.write', 'ai.use', 'agent.use' ],
  cps_channel_user: [ 'cps.read', 'cps.channel_upload', 'cps.channel_read_own', 'agent.use' ],
  // 渠道只读观察者：仅查询自己渠道的数据，不能录入/导入/导出，且可再按 cps_product_ids 收窄到指定产品、
  // 由 cpsController 屏蔽全部金额字段（只看订单数）。用于给外部渠道开「只看某系列产品签约量」的账号。
  cps_channel_viewer: [ 'cps.read', 'cps.channel_read_own' ],
  aso_admin: [ 'aso.read', 'aso.write', 'aso.admin', 'ai.use', 'agent.use' ],
  aso_ops: [ 'aso.read', 'aso.write', 'ai.use', 'agent.use' ],
  aso_viewer: [ 'aso.read', 'ai.use', 'agent.use' ],
  department_manager: [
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
  ]
};

// 角色兼容映射
const ROLE_COMPAT = {
  admin: 'super_admin',
  dept: 'department_manager',
  dept_manager: 'department_manager',
  dept_staff: 'department_member',
  cps_admin: 'cps_admin',
  cps_ops: 'cps_ops',
  cps_channel_user: 'cps_channel_user',
  cps_channel_viewer: 'cps_channel_viewer',
  aso_admin: 'aso_admin',
  aso_ops: 'aso_ops',
  aso_viewer: 'aso_viewer',
  supervisor: 'supervisor',
};

// 数据范围映射
const DATA_SCOPE_MAP = {
  super_admin: { type: 'all', value: null },
  supervisor: { type: 'all', value: null },
  cps_admin: { type: 'all', value: null },
  cps_ops: { type: 'all', value: null },
  cps_channel_user: { type: 'cps_channel', value: null },
  cps_channel_viewer: { type: 'cps_channel', value: null },
  aso_admin: { type: 'all', value: null },
  aso_ops: { type: 'all', value: null },
  aso_viewer: { type: 'all', value: null },
  department_manager: { type: 'department', value: null },
  department_member: { type: 'self', value: null }
};

// 无部门账号仍可访问的认证路径（不读业务数据）；与 authenticate 的改密白名单同一组
const SCOPE_EXEMPT_PATHS = new Set(['/auth/me', '/auth/change-password', '/auth/logout']);

/**
 * 统一注入访问上下文
 * 在 authenticate 之后使用，给 req.access 注入完整权限信息
 */
/**
 * 由用户行构造访问上下文（权限 + 数据范围）——全仓唯一的构造源。
 * 纯函数：HTTP 中间件、日报、Agent、个人摘要都用它，避免各模块手写副本导致口径漂移。
 */
function buildAccess(user) {
  const canonicalRole = ROLE_COMPAT[user.role] || user.role;
  // 请求级副本：CPS/ASO 叠加权限不能原地污染全局角色数组。
  const permissions = [...(ROLE_PERMISSIONS[canonicalRole] || [])];
  // CPS权限叠加：用户 cps_role 不为空时，叠加对应CPS权限
  const CPS_ROLE_PERMS = {
    admin: ['cps.read', 'cps.write', 'cps.admin', 'cps.channel_upload', 'cps.channel_read_own'],
    ops: ['cps.read', 'cps.write', 'cps.channel_upload', 'cps.channel_read_own'],
    channel_user: ['cps.read', 'cps.channel_upload', 'cps.channel_read_own'],
  };
  if (user.cps_role && CPS_ROLE_PERMS[user.cps_role]) {
    // 渠道主角色（渠道用户 / 只读观察者）叠加内部运营角色时只保留渠道权限：
    // 否则观察者会被叠加 cps.write / cps.admin，范围也放大成全渠道
    const channelMain = canonicalRole === 'cps_channel_user' || canonicalRole === 'cps_channel_viewer';
    const perms = channelMain ? ['cps.read'] : CPS_ROLE_PERMS[user.cps_role];
    perms.forEach(p => { if (!permissions.includes(p)) permissions.push(p); });
  }
  // 独立账号授权仅允许渠道文件导入补建产品，不授予渠道/定价/研究台管理权限。
  if ((canonicalRole === 'cps_channel_user' || user.cps_role === 'channel_user')
      && (user.cps_import_create_product === true || user.cps_import_create_product === 1) && user.cps_channel_id) {
    permissions.push('cps.import_create_product');
  }
  const ASO_ROLE_PERMS = {
    admin: ['aso.read', 'aso.write', 'aso.admin'],
    ops: ['aso.read', 'aso.write'],
    viewer: ['aso.read'],
  };
  if (user.aso_role && ASO_ROLE_PERMS[user.aso_role]) {
    ASO_ROLE_PERMS[user.aso_role].forEach(p => { if (!permissions.includes(p)) permissions.push(p); });
  }
  // 未知角色按最窄的本人范围（失败关闭）：角色表与范围表一一对应，落不到表里的角色不该拿到部门数据
  const scopeConfig = DATA_SCOPE_MAP[canonicalRole] || DATA_SCOPE_MAP.department_member;
  let cpsScopeConfig = scopeConfig;

  // CPS角色叠加时，数据范围必须切换为渠道范围（兼容 role=cps_channel_user 和 cps_role=channel_user）
  if (user.cps_role === 'channel_user' || user.role === 'cps_channel_user' || user.role === 'cps_channel_viewer') {
    // 两种渠道主角色都强制渠道范围（含叠加了内部运营角色的情况）
    cpsScopeConfig = { type: 'cps_channel', value: user.cps_channel_id };
  } else if (user.cps_role === 'admin' || user.cps_role === 'ops') {
    // CPS 叠加权限只扩大 CPS 资源，不得顺带放大全站项目/部门范围。
    cpsScopeConfig = { type: 'all', value: null };
  }

  // 数据范围值注入
  let dataScopeValue = scopeConfig.value;
  if (scopeConfig.type === 'department') {
    dataScopeValue = user.dept_id;
  } else if (scopeConfig.type === 'self') {
    dataScopeValue = user.id;
  } else if (scopeConfig.type === 'cps_channel') {
    dataScopeValue = user.cps_channel_id;
  }

  // CPS 产品级白名单：存 JSON 数组字符串，仅在 CPS 渠道范围内生效。
  // 非法 JSON / 非法元素必须失败关闭，不能把受限账号放大为全产品。
  // 产品白名单只收明确的正整数：true / [7] / 1.9 这类值不能被隐式转成 1 / 7 / 1
  let cpsProductIds = [];
  let cpsProductScopeInvalid = false;
  if (cpsScopeConfig.type === 'cps_channel' && user.cps_product_ids) {
    const parsed = require('../utils/cpsProductIds').parseCpsProductIds(user.cps_product_ids);
    cpsProductIds = parsed.ids;
    cpsProductScopeInvalid = parsed.invalid;
  }

  return {
    userId: user.id,
    username: user.username || user.name,
    role: canonicalRole,
    roleLevel: user.roleLevel,
    permissions,
    dataScopeType: scopeConfig.type,
    dataScopeValue,
    cpsDataScopeType: cpsScopeConfig.type,
    cpsDataScopeValue: cpsScopeConfig.type === 'cps_channel' ? user.cps_channel_id : cpsScopeConfig.value,
    deptId: user.dept_id,
    deptIds: user.dept_id ? [user.dept_id] : [], // 预留 custom 多部门
    cpsProductIds,
    cpsProductScopeInvalid,
    // 只读观察者：接口层屏蔽全部金额字段，只返回订单数
    cpsCountOnly: canonicalRole === 'cps_channel_viewer',
  };
}

/**
 * 在 authenticate 之后使用，给 req.access 注入完整权限信息
 */
async function injectAccessContext(req, res, next) {
  const user = req.user;
  if (!user) return error(res, '未认证', 401, 401);

  req.access = buildAccess(user);
  const scopeConfig = { type: req.access.dataScopeType };

  // 部门/本人范围却没有部门（2026-10 M2）：老写法 `if (req.deptFilter) where.dept_id = …` 会把 null 当成
  // 「看全部」——非全量角色的无部门账号等于拿到了全公司数据。这里失败关闭。
  // 只放行认证自身的几条路径（看自己是谁 / 改密 / 退出），它们不读业务数据。
  // 2026-10-17 生产只读核对：活跃账号里 department/self 范围且 dept_id 为空的 0 个（无部门的只有
  // 2 个 admin、3 个督导（全量范围）与 1 个渠道观察者（cps_channel 范围），都不受影响）。
  if ((scopeConfig.type === 'department' || scopeConfig.type === 'self') && !user.dept_id
      && !SCOPE_EXEMPT_PATHS.has(req.path)) {
    console.warn(`[权限] 拒绝无部门的${scopeConfig.type === 'self' ? '本人' : '部门'}范围账号 user=${user.id} role=${user.role} path=${req.path}`);
    return error(res, '账号尚未分配部门，无法确定可见的数据范围，请联系管理员分配部门后再使用', 403, 403);
  }

  // 向后兼容：同时设 req.deptFilter
  req.deptFilter = scopeConfig.type === 'all' ? null : user.dept_id;

  // 数据可见性模型：scope='all' 的角色(super_admin / supervisor / cps_admin 等)按定义可见全部部门(含
  // type=manager 的袁博组)；scope='department' 的角色只能看自己 dept_id。因此对 type=manager 部门的隔离
  // 只对 dept-scoped 用户有意义(而他们本就看不到其他部门)。若未来要让某个 all-scope 角色也排除袁博组，
  // 需在 buildScopeWhere 里对该角色显式追加 dept_id NOT IN (managerDeptIds)——这是产品语义决策，不在此默认施加。
  // （移除了此前永不填充、且无任何 controller 读取的 req.managerDeptIds 死占位，避免误导。）

  next();
}

/**
 * JWT 认证中间件
 * 验证 token 后，从数据库查询用户最新状态（防止禁用用户旧 token 继续访问）
 */
async function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return error(res, '未提供有效的认证令牌', 401, 401);
  }

  const token = authHeader.substring(7);
  const decoded = verifyToken(token);

  if (!decoded) {
    return error(res, '认证令牌已过期或无效', 401, 401);
  }

  // 从数据库获取用户最新状态，防止禁用用户的旧 token 继续访问
  try {
    const dbUser = await User.findByPk(decoded.id, {
      attributes: ['id', 'username', 'name', 'role', 'dept_id', 'status', 'must_change_password', 'token_version', 'cps_channel_id', 'cps_role', 'aso_role', 'cps_product_ids', 'cps_import_create_product'],
      include: [{ model: Department, attributes: ['id', 'name'] }]
    });

    if (!dbUser) {
      return error(res, '用户不存在', 401, 401);
    }

    if (dbUser.status === 'disabled') {
      return error(res, '账号已被禁用，请联系管理员', 403, 403);
    }

    if (dbUser.status === 'pending') {
      return error(res, '账号待审核，请联系管理员激活', 403, 403);
    }

    const passwordChangeAllowedPaths = new Set([
      '/auth/me',
      '/auth/change-password',
      '/auth/logout'
    ]);
    if (dbUser.must_change_password && !passwordChangeAllowedPaths.has(req.path)) {
      return res.status(403).json({
        code: 403,
        data: null,
        error_type: 'PASSWORD_CHANGE_REQUIRED',
        message: '必须先修改初始密码'
      });
    }

    // token_version 校验：如果数据库中的版本号高于 token 中的，说明密码已被修改或管理员强制重登录
    const tokenVersion = decoded.token_version || 0;
    const dbTokenVersion = dbUser.token_version || 0;
    if (dbTokenVersion > tokenVersion) {
      return error(res, '登录凭证已过期，请重新登录', 401, 401);
    }

    // 使用数据库中的最新角色信息，不完全信任 token 内的 role
    const role = dbUser.role || 'dept_staff';
    const cpsRoles = ['cps_admin', 'cps_ops', 'cps_channel_user'];
    const roleLevel = (role === 'admin' || role === 'super_admin') ? 0 : (role === 'dept_manager' || role === 'dept' || role === 'cps_admin') ? 1 : 2;
    req.user = {
      ...decoded,
      role,
      roleLevel,
      dept_id: dbUser.dept_id,
      cps_channel_id: dbUser.cps_channel_id,
      cps_role: dbUser.cps_role,
      aso_role: dbUser.aso_role,
      cps_product_ids: dbUser.cps_product_ids,
      cps_import_create_product: dbUser.cps_import_create_product,
      name: dbUser.name,
      username: dbUser.username,
      status: dbUser.status,
      must_change_password: dbUser.must_change_password,
    };
    next();
  } catch (err) {
    console.error('认证中间件数据库查询失败:', err);
    // 安全修复：DB 查询失败不再降级到 token 数据，返回 503
    // 降级会让被禁用用户的旧 token 继续生效，安全风险过高
    return error(res, '服务暂时不可用，请稍后重试', 503, 503);
  }
}

/**
 * 权限校验中间件
 * 用法：requirePermission('kpi.create')
 */
function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.access) {
      return error(res, '权限上下文未初始化', 403, 403);
    }
    if (req.access.permissions.includes(permission)) {
      return next();
    }
    return error(res, `需要 ${permission} 权限`, 403, 403);
  };
}

/**
 * 数据范围中间件
 * 用法：applyDataScope('project')
 * 效果：给 req.dataScope 注入 { type, deptId, userId, where }
 */
function applyDataScope(resourceType) {
  return (req, res, next) => {
    if (!req.access) {
      return error(res, '权限上下文未初始化', 403, 403);
    }

    const { dataScopeType, dataScopeValue, cpsDataScopeType, cpsDataScopeValue, deptId, userId, cpsProductIds, cpsCountOnly, cpsProductScopeInvalid } = req.access;
    const isCpsResource = ['cps', 'cps_metric', 'cps_alert'].includes(resourceType);
    // 公司周报含全渠道文字与已生成的图片，无法安全地只裁掉单个渠道。
    if (resourceType === 'weekly_report' && dataScopeType === 'all' && cpsDataScopeType === 'cps_channel') {
      return error(res, '公司周报含全渠道数据，当前账号仅可查看指定渠道', 403, 403);
    }
    if (isCpsResource && cpsProductScopeInvalid) {
      return error(res, 'CPS 产品范围配置损坏，请联系管理员修复', 403, 403);
    }
    const effectiveType = isCpsResource ? (cpsDataScopeType || dataScopeType) : dataScopeType;
    // 渠道范围必须有自己的渠道 id：不能回退到部门 id / 用户 id（否则会读到同编号渠道的数据）
    if (isCpsResource && effectiveType === 'cps_channel' && !cpsDataScopeValue) {
      return error(res, 'CPS 渠道账号未绑定渠道，禁止访问渠道数据', 403, 403);
    }
    const effectiveValue = isCpsResource ? (cpsDataScopeType ? cpsDataScopeValue : dataScopeValue) : dataScopeValue;
    const scope = { type: effectiveType, value: effectiveValue, deptId, userId, productIds: cpsProductIds };

    // 统一从单一事实源 buildScopeWhere 构造 where：
    // auth / ai / export 全路径复用同一逻辑，杜绝某条路径漏过滤造成越权。
    // 行为与旧 switch 完全一致；未知范围 / 未绑定渠道一律抛错 → 此处转 403 安全拒绝。
    let scopeWhere;
    try {
      scopeWhere = buildScopeWhere(resourceType, scope);
    } catch (err) {
      return error(res, err.message || '数据范围配置异常，请联系管理员', 403, 403);
    }

    req.dataScope = {
      type: effectiveType,
      value: effectiveValue,
      deptId,
      userId,
      productIds: cpsProductIds,
      countOnly: cpsCountOnly,
      // 打范围标记：消费 req.dataScope.where 的查询会被全局守卫认作「已收窄」（不改变 SQL）
      where: markScoped(scopeWhere)
    };

    next();
  };
}

/**
 * 管理员权限校验（兼容旧接口）
 */
function requireAdmin(req, res, next) {
  if (req.access && req.access.role === 'super_admin') return next();
  if (req.user && req.user.roleLevel === 0) return next();
  return error(res, '需要管理员权限', 403, 403);
}

/**
 * 校验 CPS 渠道账号 payload 合法性
 * 渠道账号必须绑定 cps_channel_id
 */
function validateCpsUserPayload(payload) {
  const isChannel = payload.role === 'cps_channel_user' || payload.role === 'cps_channel_viewer' || payload.cps_role === 'channel_user';
  if (isChannel && !payload.cps_channel_id) {
    return 'CPS渠道账号必须绑定渠道';
  }
  return null;
}

module.exports = {
  authenticate,
  injectAccessContext,
  requirePermission,
  applyDataScope,
  requireAdmin,
  validateCpsUserPayload,
  buildAccess,
  ROLE_PERMISSIONS,
  ROLE_COMPAT
};
