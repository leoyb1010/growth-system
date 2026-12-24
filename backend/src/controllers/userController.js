const bcrypt = require('bcryptjs');
const { User, Department } = require('../models');
const { success, error } = require('../utils/response');
const { logAudit } = require('../services/auditLogService');
const { validateCpsUserPayload, ROLE_COMPAT } = require('../middleware/auth');
const { validatePasswordStrength } = require('../utils/passwordPolicy');
const { revokeAllUserTokens } = require('../services/refreshTokenService');
const { parseCpsProductIds } = require('../utils/cpsProductIds');

function validAsoRole(value) {
  return value == null || value === '' || ['admin', 'ops', 'viewer'].includes(value);
}

// 账号和部门都按「先锁账号、再改部门」的顺序写。SQLite 在读资格前取得写锁。
async function updateWithDepartments(user, patch, disable = false) {
  return User.sequelize.transaction({ type: 'IMMEDIATE' }, async transaction => {
    const locked = await User.findByPk(user.id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!locked || ['role', 'cps_role', 'dept_id', 'cps_channel_id', 'status'].some(k => locked[k] !== user[k])) {
      return '账号信息已变化，请刷新后再试';
    }
    if (disable) patch = { status: 'disabled', token_version: (locked.token_version || 0) + 1 };
    const next = { ...locked.toJSON() };
    for (const [key, value] of Object.entries(patch)) if (value !== undefined) next[key] = value;
    const unlink = !require('../utils/recipientEligibility').canBeDeptManager(next);
    const where = { manager_user_id: user.id };
    if (unlink && next.status !== 'active' && await Department.findOne({ where, attributes: ['id'], transaction })) {
      return '该账号仍是部门负责人，请先在部门设置里更换负责人再停用';
    }
    await locked.update(patch, { transaction });
    if (unlink) await Department.update({ manager_user_id: null }, { where, transaction });
    return null;
  });
}

// department_manager / department_member 的数据范围完全由 dept_id 决定。
// 建出 dept_id=NULL 的部门角色，会让全仓 `if (req.deptFilter) where.dept_id = ...` 这类写法
// 整片跳过过滤：projects 拿到全部项目、季度 GMV 按公司口径返回、周报覆盖全公司共享行。
// 根因是 auth.js 把「全量管理员」和「部门角色但没配部门」编码成了同一个 null，
// 在能改动的最外层入口先堵死，别让这种账号被造出来。
function requireDeptForScopedRole(role, deptId) {
  const canonical = ROLE_COMPAT[role] || role;
  if (canonical !== 'department_manager' && canonical !== 'department_member') return null;
  if (deptId === undefined || deptId === null || deptId === '') {
    return '部门负责人 / 部门成员必须指定所属部门，否则该账号会绕过部门数据隔离';
  }
  return null;
}

// CPS 产品白名单：入库统一存 JSON 数组字符串；空数组/空值一律存 null（= 不额外限制）。
// 返回 INVALID 表示格式非法，由调用方转 400——绝不静默丢弃，否则会把「限制」误存成「不限制」。
const INVALID = Symbol('invalid_cps_product_ids');
function normalizeCpsProductIds(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  let arr = raw;
  if (typeof raw === 'string') {
    try { arr = JSON.parse(raw); } catch (e) { return INVALID; }
  }
  if (!Array.isArray(arr)) return INVALID;
  const { ids, invalid } = parseCpsProductIds(arr);
  if (invalid) return INVALID;
  return ids.length ? JSON.stringify(ids) : null;
}

/**
 * 获取用户列表（管理员）
 * GET /api/users
 */
async function getUsers(req, res) {
  try {
    const users = await User.findAll({
      include: [{ model: Department, attributes: ['id', 'name'] }],
      attributes: { exclude: ['password_hash'] },
      order: [['id', 'ASC']]
    });
    success(res, users);
  } catch (err) {
    console.error('获取用户列表失败:', err);
    error(res, '获取用户列表失败', 1, 500);
  }
}

