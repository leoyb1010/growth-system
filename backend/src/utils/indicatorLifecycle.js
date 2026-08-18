/**
 * 指标生命周期：归档
 * ------------------------------------------------------------------
 * 有些指标对应的业务已经停了，但历史数据要保留（不能删、不能软删——那会影响历史季度的
 * 完成率与回顾）。这类指标应当「归档」：
 *   · 不再参与预测与达成概率计算 → 不会每周固定刷出「达成概率 0%」的假告急
 *   · 不再进入周报的其他业务指标、日报、通知
 *   · 历史数据在「核心指标」页仍可正常查看与编辑
 *
 * 2026-08-18 归档（业务方确认）：
 *   · 私域（语培）GMV —— 业务实质已停：Q1 目标 61 只做 12.19、Q2 目标 80 只做 9.59、Q3 无行
 *   · 高意向客户     —— 仅 Q2 有一条（15/10），其余季度空白，全年达成概率恒为 2%
 *
 * 要恢复某个指标，从下面清单里删掉即可，无需改其他代码。
 */
const ARCHIVED_INDICATORS = [
  '私域（语培）GMV',
  '高意向客户',
];

const ARCHIVED_SET = new Set(ARCHIVED_INDICATORS);

/** 该指标是否已归档（停止预测/告警/汇报） */
function isArchivedIndicator(name) {
  return ARCHIVED_SET.has(String(name || '').trim());
}

/** 过滤掉已归档指标；接受形如 {indicator} 或 {indicator_name} 或 {name} 的行 */
function excludeArchived(rows) {
  if (!Array.isArray(rows)) return rows;
  return rows.filter((r) => {
    const n = r && (r.indicator_name !== undefined ? r.indicator_name
      : r.indicator !== undefined ? r.indicator : r.name);
    return !isArchivedIndicator(n);
  });
}

module.exports = { ARCHIVED_INDICATORS, isArchivedIndicator, excludeArchived };
