/**
 * KPI 历史值还原（环比数据源）
 * ------------------------------------------------------------------
 * 背景：kpis 表存的是「季度累计」单行，每次录入直接覆盖 actual，没有时间序列。
 * 周报的「本周新增」此前靠【上一份周报的快照】做差，问题很大：
 *   · 漏发一周 → 差值实际跨了两周，却仍标成「较上周」，环比被放大；
 *   · 一周内重复生成 / 历史脏数据(14 天跨度、重复周) → 基线取错；
 *   · 跨季度直接没有环比；
 *   · 报告被删或重建 → 历史环比全部失真。
 *
 * 现改为【从数据还原】：audit_logs 完整记录了每次 KPI 修改的 old_values/new_values，
 * 以当前值为起点向前回放，即可还原任意时点的 actual。环比 = 周末值 − 周初值，
 * 与「有没有生成过上一份周报」彻底解耦。
 *
 * 无法判定时一律返回 null（周报显示「—」），绝不拿别的数顶替。
 */

const { Op } = require('sequelize');
const { Kpi, AuditLog } = require('../models');
const { formatDateInTimeZone } = require('../utils/businessDate');

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseValues(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

// audit_logs.created_at 的 raw 形态：SQLite 是 'YYYY-MM-DD HH:MM:SS.SSS +00:00' 字符串，PG 可能是 Date。
function rawLogTime(v) {
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number') return v;
  if (!v) return NaN;
  const s = String(v).trim().replace(' +00:00', 'Z').replace(' +00', 'Z').replace(' ', 'T');
  return new Date(s).getTime();
}

// 单点回放：kpis 现值 + 该时刻之后的日志（按 created_at DESC, id DESC 已排好）。
function replayKpiActuals(kpis, logs, asOf, horizon) {
  const result = new Map();
  kpis.forEach(k => result.set(k.id, num(k.actual)));
  if (asOf < horizon) {
    kpis.forEach(k => result.set(k.id, null));
    return result;
  }
  // 链条连续性校验（2026-09-04 S2）：回放每一步之前，「当前推算值」必须等于这条日志
  // 记录的 new_values.actual —— 否则说明这条日志与现值之间还夹着一次**没记审计**的写入
  // （gmvComposition 曾直接 Kpi.update 不落 logAudit），继续回退只会得到一个系统性偏低的数
  // （127 号周报 8 月「本月累计」555 万，真值 955 万）。按本文件承诺：还原不出来一律 null。
  const broken = new Set();
  for (const log of logs) {
    const id = Number(log.record_id);
    if (!result.has(id) || broken.has(id)) continue;
    if (log.action === 'create') {
      // 该时刻之后才创建 → 当时这条指标并不存在
      result.set(id, null);
      continue;
    }
    const oldVals = parseValues(log.old_values);
    if (!oldVals) continue;                       // 日志缺失 → 保持当前推算值，不猜
    const newVals = parseValues(log.new_values);
    const after = newVals ? num(newVals.actual) : null;
    const current = result.get(id);
    if (after !== null && current !== null && current !== undefined
      && Math.abs(current - after) > CHAIN_TOLERANCE) {
      result.set(id, null);
      broken.add(id);
      continue;
    }
    result.set(id, num(oldVals.actual));
  }
  return result;
}

// 审计日志只保留 365 天（cronService 每日清理）。asOf 落在保留窗之外时，
// (asOf, now-365d] 之间的修改可能已被裁掉——回放会跳过被裁段、把较新的 old_values
// 当成当时值，静默给出错数。按本文件「还原不出来一律 null」的承诺，这种时点全部返回 null。
const RETENTION_DAYS = 365;
const retentionHorizon = () => new Date(Date.now() - (RETENTION_DAYS - 1) * 86400000);

/**
 * 一次取多个时点各 KPI 的 actual（审计 R4 P1-12）。
 * 走势 8 个点 / 周报 4 个时点原来逐点调 getKpiActualsAsOf，每点重复查一次 kpis + audit_logs；
 * 这里 kpis 只查 1 次、audit_logs 只按最早时点查 1 次，再在内存里按各时点切日志回放。
 * 语义与逐点调用完全一致（保留窗、链条校验、create 视为当时不存在）。
 *
 * @param {Date[]} asOfList
 * @param {object} filter { year, quarter, dept_id }
 * @returns {Promise<Array<Map<number, number|null>>>} 与 asOfList 一一对应的 Map
 */
async function getKpiActualsAtMany(asOfList, filter = {}) {
  const dates = (asOfList || []).map(d => (d instanceof Date ? d : new Date(d)));
  if (!dates.length) return [];

  const where = {};
  if (filter.year) where.year = filter.year;
  if (filter.quarter) where.quarter = filter.quarter;
  if (filter.dept_id) where.dept_id = filter.dept_id;

  const kpis = await Kpi.findAll({ where, attributes: ['id', 'actual'], raw: true, systemBypass: 'kpiHistoryService：按 KPI 历史回放只读查询' });
  const out = dates.map(() => new Map());
  if (!kpis.length) return out;

  const horizon = retentionHorizon();
  const validIdx = [];
  dates.forEach((d, i) => {
    if (Number.isNaN(d.getTime()) || d < horizon) {
      kpis.forEach(k => out[i].set(k.id, null));
    } else {
      validIdx.push(i);
    }
  });
  if (!validIdx.length) return out;

  const minTime = Math.min(...validIdx.map(i => dates[i].getTime()));
  const ids = kpis.map(k => k.id);
  // 该最早时点之后的全部变更，按时间倒序回放
  const logs = await AuditLog.findAll({
    where: {
      table_name: 'kpis',
      record_id: { [Op.in]: ids },
      created_at: { [Op.gt]: new Date(minTime) },
    },
    order: [['created_at', 'DESC'], ['id', 'DESC']],
    attributes: ['record_id', 'action', 'old_values', 'new_values', 'created_at'],
    raw: true,
  });
  const parsedLogs = logs
    .map(log => ({ log, at: rawLogTime(log.created_at) }))
    .filter(item => Number.isFinite(item.at));

  const cache = new Map();
  validIdx.forEach((i) => {
    const t = dates[i].getTime();
    let replayed = cache.get(t);
    if (!replayed) {
      const applicable = parsedLogs.filter(item => item.at > t).map(item => item.log);
      replayed = replayKpiActuals(kpis, applicable, dates[i], horizon);
      cache.set(t, replayed);
    }
    out[i] = new Map(replayed);
  });
  return out;
}

/**
 * 还原指定时刻各 KPI 的 actual。
 * 做法：取当前值 → 把「该时刻之后」发生的修改按时间倒序逐条回退（用 old_values 覆盖）。
 *
 * @param {Date} asOf      时间点（该时刻及之前的修改都算已发生）
 * @param {object} filter  { year, quarter } 可选，缩小范围
 * @returns {Promise<Map<number, number|null>>} kpi_id → 该时刻的 actual（null = 当时不存在/无法判定）
 */
async function getKpiActualsAsOf(asOf, filter = {}) {
  const at = asOf instanceof Date ? asOf : new Date(asOf);
  const [result] = await getKpiActualsAtMany([at], filter);
  return result;
}

// 回放链条校验容差：actual 为 DECIMAL(15,2)，两位小数之内的浮点尾巴不算断链。
const CHAIN_TOLERANCE = 0.005;

/**
 * 计算某一周内各 KPI 的增量（本周新增）。
 * 增量 = 周结束时刻的值 − 周开始时刻的值，纯粹来自数据，与周报生成历史无关。
 *
 * @param {string} weekStart 'YYYY-MM-DD'
 * @param {string} weekEnd   'YYYY-MM-DD'
 * @param {object} filter    { year, quarter }
 * @returns {Promise<Map<number, {start:number|null, end:number|null, delta:number|null}>>}
 */
async function getKpiWeeklyDeltas(weekStart, weekEnd, filter = {}) {
  // 周开始 00:00:00 之前 = 上周末状态；周结束当天 23:59:59 = 本周末状态
  const startAt = new Date(`${weekStart}T00:00:00`);
  const endAt = new Date(`${weekEnd}T23:59:59`);

  const [atStart, atEnd] = await getKpiActualsAtMany([startAt, endAt], filter);

  const out = new Map();
  for (const [id, endVal] of atEnd) {
    const startVal = atStart.get(id);
    // 任一端不可判定 → 不给环比（显示「—」），不编造
    const delta = (startVal === null || startVal === undefined || endVal === null || endVal === undefined)
      ? null
      : Math.round((endVal - startVal) * 100) / 100;
    out.set(id, { start: startVal ?? null, end: endVal ?? null, delta });
  }
  return out;
}

/* ------------------------------------------------------------------
 * 「实际值最后一次变化的业务日期」（预测引擎的观测口径）
 * ------------------------------------------------------------------
 * kpis 表是季度累计手工录入：两次录入之间 actual 一动不动，而时间进度天天涨。
 * 把「没录的那几天」当成「没发生」，收官预测就会每天线性衰减出一条锯齿
 * （生产实测 GMV 每天 −24.1 万，8 月 15 条「下修/缺口扩大」告警全出自这里）。
 * 正确口径是：数据只观测到最后一次录入那天，之后的日子是**未知**，不是零。
 *
 * 判据只认 actual 的变化：只改 target 的编辑不算「数据变新」
 *   —— 否则一次目标修订会把观测点拉到今天、流速凭空变低，看着像业务下滑。
 * 审计日志缺失（超出 365 天保留窗 / 系统上线前）时回退到 kpis.updated_at。
 * 60 秒进程内缓存，键含 max(updated_at)：任何写入都会自然让缓存失效。
 * ---------------------------------------------------------------- */
const AS_OF_TTL_MS = 60 * 1000;
const asOfCache = new Map();

function toBusinessDate(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v).replace(' +00:00', 'Z').replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : formatDateInTimeZone(d);
}