/**
 * 创建用户（管理员）
 * POST /api/users
 */
async function createUser(req, res) {
  try {
    const { username, name, role, dept_id, cps_channel_id, cps_role, aso_role, cps_product_ids, cps_import_create_product, email, mobile, status, must_change_password, password } = req.body;
    if (!validAsoRole(aso_role)) return error(res, 'ASO 角色无效', 400, 400);

    if (!username || !name || !password) {
      return error(res, '用户名、姓名和密码不能为空');
    }

    if (cps_import_create_product !== undefined && typeof cps_import_create_product !== 'boolean') {
      return error(res, '导入自动建产品权限必须为布尔值', 400, 400);
    }
    const productScope = normalizeCpsProductIds(cps_product_ids);
    if (productScope === INVALID) return error(res, 'CPS产品白名单格式不正确，应为产品ID数组', 400, 400);

    const passwordError = validatePasswordStrength(password);
    if (passwordError) return error(res, passwordError);

    const cpsValidationError = validateCpsUserPayload(req.body);
    if (cpsValidationError) return error(res, cpsValidationError, 400, 400);

    const deptRequiredError = requireDeptForScopedRole(role || 'dept', dept_id);
    if (deptRequiredError) return error(res, deptRequiredError, 400, 400);
    if (['cps_channel_user', 'cps_channel_viewer'].includes(role) && ['admin', 'ops'].includes(cps_role)) {
      return error(res, '渠道账号不能叠加 CPS 内部运营角色', 400, 400);
    }

    const existing = await User.findOne({ where: { username } });
    if (existing) {
      return error(res, '用户名已存在');
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({
      username,
      name,
      role: role || 'dept',
      dept_id: dept_id || null,
      cps_channel_id: cps_channel_id || null,
      cps_role: cps_role || null,
      aso_role: aso_role || null,
      cps_product_ids: productScope,
      cps_import_create_product: cps_import_create_product === true,
      email: email || null,
      mobile: mobile || null,
      status: status || 'active',
      must_change_password: must_change_password !== undefined ? !!must_change_password : true,
      password_hash: passwordHash
    });

    const result = await User.findByPk(user.id, {
      include: [{ model: Department, attributes: ['id', 'name'] }],
      attributes: { exclude: ['password_hash'] }
    });

    await logAudit('users', user.id, 'create', { id: req.user.id, name: req.user.name || req.user.username }, null, result.toJSON());

    success(res, result, '用户创建成功');
  } catch (err) {
    console.error('创建用户失败:', err);
    error(res, '创建用户失败', 1, 500);
  }
}

/**
 * 更新用户（管理员）
 * PUT /api/users/:id
 */
async function updateUser(req, res) {
  try {
    const { id } = req.params;
    const { name, role, dept_id, cps_channel_id, cps_role, aso_role, cps_product_ids, cps_import_create_product, email, mobile, status, must_change_password } = req.body;
    if (!validAsoRole(aso_role)) return error(res, 'ASO 角色无效', 400, 400);

    if (cps_import_create_product !== undefined && typeof cps_import_create_product !== 'boolean') {
      return error(res, '导入自动建产品权限必须为布尔值', 400, 400);
    }
    const user = await User.findByPk(id);
    if (!user) {
      return error(res, '用户不存在');
    }

    // 渠道绑定校验按「合并后的账号」判：只传部分字段时不能绕过（例如只清空渠道、不传 cps_role）
    const cpsValidationError = validateCpsUserPayload({
      role: role !== undefined ? role : user.role,
      cps_role: cps_role !== undefined ? cps_role : user.cps_role,
      cps_channel_id: cps_channel_id !== undefined ? cps_channel_id : user.cps_channel_id,
    });
    // 渠道主角色不能叠加内部运营角色（观察者 + 运营 = 权限放大）；要内部权限就换主角色
    const nextMainRole = role !== undefined ? role : user.role;
    const nextCpsRole = cps_role !== undefined ? cps_role : user.cps_role;
    if (['cps_channel_user', 'cps_channel_viewer'].includes(nextMainRole) && ['admin', 'ops'].includes(nextCpsRole)) {
      return error(res, '渠道账号不能叠加 CPS 内部运营角色', 400, 400);
    }
    if (cpsValidationError) return error(res, cpsValidationError, 400, 400);

    // 主管理员账号保护（2026-09-02 审计 L-5）：deleteUser / disableUser 早就堵了这条，
    // 唯独 PUT /users/:id 没堵——持 user.update 的人一步就能把系统唯一的超管降级或禁用，
    // 之后没人能再改回来（改回来同样需要管理员权限）。角色与状态在这里一律拒绝。
    if (user.username === 'admin') {
      if (role !== undefined && role !== user.role) {
        return error(res, '不能修改管理员账号的角色', 400, 400);
      }
      if (status !== undefined && status !== user.status) {
        return error(res, '不能修改管理员账号的状态（禁用/停用）', 400, 400);
      }
    }

    // 改角色/改部门同样要守住：把一个已有账号改成「部门角色 + 无部门」，
    // 与直接创建这样的账号是同一个洞。未传的字段沿用原值再判。
    const nextRole = role !== undefined ? role : user.role;
    const nextDeptId = dept_id !== undefined ? dept_id : user.dept_id;
    const deptRequiredError = requireDeptForScopedRole(nextRole, nextDeptId);
    if (deptRequiredError) return error(res, deptRequiredError, 400, 400);

    // 未传该字段时保持原值不动（避免编辑其他信息时把产品白名单清空导致权限意外放大）
    let productScope;
    if (cps_product_ids !== undefined) {
      productScope = normalizeCpsProductIds(cps_product_ids);
      if (productScope === INVALID) return error(res, 'CPS产品白名单格式不正确，应为产品ID数组', 400, 400);
    }

    const oldValues = user.toJSON();
    const updateData = { name, role, dept_id };
    if (cps_channel_id !== undefined) updateData.cps_channel_id = cps_channel_id || null;
    if (cps_role !== undefined) updateData.cps_role = cps_role || null;
    if (aso_role !== undefined) updateData.aso_role = aso_role || null;
    if (productScope !== undefined) updateData.cps_product_ids = productScope;
    if (cps_import_create_product !== undefined) updateData.cps_import_create_product = cps_import_create_product;
    if (email !== undefined) updateData.email = email || null;
    if (mobile !== undefined) updateData.mobile = mobile || null;
    if (status !== undefined) updateData.status = status;
    if (must_change_password !== undefined) updateData.must_change_password = must_change_password;
    const conflict = await updateWithDepartments(user, updateData);
    if (conflict) return error(res, conflict, 400, 400);

    const result = await User.findByPk(id, {
      include: [{ model: Department, attributes: ['id', 'name'] }],
      attributes: { exclude: ['password_hash'] }
    });

    await logAudit('users', user.id, 'update', { id: req.user.id, name: req.user.name || req.user.username }, oldValues, result.toJSON());

    success(res, result, '用户更新成功');
  } catch (err) {
    console.error('更新用户失败:', err);
    error(res, '更新用户失败', 1, 500);
  }
}

/**
 * 删除用户（管理员）
 * DELETE /api/users/:id
 */
async function deleteUser(req, res) {
  try {
    const { id } = req.params;
    const user = await User.findByPk(id);

    if (!user) {
      return error(res, '用户不存在');
    }

    if (user.username === 'admin') {
      return error(res, '不能删除管理员账号');
    }
    const oldValues = user.toJSON();
    // 软删除：改为禁用而非物理删除，保留数据完整性
    const conflict = await updateWithDepartments(user, {}, true);
    if (conflict) return error(res, conflict, 400, 400);
    await revokeAllUserTokens(user.id, 'disabled');
    await logAudit('users', id, 'delete', { id: req.user.id, name: req.user.name || req.user.username }, oldValues, { soft_delete: true });
    success(res, null, '用户已禁用（软删除）');
  } catch (err) {
    console.error('删除用户失败:', err);
    error(res, '删除用户失败', 1, 500);
  }
}

/**
 * 管理员重置他人密码
 * POST /api/users/:id/reset-password
 * 仅管理员可用，不要求旧密码，设置 must_change_password = true
 */
async function resetPassword(req, res) {
  try {
    const { id } = req.params;
    const { new_password } = req.body;

    const passwordError = validatePasswordStrength(new_password);
    if (passwordError) return error(res, passwordError);

    const user = await User.findByPk(id);
    if (!user) {
      return error(res, '用户不存在');
    }

    const newHash = await bcrypt.hash(new_password, 10);
    const oldValues = user.toJSON();
    await user.update({ password_hash: newHash, must_change_password: true, token_version: (user.token_version || 0) + 1 });
    await revokeAllUserTokens(user.id, 'password');

    await logAudit('users', user.id, 'update', { id: req.user.id, name: req.user.name }, oldValues, { reset_password: true });

    success(res, null, '密码重置成功');
  } catch (err) {
    console.error('重置密码失败:', err);
    error(res, '重置密码失败', 1, 500);
  }
}

/**
 * 启用用户
 * POST /api/users/:id/enable
 */
async function enableUser(req, res) {
  try {
    const { id } = req.params;
    const user = await User.findByPk(id);
    if (!user) return error(res, '用户不存在');

    const oldValues = user.toJSON();
    await user.update({ status: 'active' });

    await logAudit('users', user.id, 'update', { id: req.user.id, name: req.user.name }, oldValues, { status: 'active' });

    success(res, null, '用户已启用');
  } catch (err) {
    console.error('启用用户失败:', err);
    error(res, '启用用户失败', 1, 500);
  }
}

/**
 * 禁用用户
 * POST /api/users/:id/disable
 */
async function disableUser(req, res) {
  try {
    const { id } = req.params;
    const user = await User.findByPk(id);
    if (!user) return error(res, '用户不存在');

    if (user.username === 'admin') {
      return error(res, '不能禁用超级管理员账号');
    }
    const oldValues = user.toJSON();
    const conflict = await updateWithDepartments(user, {}, true);
    if (conflict) return error(res, conflict, 400, 400);
    await revokeAllUserTokens(user.id, 'disabled');

    await logAudit('users', user.id, 'update', { id: req.user.id, name: req.user.name }, oldValues, { status: 'disabled' });

    success(res, null, '用户已禁用');
  } catch (err) {
    console.error('禁用用户失败:', err);
    error(res, '禁用用户失败', 1, 500);
  }
}

/**
 * GET /api/users/options — 轻量用户选项
 * 非管理员只能看到本部门成员，管理员看全部
 */
async function getUserOptions(req, res) {
  try {
    const access = req.access;
    // 失败关闭：没有访问上下文一律不给，不能退回「无过滤」
    if (!access) return error(res, '权限上下文未初始化', 403, 403);

    const where = { status: 'active' };
    // 非管理员只返回本部门；部门为空（如外部渠道账号 dept_id IS NULL）时返回空数组——
    // 「deptId 为空就跳过过滤」等于把全公司姓名 + 登录名抖给无部门账号。
    // 判「是不是全量范围」要看 dataScopeType，不能看 role 名字：
    // 督导(supervisor)在 DATA_SCOPE_MAP 里就是 type:'all' 且 dept_id 为空（生产有 3 个这样的账号），
    // 按 role 白名单判会让它们过了权限门却拿到空数组。
    if (access.dataScopeType !== 'all') {
      if (!access.deptId) return success(res, []);
      where.dept_id = access.deptId;
    }
    const users = await User.findAll({
      where,
      attributes: ['id', 'name', 'username', 'dept_id', 'role'],
      order: [['id', 'ASC']]
    });
    success(res, users);
  } catch (err) {
    console.error('获取用户选项失败:', err);
    error(res, '获取用户选项失败', 1, 500);
  }
}

module.exports = {
  getUsers, createUser, updateUser, deleteUser, resetPassword, enableUser, disableUser, getUserOptions
};
