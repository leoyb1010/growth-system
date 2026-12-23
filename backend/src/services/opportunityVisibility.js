/**
 * 商机记录可见性（单一事实源）
 * ------------------------------------------------------------------
 * 商机台账列表、AI 助理工具、工作日报、闭环页都走这里，避免各处各判一套：
 *   · 记录所属项目必须在调用人范围内；
 *   · internal（内部延展）：推理用到的项目（context_project_ids）必须全部在范围内，
 *     来源不明的旧记录对非全范围账号不给；
 *   · intel（CPS 研究台情报）：只有内部经营角色可读（要 cps.read 且不是渠道侧 / 只读观察者），
 *     与研究台接口同一道门。
 */
function parseIds(raw) {
  let ids = raw;
  if (typeof ids === 'string') { try { ids = JSON.parse(ids); } catch (_) { ids = null; } }
  return Array.isArray(ids) ? ids.map(Number) : null;
}

/** 内部经营角色：非渠道侧 + 有 cps.read */
function isCpsInternal(access) {
  const a = access || {};
  if (a.dataScopeType === 'cps_channel' || a.cpsDataScopeType === 'cps_channel' || a.cpsCountOnly === true) return false;
  const perms = Array.isArray(a.permissions) ? a.permissions : [];
  return perms.includes('*') || perms.includes('cps.read');
}

/**
 * @param {object} row 商机记录（raw 或实例）
 * @param {{allScope: boolean, allowedIds: Set<number>, cpsInternal: boolean}} ctx
 */
function isVisible(row, { allScope, allowedIds, cpsInternal }) {
  if (!allowedIds.has(Number(row.project_id))) return false;
  if (row.source_type === 'intel') return !!cpsInternal;
  if (row.source_type !== 'internal' || allScope) return true;
  const ids = parseIds(row.context_project_ids);
  return !!ids && ids.length > 0 && ids.includes(Number(row.project_id))
    && ids.every((id) => Number.isInteger(id) && id > 0 && allowedIds.has(id));
}

function filterVisible(rows, ctx) {
  return rows.filter((r) => isVisible(r, ctx));
}

module.exports = { isVisible, filterVisible, isCpsInternal, parseIds };
