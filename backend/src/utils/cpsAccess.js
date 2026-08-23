const { Op } = require('sequelize');

const SENSITIVE_USERNAMES = (process.env.CPS_RESEARCH_SENSITIVE_USERS || 'liuziting,suzehong')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

const METRIC_SENSITIVE_FIELDS = new Set([
  'spend_amount',
  'boost_cost',
  'our_share_rate',
  'share_rate',
  'fee_rate',
]);

function canSeeCpsSensitive(req) {
  const access = req?.access || {};
  if (access.dataScopeType === 'cps_channel' || access.cpsDataScopeType === 'cps_channel') return false;
  if (access.cpsCountOnly) return false;
  if (['admin', 'super_admin'].includes(access.role)) return true;
  return SENSITIVE_USERNAMES.includes(String(access.username || ''));
}

function requireScopeWhere(req) {
  if (!req?.dataScope || !req.dataScope.where) {
    const err = new Error('CPS 数据范围未初始化');
    err.scopeError = true;
    throw err;
  }
  return req.dataScope.where;
}

function mergeScopeWhere(req, where = {}) {
  return { ...where, ...requireScopeWhere(req) };
}

function valuesFromCondition(condition) {
  if (condition == null) return null;
  if (Array.isArray(condition)) return condition.map(Number).filter(Number.isFinite);
  if (typeof condition === 'object') {
    const values = Object.getOwnPropertySymbols(condition)
      .map((symbol) => condition[symbol])
      .find(Array.isArray);
    return values ? values.map(Number).filter(Number.isFinite) : null;
  }
  const value = Number(condition);
  return Number.isFinite(value) ? [value] : null;
}

function assertPayloadInScope(req, payload = {}) {
  const scope = requireScopeWhere(req);
  for (const key of ['channel_id', 'product_id']) {
    const allowed = valuesFromCondition(scope[key]);
    if (!allowed || !allowed.length) continue;
    const value = Number(payload[key]);
    if (!Number.isFinite(value) || !allowed.includes(value)) {
      const err = new Error(key === 'channel_id' ? '无权操作其他渠道的数据' : '无权操作未授权产品的数据');
      err.scopeError = true;
      throw err;
    }
  }
}

function scopeFilters(req) {
  const scope = requireScopeWhere(req);
  const channels = valuesFromCondition(scope.channel_id);
  const products = valuesFromCondition(scope.product_id);
  return {
    channel_ids: channels?.length ? channels.join(',') : undefined,
    product_ids: products?.length ? products.join(',') : undefined,
  };
}

function applyScopeFilters(req, query = {}) {
  const result = { ...query };
  const filters = scopeFilters(req);
  if (filters.channel_ids) result.channel_ids = filters.channel_ids;
  if (filters.product_ids) result.product_ids = filters.product_ids;
  return result;
}

function maskMetricSensitive(data, allowed, top = true) {
  if (allowed) return data;
  if (Array.isArray(data)) return data.map((item) => maskMetricSensitive(item, false, false));
  if (!data || typeof data !== 'object' || data instanceof Date) return data;
  const output = {};
  for (const [key, value] of Object.entries(data)) {
    output[key] = METRIC_SENSITIVE_FIELDS.has(key) ? null : maskMetricSensitive(value, false, false);
  }
  if (top) output._sensitive_masked = true;
  return output;
}

function maskSnapshotPayload(snapshot, allowed) {
  if (allowed) return snapshot;
  const json = snapshot && typeof snapshot.toJSON === 'function' ? snapshot.toJSON() : { ...snapshot };
  if (typeof json.payload_json === 'string') {
    try {
      json.payload_json = JSON.stringify(maskMetricSensitive(JSON.parse(json.payload_json), false));
    } catch (_) {
      json.payload_json = null;
    }
  }
  return json;
}

module.exports = {
  SENSITIVE_USERNAMES,
  canSeeCpsSensitive,
  requireScopeWhere,
  mergeScopeWhere,
  assertPayloadInScope,
  scopeFilters,
  applyScopeFilters,
  maskMetricSensitive,
  maskSnapshotPayload,
  _internal: { valuesFromCondition, METRIC_SENSITIVE_FIELDS },
};