/**
 * @param {Array<{id:number, updated_at?:any}>} kpiRows 调用方已取到的 KPI 行（避免重复查 kpis）
 * @returns {Promise<Map<number, string|null>>} kpi_id → 'YYYY-MM-DD'（无法判定为 null）
 */
async function getKpiActualAsOfMap(kpiRows = []) {
  const rows = (kpiRows || []).filter((r) => r && r.id != null);
  const out = new Map();
  if (!rows.length) return out;

  const ids = rows.map((r) => Number(r.id)).sort((a, b) => a - b);
  const maxUpd = rows.reduce((s, r) => {
    const v = r.updated_at ? String(r.updated_at instanceof Date ? r.updated_at.toISOString() : r.updated_at) : '';
    return v > s ? v : s;
  }, '');
  const key = `${ids.join(',')}@${maxUpd}`;
  const hit = asOfCache.get(key);
  if (hit && Date.now() - hit.at < AS_OF_TTL_MS) return new Map(hit.value);

  // 兜底层：updated_at（任何编辑都会刷新它，粒度粗但一定存在）
  for (const r of rows) out.set(Number(r.id), toBusinessDate(r.updated_at));

  try {
    // 只回看 LOOKBACK_DAYS：比这更久没动过的行，用 updated_at 兜底得到的结论一样
    //（预测那边有冻结上限，超过两周的观测点都会被压到同一个下界），
    // 而不设时间下界的话这张表会随年份线性变长。created_at 上有索引。
    const LOOKBACK_DAYS = 120;
    const logs = await AuditLog.findAll({
      where: {
        table_name: 'kpis',
        record_id: { [Op.in]: ids },
        created_at: { [Op.gte]: new Date(Date.now() - LOOKBACK_DAYS * 86400000) },
      },
      order: [['created_at', 'DESC'], ['id', 'DESC']],
      attributes: ['record_id', 'action', 'old_values', 'new_values', 'created_at'],
      raw: true,
    });
    const settled = new Set();
    const seenParsed = new Set();     // 窗口内至少有一条可解析的日志
    const seenUnparsed = new Set();   // 窗口内有解析不了的日志（结论不可靠，保留 updated_at 兜底）
    for (const log of logs) {
      const id = Number(log.record_id);
      if (!out.has(id) || settled.has(id)) continue;      // 只取每条 KPI 最近的一次
      const day = toBusinessDate(log.created_at);
      if (!day) continue;
      if (log.action === 'create') { settled.add(id); out.set(id, day); continue; }
      const oldV = parseValues(log.old_values);
      const newV = parseValues(log.new_values);
      if (!oldV || !newV) { seenUnparsed.add(id); continue; }   // 日志不全 → 跳过，继续往前找
      seenParsed.add(id);
      if (num(oldV.actual) !== num(newV.actual)) { settled.add(id); out.set(id, day); }
    }
    // 窗口内有完整日志、却没有一条改过 actual → 实际值至少 LOOKBACK_DAYS 没动过。
    // 这时不能用 updated_at（只改目标也会刷新它）把观测点推到今天：观测点取窗口起点与 updated_at 中更早的。
    const windowStartDay = toBusinessDate(new Date(Date.now() - LOOKBACK_DAYS * 86400000));
    for (const id of seenParsed) {
      if (settled.has(id) || seenUnparsed.has(id) || !windowStartDay) continue;
      const cur = out.get(id);
      if (!cur || windowStartDay < cur) out.set(id, windowStartDay);
    }
  } catch (e) {
    // 审计日志不可用不能拖垮预测：保留 updated_at 兜底
    console.error('[KPI 观测口径] 审计日志读取失败，回退 updated_at:', e.message);
  }

  asOfCache.set(key, { at: Date.now(), value: [...out] });
  if (asOfCache.size > 64) asOfCache.delete(asOfCache.keys().next().value);
  return out;
}

// 仅供离线回测使用的全量历史。用户查询仍通过部门过滤后的预测引擎取结果。
async function loadForecastHistory() {
  const kpis = await Kpi.findAll({
    systemBypass: '经营预测历史回放：重建公司及部门残差模型，含已删除的 KPI 行',
    paranoid: false,
    attributes: ['id', 'dept_id', 'quarter', 'year', 'indicator_name', 'unit', 'target', 'actual', 'created_at', 'deleted_at'],
    raw: true,
  });
  const logs = await AuditLog.findAll({
    where: { table_name: 'kpis' },
    attributes: ['id', 'record_id', 'action', 'old_values', 'new_values', 'created_at'],
    order: [['created_at', 'ASC'], ['id', 'ASC']],
    raw: true,
  });
  return { kpis, logs };
}

module.exports = { loadForecastHistory, getKpiActualsAsOf, getKpiActualsAtMany, getKpiWeeklyDeltas, getKpiActualAsOfMap, _internal: { toBusinessDate, asOfCache, rawLogTime } };
