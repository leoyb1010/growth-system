/**
 * 数据范围 where 构造 —— 单一事实源
 * ------------------------------------------------------------------
 * 背景：项目里「根据用户数据范围拼 where」的逻辑此前散落在
 *   - middleware/auth.js (applyDataScope)
 *   - ai/services/aiContextService.js (buildScopeWhere)
 *   - 各 controller / exportService 局部实现
 * 多处实现极易在某条路径（尤其导出）漏掉过滤造成越权。
 *
 * 本模块把「范围 → where」收敛为一个纯函数，所有读/写/删/导出路径统一复用。
 *
 * scope 形如：{ type, value, deptId, userId, userName, deptUserIds, deptProjectIds, productIds }
 *   type: 'all' | 'department' | 'self' | 'cps_channel'
 *
 * ── 资源形态（由建表结构决定，改表必须同步改这里） ──────────────────────
 *  A. 有 dept_id 列：project / kpi / performance / monthly_task / achievement /
 *     dashboard / weekly_report / search / import 等，部门范围直接按列过滤。
 *  B. 无 dept_id 列：action_item / risk_register（见 models/index.js 建表）。这两张表的归属
 *     靠 owner_id / created_by（风险另有 project_id），部门范围没法用单列表达，需要调用方把
 *     本部门的 user / project id 集合通过 scope.deptUserIds / scope.deptProjectIds 传进来；
 *     没传就失败关闭（返回 { id: -1 } 空集），绝不退回「无过滤」。
 *  C. 别名 export：一个路由入口对应五张表，applyDataScope('export') 只用来注入 type/deptId/userId；
 *     真正的 where 由 exportController 按模块换成具体资源类型后再调用本函数生成。
 *     别名本身的 self 范围返回空集（不知道该用哪组归属列时不能退回 dept_id）。
 *
 * ── 迁移方向 ──────────────────────────────────────────────────────────
 * 各 controller 目前多数仍在用 req.deptFilter + 本地 self 分支自拼 where。目标是逐个改为
 * 消费 buildScopeWhere（或 req.dataScope.where），一次只迁一个模块并补测试；
 * 迁到无 dept_id 列的资源（形态 B）时，必须同时把 deptUserIds/deptProjectIds 查出来传进来，
 * 否则部门经理会看到空列表（失败关闭，不会越权）。
 */

const { Op } = require('sequelize');

// 无 dept_id 列的资源：部门范围不能按列过滤（见文件头形态 B）
const NO_DEPT_COLUMN = new Set(['action_item', 'risk_register']);

// 别名资源（形态 C）：一个入口对多张表，本函数不知道该用哪组归属列。
// 部门范围各表都有 dept_id，按列过滤没问题；self 范围则必须失败关闭——
// 退回「只按 dept_id」会把本人范围放大成整个部门（导出越权就是这么来的）。
// 正确用法：调用方先把别名换成具体资源类型（见 exportController.MODULE_RESOURCE）再调本函数。
const ALIAS_RESOURCES = new Set(['export']);

// self 范围的归属列。与各列表接口口径必须一一对应，改一处必须改另一处：
//   project      ↔ projectController.applyProjectRoleFilter
//   monthly_task ↔ monthlyTaskController.getMonthlyTasks
//   achievement  ↔ achievementController.getAchievements
//   action_item / risk_register ↔ actionItemController / riskRegisterController
// owner_name 是 V4 之前的过渡兼容列，只有调用方给了 userName 才追加（没给就只按 id 收，更窄不更宽）。
const SELF_OWNER_CLAUSES = {
  project: (userId, userName) => {
    const or = [{ owner_user_id: userId }, { creator_id: userId }, ...require('./projectMembers').memberLikeClauses(userId)];
    if (userName) or.push({ owner_name: userName });
    return or;
  },
  monthly_task: (userId, userName) => {
    const or = [{ creator_id: userId }];
    if (userName) or.push({ owner_name: userName });
    return or;
  },
  achievement: (userId, userName) => {
    const or = [{ creator_id: userId }];
    if (userName) or.push({ owner_name: userName });
    return or;
  },
  action_item: (userId) => [{ owner_id: userId }, { created_by: userId }],
  risk_register: (userId) => [{ owner_id: userId }, { created_by: userId }],
};

function normalizeIdList(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map(Number).filter((n) => Number.isInteger(n) && n > 0);
}

/**
 * 部门范围 where：有 dept_id 列直接按列过滤；没有的走 id 集合，取不到集合就返回空集。
 */
function departmentWhere(resourceType, scope) {
  if (!NO_DEPT_COLUMN.has(resourceType)) return { dept_id: scope.deptId };

  const userIds = normalizeIdList(scope.deptUserIds);
  const projectIds = normalizeIdList(scope.deptProjectIds);
  const clauses = [];
  if (userIds.length) {
    clauses.push({ owner_id: { [Op.in]: userIds } }, { created_by: { [Op.in]: userIds } });
  }
  if (resourceType === 'risk_register' && projectIds.length) {
    clauses.push({ project_id: { [Op.in]: projectIds } });
  }
  return clauses.length ? { [Op.or]: clauses } : { id: -1 };
}

