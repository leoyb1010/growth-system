const { buildScopeWhere } = require('./scopeWhere');

// Consume resolved authorization metadata, never infer wider access from a role.
function scopeFromRequest(req) {
  const scope = {
    type: req.dataScope?.type ?? req.access?.dataScopeType,
    value: req.dataScope?.value ?? req.access?.dataScopeValue ?? null,
    deptId: req.dataScope?.deptId ?? req.access?.deptId ?? req.user?.dept_id ?? -1,
    userId: req.dataScope?.userId ?? req.access?.userId ?? req.user?.id ?? -1,
    userName: req.user?.name || null,
  };
  projectWhere(scope); // Missing or invalid scope fails before any query/provider work.
  return scope;
}

function projectWhere(scope) {
  return buildScopeWhere('project', scope);
}

module.exports = { scopeFromRequest, projectWhere };
