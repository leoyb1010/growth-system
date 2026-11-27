/**
 * GMV 口径构成配置 + 部门 GMV 汇总行系统派生。
 * ------------------------------------------------------------------
 * 背景（业务口径,2026-08-23 修订,当前生效版本）：
 *  - 【部门 GMV 总计】= 拓展组 GMV + 私域组 GMV（目标与实际同口径,均为**手工录入**）。
 *  - 【其他业务指标】（学习会员GMV / CPS GMV / B端兜底价GMV / 其他新形态GMV / 私域等）
 *    一律为**独立指标**：独立手工录入、独立展示,不计入部门总计,后台不做任何派生/汇总计算。
 *  - GMV 聚合铁律([[growth-system-gmv-rollup-rule]])保持不变：总计只认 exact indicator==='GMV'。
 *
 * 历史口径（勿回退）：
 *  - v1.29~v1.32：学习会员并入运营组 GMV 且「实际计入、目标不计入」→ 运营组目标被反复清零(事故)。
 *  - 2026-08-07(v1.35~v1.38)：拓展组 GMV 曾由构成行(CPS+B端+其他新形态)系统派生;
 *    总计曾 = 拓展组+运营组+学习会员,后改 = 拓展组+学习会员(运营组移出)。
 *  - 2026-08-10：业务方确认全部回归手工+独立,派生逻辑整体退役。
 *  - 2026-08-23：总计成员由“排除列表”改为明确白名单。新增团队默认不计入，避免口径静默漂移。
 *
 * 实现说明：派生配置与额外指标配置为空,isDerivedGmvRow 恒 false(所有 GMV 行可手工编辑)、
 * recomputeDeptGmvRollup 自然空转；总计成员由显式部门白名单控制。保留函数与配置结构是
 * 刻意的——消费方(驾驶舱/周报/预测/回测)全部读这里,口径若再变只动本文件。
 */

// dept_id -> 构成指标清单。2026-08-10 起为空：不再有任何系统派生的 GMV 汇总行。
const GMV_COMPOSITION = {};

// 【独立业务线计入总计】2026-08-10 起为空：其他业务指标一律不计入部门总计。
const DEPT_TOTAL_EXTRA_INDICATORS = [];

// 【计入总计的部门】必须显式列出，默认不计入。dept_id 1=拓展组，dept_id 2=私域组（departments 表里的 name 目前是「运营组」，业务口径文案统一用「私域组」，见 test/annualKpi.test.js 的守卫）。
const DEPT_TOTAL_INCLUDED_DEPT_IDS = Object.freeze([1, 2]);

function isDeptInGmvTotal(deptId) {
  return DEPT_TOTAL_INCLUDED_DEPT_IDS.includes(Number(deptId));
}

/**
 * 从一批 KPI 行中汇总「独立业务线」的目标/实际，供各处计算部门 GMV 总计时叠加。
 * 传入的行应已按调用方的数据范围过滤（部门用户看不到其它部门的行 → 自然不会计入）。
 * @param {Array<{indicator_name?:string, indicator?:string, target:any, actual:any}>} rows
 */
function sumExtraGmvIndicators(rows) {
  let target = 0, actual = 0;
  for (const r of rows || []) {
    const name = r.indicator_name !== undefined ? r.indicator_name : r.indicator;
    if (!DEPT_TOTAL_EXTRA_INDICATORS.includes(String(name))) continue;
    target += Number(r.target) || 0;
    actual += Number(r.actual) || 0;
  }
  return { target: round2(target), actual: round2(actual) };
}

/**
 * 四季度「部门 GMV」专用汇总。
 * 公司视角只认显式白名单部门的 exact GMV 行，并叠加配置中的额外指标；部门视角则只认
 * 当前数据范围内的 exact GMV 行。前端不得再把所有 KPI 行相加后冒充部门 GMV。
 */
function summarizeQuarterGmvRows(rows, { companyView = true } = {}) {
  return ['Q1', 'Q2', 'Q3', 'Q4'].map((quarter) => {
    const quarterRows = (rows || []).filter((row) => row.quarter === quarter);
    const gmvRows = quarterRows.filter((row) => row.indicator_name === 'GMV'
      && (!companyView || isDeptInGmvTotal(row.dept_id)));
    const extra = companyView ? sumExtraGmvIndicators(quarterRows) : { target: 0, actual: 0 };
    return {
      quarter,
      target: round2(gmvRows.reduce((sum, row) => sum + (Number(row.target) || 0), 0) + extra.target),
      actual: round2(gmvRows.reduce((sum, row) => sum + (Number(row.actual) || 0), 0) + extra.actual),
    };
  });
}

