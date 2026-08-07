/**
 * GMV 口径构成配置 + 部门 GMV 汇总行系统派生。
 * ------------------------------------------------------------------
 * 背景（业务口径，2026-08 与业务方重新确认，修订了 2026-07 的旧口径）：
 *  - 【部门 GMV 总计 / 公司 GMV 目标公式】= 拓展组 GMV + 学习会员 GMV（2026-08-07 二次修订）。
 *    运营组 GMV 完全移出总计——目标与实际都不计入（同口径，完成率才真实可比），
 *    但运营组自身的 GMV 卡片/行仍单独展示。见 DEPT_TOTAL_EXCLUDED_DEPT_IDS。
 *  - 【拓展组 GMV】由构成行系统派生（CPS + B端兜底价 + 其他新形态），目标/实际口径一致。
 *    CPS 业务归属拓展组，但数据仍记在运营组名下(dept_id=2)——构成按【指标名】拉取，
 *    不受该行所在部门约束（这是跨部门引用的唯一来源，业务方要求 CPS 行保留在运营组）。
 *  - 【运营组 GMV】与学习会员 GMV 相互独立，改为**手工录入**、系统不再派生。
 *  - 【学习会员 GMV】是独立业务线，直接计入部门总计，不再并入运营组 GMV。
 *
 * ⚠️ 旧口径（v1.29.0 ~ v1.32.x）曾把学习会员并入运营组 GMV，且「实际计入、目标不计入」，
 *    导致运营组 GMV 目标恒被重算为 0（Q3 无私域行时尤其明显）、手工填的目标被反复冲掉。
 *    2026-08-07 修正为当前口径，并同步把历史季度的运营组 GMV 行剥离出学习会员（各季总计不变）。
 *
 * 实现策略：汇总行系统派生仅保留给「构成明确」的部门，其余部门手工录入。
 *  - 受管部门（COMPOSED_DEPT_IDS）的 indicator_name='GMV' 行禁止手工编辑（编辑会被重算覆盖）。
 *  - 未受管部门的 GMV 行完全手工维护。
 *  - GMV 聚合铁律([[growth-system-gmv-rollup-rule]])保持不变：各消费方仍读 exact indicator==='GMV'，
 *    只是「部门总计」需额外加上 DEPT_TOTAL_EXTRA_INDICATORS 里的独立业务线。
 */

// dept_id -> 构成指标清单。indicator 必须与 kpis.indicator_name 精确一致（含全角括号）。
// 只有列在这里的部门，其 GMV 汇总行才由系统派生；其余部门（含运营组）一律手工录入。
const GMV_COMPOSITION = {
  1: [ // 拓展组
    { indicator: 'CPS GMV', inTarget: true },       // 属拓展组业务，数据记在运营组名下
    { indicator: 'B端兜底价GMV', inTarget: true },
    { indicator: '其他新形态GMV', inTarget: true },
  ],
  // 运营组(2) 已移出：其 GMV 与学习会员相互独立，改为手工录入。
};

// 【独立业务线】不隶属于任何部门 GMV 汇总行、但要计入「部门 GMV 总计」的指标。
// 加在这里的指标必须确保没有同时被并进某个部门的 GMV 行，否则会重复计入。
const DEPT_TOTAL_EXTRA_INDICATORS = ['学习会员GMV'];

// 【移出总计的部门】这些部门的 GMV 汇总行不计入「部门 GMV 总计」（目标与实际都不计入）。
// 2026-08-07 业务方确认：总计公式 = 拓展组 GMV + 学习会员 GMV，运营组(2)不背目标也不进总盘。
// 消费方（驾驶舱总计/周报合计/月季回顾/经营预测公司级 GMV）统一用 isDeptInGmvTotal 过滤。
const DEPT_TOTAL_EXCLUDED_DEPT_IDS = [2];

function isDeptInGmvTotal(deptId) {
  return !DEPT_TOTAL_EXCLUDED_DEPT_IDS.includes(Number(deptId));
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

module.exports = {
  GMV_COMPOSITION, COMPOSED_DEPT_IDS, DEPT_TOTAL_EXTRA_INDICATORS, DEPT_TOTAL_EXCLUDED_DEPT_IDS,
  recomputeDeptGmvRollup, isDerivedGmvRow, sumExtraGmvIndicators, isDeptInGmvTotal, round2,
};
