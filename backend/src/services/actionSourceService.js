const { ProjectOpportunity, ProjectHealthCheck } = require('../models');
const { buildAccess } = require('../middleware/auth');
const { canReadCompanyDigest } = require('../utils/recipientEligibility');
const opportunities = require('./opportunityVisibility');

// 派发与转派都要以接收者的项目范围复核原始证据，不能借用创建人的可见范围。
async function canReadActionSource(user, item, source) {
  if (item.source_type === 'weekly_insight') return canReadCompanyDigest(user);
  if (!['opportunity', 'health_check'].includes(item.source_type)) return true;
  const a = buildAccess(user);
  if (!a.permissions.includes('project.read') || (a.dataScopeType !== 'all' && !a.deptId)) return false;
  const scope = { type: a.dataScopeType, value: a.dataScopeValue, deptId: a.deptId, userId: a.userId, userName: user.name };
  const health = require('./projectHealthCheckService');
  const isOpportunity = item.source_type === 'opportunity';
  const model = isOpportunity ? ProjectOpportunity : ProjectHealthCheck;
  const row = source || (item.source_id && await model.findByPk(item.source_id));
  if (!row) return false;
  const allowedIds = await health.allowedProjectIdSet(scope);
  if (!allowedIds.has(Number(row.project_id))) return false;
  if (isOpportunity) {
    return opportunities.isVisible(row, { allScope: scope.type === 'all', allowedIds, cpsInternal: opportunities.isCpsInternal(a) });
  }
  if (scope.type === 'all') return true;
  try {
    return health.contextVisibleIn(JSON.parse(row.result_json), allowedIds, row.generated_by);
  } catch {
    return false;
  }
}

// 查询一次原始类型。缺失来源的商机也不能把标题当作内部数据。
async function externalActionSources(actions) {
  const ids = actions.filter(a => a.source_type === 'opportunity').map(a => Number(a.source_id));
  const map = new Map(ids.map(id => [id, 'unknown']));
  if (ids.length) {
    const rows = await ProjectOpportunity.findAll({ where: { id: ids }, attributes: ['id', 'source_type'], raw: true });
    for (const r of rows) {
      if (['intel', 'internal'].includes(r.source_type)) map.delete(Number(r.id));
      else map.set(Number(r.id), r.source_type || 'unknown');
    }
  }
  return a => a.source_type === 'opportunity' ? map.get(Number(a.source_id)) : undefined;
}

module.exports = { canReadActionSource, externalActionSources };