// 参与派生的部门集合（其 GMV 汇总行为系统计算，前端应置为只读）。
const COMPOSED_DEPT_IDS = Object.keys(GMV_COMPOSITION).map(Number);

function round2(v) {
  const n = Number(v) || 0;
  return Math.round(n * 100) / 100;
}

/**
 * 按构成配置重算指定季度所有受管部门的 GMV 汇总行（indicator='GMV'），使其 = 构成行之和。
 * @param {Model} Kpi  Sequelize Kpi 模型
 * @param {{quarter:string, year:number}} scope
 * @returns {Promise<Array>} 每个被更新的汇总行 { dept_id, target, actual }
 */
async function recomputeDeptGmvRollup(Kpi, { quarter, year }) {
  // 拉本季全部有效行，按指标名跨部门聚合（CPS 记在运营组但要计入拓展组）
  const rows = await Kpi.findAll({ systemBypass: 'gmvComposition：公司级 GMV 组成口径汇总', where: { quarter, year }, raw: true });
  const byIndicator = new Map();
  for (const r of rows) {
    const key = String(r.indicator_name);
    const agg = byIndicator.get(key) || { actual: 0, target: 0 };
    agg.actual += Number(r.actual) || 0;
    agg.target += Number(r.target) || 0;
    byIndicator.set(key, agg);
  }

  const updated = [];
  for (const deptId of COMPOSED_DEPT_IDS) {
    const comps = GMV_COMPOSITION[deptId];
    let actual = 0, target = 0, hasAny = false;
    for (const c of comps) {
      const agg = byIndicator.get(c.indicator);
      if (!agg) continue;
      hasAny = true;
      actual += agg.actual;
      if (c.inTarget) target += agg.target;
    }
    if (!hasAny) continue; // 该部门本季无任何构成行 → 不动其 GMV 汇总行
    const [gmvRow, created] = await Kpi.findOrCreate({
      where: { dept_id: deptId, quarter, year, indicator_name: 'GMV' },
      defaults: { target: round2(target), actual: round2(actual), unit: '万元' },
    });
    // 系统派生写入也必须记审计（2026-09-04 S2）：kpiHistoryService 靠 audit_logs 回放历史值，
    // 这里曾是唯一一条不落 logAudit 的 Kpi 写入路径，链条一断，周报「本月累计」就系统性低估。
    const before = created ? null : gmvRow.toJSON();
    await gmvRow.update({ target: round2(target), actual: round2(actual), unit: '万元' });
    await logAudit('kpis', gmvRow.id, created ? 'create' : 'update', SYSTEM_OPERATOR, before, gmvRow.toJSON());
    updated.push({ dept_id: deptId, target: round2(target), actual: round2(actual) });
  }
  return updated;
}

// 派生写入的操作者：operator_id 无外键，0 = 系统上下文（与 auditLogService 的兜底一致）
const SYSTEM_OPERATOR = Object.freeze({ id: 0, name: 'system:gmv_rollup' });
// 惰性 require：auditLogService → models，避免 utils 层在模型初始化前就把 models 拉起来
function logAudit(...args) {
  return require('../services/auditLogService').logAudit(...args);
}

// 判断某 (dept_id, indicator_name) 是否为系统派生汇总行（前端置只读、写接口可拦截手工编辑）
function isDerivedGmvRow(deptId, indicatorName) {
  return indicatorName === 'GMV' && COMPOSED_DEPT_IDS.includes(Number(deptId));
}

// 利润指标的唯一判据。
// 与 GMV 同一条铁律：求和不许用模糊匹配。includes('利润') 会在出现「利润率」(百分比)
// 或「XX利润」独立指标的那天，把不同量纲的数字加进同一个合计，得到一个没有意义的数；
// 更麻烦的是各出口（主控台大数字 / 走势线 / 周报头卡 / PNG 主路径 / PNG 兜底）
// 判据不一致时，同一张卡的不同部件会各算各的。全库现行唯一规范名就是「净利润」。
const PROFIT_INDICATOR = '净利润';
function isProfitIndicator(name) {
  return String(name || '') === PROFIT_INDICATOR;
}

module.exports = {
  GMV_COMPOSITION, COMPOSED_DEPT_IDS, DEPT_TOTAL_EXTRA_INDICATORS, DEPT_TOTAL_INCLUDED_DEPT_IDS,
  recomputeDeptGmvRollup, isDerivedGmvRow, sumExtraGmvIndicators, summarizeQuarterGmvRows,
  isDeptInGmvTotal, round2,
  PROFIT_INDICATOR, isProfitIndicator,
};
