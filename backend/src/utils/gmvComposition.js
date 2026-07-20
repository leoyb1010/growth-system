/**
 * GMV 口径构成配置 + 部门 GMV 汇总行系统派生。
 * ------------------------------------------------------------------
 * 背景（业务口径，2026-07 与业务方确认）：
 *  - 部门 GMV「实际」= 各构成指标行实际之和（全部计入）。
 *  - 部门 GMV「目标」= 各构成指标行目标之和，但【学习会员 GMV 为参考目标，不计入目标】。
 *    即目标与实际口径不对称：学习会员计入达成、但不单独背目标。
 *  - CPS 业务归属拓展组，但数据仍记在运营组名下(dept_id=2)——构成按【指标名】拉取，
 *    不受该行所在部门约束（这是跨部门引用的唯一来源，业务方要求 CPS 行保留在运营组）。
 *
 * 实现策略（方案A：汇总行系统派生，铁律不动）：
 *  - 保留每部门的 indicator_name='GMV' 汇总行，但其 target/actual 由本配置的构成行求和派生、
 *    禁止手工编辑（编辑会被重算覆盖）。
 *  - 好处：所有既有消费方（周报 buildDeptKpiSummary / 仪表盘 / 预测 / 月度季度回顾）都读
 *    exact indicator==='GMV'，无需改动，GMV 聚合铁律([[growth-system-gmv-rollup-rule]])保持不变。
 */

// dept_id -> 构成指标清单。indicator 必须与 kpis.indicator_name 精确一致（含全角括号）。
const GMV_COMPOSITION = {
  1: [ // 拓展组
    { indicator: 'CPS GMV', inTarget: true },       // 属拓展组业务，数据记在运营组名下
    { indicator: 'B端兜底价GMV', inTarget: true },
    { indicator: '其他新形态GMV', inTarget: true },
  ],
  2: [ // 运营组
    { indicator: '学习会员GMV', inTarget: false },  // 参考目标：实际计入、目标不计入
    { indicator: '私域（语培）GMV', inTarget: true },
  ],
};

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
  const rows = await Kpi.findAll({ where: { quarter, year }, raw: true });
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
    const [gmvRow] = await Kpi.findOrCreate({
      where: { dept_id: deptId, quarter, year, indicator_name: 'GMV' },
      defaults: { target: round2(target), actual: round2(actual), unit: '万元' },
    });
    await gmvRow.update({ target: round2(target), actual: round2(actual), unit: '万元' });
    updated.push({ dept_id: deptId, target: round2(target), actual: round2(actual) });
  }
  return updated;
}

// 判断某 (dept_id, indicator_name) 是否为系统派生汇总行（前端置只读、写接口可拦截手工编辑）
function isDerivedGmvRow(deptId, indicatorName) {
  return indicatorName === 'GMV' && COMPOSED_DEPT_IDS.includes(Number(deptId));
}

module.exports = { GMV_COMPOSITION, COMPOSED_DEPT_IDS, recomputeDeptGmvRollup, isDerivedGmvRow, round2 };
