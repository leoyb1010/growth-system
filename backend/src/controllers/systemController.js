/**
 * 系统自检类只读接口（管理员）。
 */
const { success } = require('../utils/response');
const scopeGuard = require('../utils/scopeGuard');

/** GET /api/system/scope-guard —— 数据范围守卫计数（进程内，重启清零） */
function getScopeGuard(req, res) {
  return success(res, scopeGuard.snapshot());
}

module.exports = { getScopeGuard };