/**
 * @param {string} resourceType  资源类型：project / action_item / risk_register / cps / cps_metric / cps_alert / kpi / performance / ...
 * @param {object} scope         { type, value, deptId, userId, userName, deptUserIds, deptProjectIds }
 * @returns {object} sequelize where 片段（可直接展开进 where）
 * @throws {Error}  当 scope.type 未知时抛错（调用方应转 403），避免「未知范围被当成无过滤」造成越权
 */
function buildScopeWhere(resourceType, scope) {
  if (!scope || !scope.type) {
    const err = new Error('数据范围未初始化');
    err.scopeError = true;
    return throwScope(err);
  }

  const { type, value, deptId, userId } = scope;
  const where = {};

  switch (type) {
    case 'all':
      // 不加任何过滤
      return where;

    case 'department':
      return departmentWhere(resourceType, scope);

    case 'self': {
      if (ALIAS_RESOURCES.has(resourceType)) return { id: -1 };
      if (!NO_DEPT_COLUMN.has(resourceType)) where.dept_id = deptId;
      const ownerClauses = SELF_OWNER_CLAUSES[resourceType];
      if (ownerClauses) where[Op.or] = ownerClauses(userId, scope.userName);
      // 其它资源（kpi/performance 等无 owner 列）仅按 dept_id 约束
      return where;
    }

    case 'cps_channel':
      if (!value) {
        const err = new Error('当前账号未绑定CPS渠道，禁止访问渠道数据');
        err.scopeError = true;
        return throwScope(err);
      }
      if (['cps', 'cps_metric', 'cps_alert'].includes(resourceType)) {
        where.channel_id = value;
        // 产品级白名单：在渠道范围之上再收窄到指定产品（如只看「三合一」系列）。
        // 为空 = 不额外限制，保持既有渠道账号行为不变。cps_alert 同样有 product_id 列。
        if (Array.isArray(scope.productIds) && scope.productIds.length) {
          where.product_id = { [Op.in]: scope.productIds };
        }
      } else {
        // 渠道账号读非 CPS 资源时退回部门范围（同样区分有无 dept_id 列）
        return departmentWhere(resourceType, scope);
      }
      return where;

    default: {
      const err = new Error('数据范围配置异常，请联系管理员');
      err.scopeError = true;
      return throwScope(err);
    }
  }
}

function throwScope(err) {
  throw err;
}

/* ── 范围标记（2026-10 M2 全局守卫） ─────────────────────────────────────
 * 经过本模块收窄的 where 打一个**可枚举的 Symbol 键**：
 *   · 对象展开 `{ ...where }` / Object.assign / sequelize 内部 cloneDeep 都会带着它走；
 *   · sequelize 生成 SQL 时只认 Op.* 这批 Symbol（utils.getOperators 过滤），其余 Symbol 一律忽略，
 *     所以标记**不改变任何查询**（test/scopeGuard.test.js 有 SQL 对照）。
 * 全局守卫（utils/scopeGuard.js）据此区分「走过数据范围」与「裸查询」。
 * buildScopeWhere 本身保持纯函数、不打标记（其单测按 deepStrictEqual 比对形状）；
 * 需要被守卫认作「已收窄」的路径用 scopedWhere / markScoped。
 */
const SCOPE_MARK = Symbol.for('growth.scopeWhere');

function markScoped(where) {
  if (where && typeof where === 'object') where[SCOPE_MARK] = true;
  return where;
}

function isScopedWhere(where) {
  return !!(where && typeof where === 'object' && where[SCOPE_MARK] === true);
}

/** buildScopeWhere + 打标记 */
function scopedWhere(resourceType, scope) {
  return markScoped(buildScopeWhere(resourceType, scope));
}

/**
 * 从请求取数据范围（applyDataScope 注入的 req.dataScope）。缺失 → 抛 scopeError（调用方转 403），
 * 绝不退回「无过滤」——这正是 actionItem / riskRegister / aiController 旧写法 `!scope → {}` 的洞。
 */
function requestScope(req, extra = {}) {
  const ds = req && req.dataScope;
  if (!ds || !ds.type) {
    const err = new Error('数据范围未初始化，已拒绝访问');
    err.scopeError = true;
    throw err;
  }
  return {
    type: ds.type,
    value: ds.value,
    deptId: ds.deptId,
    userId: ds.userId != null ? ds.userId : (req.user && req.user.id),
    userName: (req.user && (req.user.name || req.user.username)) || undefined,
    productIds: ds.productIds,
    ...extra,
  };
}

module.exports = { buildScopeWhere, scopedWhere, markScoped, isScopedWhere, requestScope, SCOPE_MARK };
