/**
 * 业务口径表（给 AI 助理的系统提示用）
 * ------------------------------------------------------------------
 * 只写系统里真实存在的口径，来源都在代码里：
 *   · KPI 完成率 = actual / target（ai/tools/builtinTools.js getKpiOverview）
 *   · GMV 精确匹配 'GMV'、学习会员 / CPS 不并入总计、净利润是推算值（services/weeklyInsightService.js）
 *   · 预测 gap = target − p50（services/dashboardForecastService.js）
 *   · CPS 退款率 / 客诉率 = 退款 / 客诉数 ÷ 成交笔数（services/cpsDashboardService.js）
 *   · ASO T1 = 排名 1、T3 = 1–3、T10 = 1–10（services/asoCalcService.js）
 *   · 交付项目 vs 持续运营项目（services/projectHealthCheckService.js）
 * 改口径时先改这里的文字，再改代码，两边保持一致。
 */
const GLOSSARY = `【业务口径】回答业务问题时按这里的口径，不要自己发明定义：
- KPI 完成率 = 实际 / 目标 × 100%，可以超过 100%；时间进度 = 本季度已过天数 / 季度总天数。完成率低于时间进度视为落后。
- GMV：部门指标名精确叫「GMV」。公司 GMV 只汇总计入总计的部门（系统里的「拓展组」与「运营组」，业务口径称后者为私域组），不是所有部门相加；问公司 GMV 用工具返回的 company_gmv，不要自己把各部门 GMV 行加总。「学习会员GMV」「CPS GMV」是独立指标，不并入公司 GMV 总计。净利润是推算值，不用于判断经营好坏。
- 经营预测：p50_year = 全年预测中位值；prob_year = 全年目标达成概率（%）。gap_year：越高越好的指标（完成率、GMV 等）= 目标 − 预测，正数是缺口、负数是余量；越低越好的指标（如客诉率）= 预测 − 目标，正数是超标。下结论前先看指标方向。
- CPS：金额口径是渠道「实收」（元），不是广告消耗。退款率 = 退款笔数 / 成交笔数，客诉率 = 客诉数 / 成交笔数。
- ASO：T1 = 排名 1，T3 = 排名 1–3，T10 = 排名 1–10；到榜率 = 到榜词数 / 优化词数。
- 项目分两类：交付项目看整体完成百分比与截止日；持续运营项目看周期目标、检查点与运营状态，历史百分比不能与时间比较。
- 季度：Q1 = 1–3 月，Q2 = 4–6 月，Q3 = 7–9 月，Q4 = 10–12 月。`;

module.exports = { GLOSSARY };
