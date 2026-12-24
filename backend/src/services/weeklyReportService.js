const { markScoped } = require('../utils/scopeWhere');
const { Kpi, Project, Performance, MonthlyTask, Achievement, WeeklyReport, Department, ProjectUpdateLog } = require('../models');
const moment = require('moment');
const { projectProgressText } = require('../utils/projectManagement');
const { projectReportFields, projectLogReportFields, selectProjectCycleLog } = require('../utils/projectReportSnapshot');
const { Op } = require('sequelize');
const { sendWeeklyReportToFeishu } = require('./feishuService');
const { getQuarterTimeProgress, getProgressStatus, getProgressLabel } = require('../utils/timeProgress');
const { DEPT_TOTAL_EXTRA_INDICATORS, sumExtraGmvIndicators, isDeptInGmvTotal, isProfitIndicator } = require('../utils/gmvComposition');
const { effectiveRate, directionOf } = require('../utils/indicatorDirection');
const asoDashboardService = require('./asoDashboardService');
const cpsDashboardService = require('./cpsDashboardService');

// ===== 业务常量 =====
// 部门排序优先级（数字越小越靠前）
const DEPT_SORT_ORDER = { 3: 0, 1: 1, 2: 2 };
// 严重预警阈值
const SEVERE_WARNING_TIME_RATIO = 0.7;   // 完成率低于时间进度此比例视为严重
const SEVERE_WARNING_MAX_RATE = 60;      // 完成率低于此百分比视为严重
// 项目进度达成阈值
const PROJECT_HIGH_PROGRESS_PCT = 80;    // 进度达80%视为高进度

// ===== 数值格式化工具 =====

/**
 * 按单位类型格式化数值（仅影响展示，不改变数据库值）
 * - 万元/元/百分比/个/人/次 → 取整
 * - 其他 → 保留2位小数
 */
function fmtNum(value, unit) {
  const n = parseFloat(value) || 0;
  // 百分比不能取整：小数目标（如 0.05%）会被四舍五入成 0，完成率随之失真（审计 R4 P1-6）
  const intUnits = ['万元', '元', '个', '人', '次', '万'];
  if (intUnits.includes(unit)) return Math.round(n);
  return parseFloat(n.toFixed(2));
}

/**
 * 完成率（百分比，原始口径）：默认取整；但极小的正值完成率（<0.5%）不能四舍五入成 0
 * （小数目标如 0.05% 口径下，0% 会误导成「毫无进展」）——此时保留两位小数（审计 R4 P1-6）。
 */
function percentRate(actual, target) {
  const a = Number(actual);
  const t = Number(target);
  if (!(t > 0) || !Number.isFinite(a)) return 0;
  const pct = (a / t) * 100;
  const rounded = Math.round(pct);
  return rounded === 0 && pct > 0 ? Math.round(pct * 100) / 100 : rounded;
}

/**
 * 清洗单位显示：百分比 → %
 */
function displayUnit(unit) {
  if (unit === '百分比') return '%';
  return unit || '';
}

// GMV 类独立指标判定：indicator 含 GMV 但不是汇总行「GMV」(如「学习会员GMV」「CPS GMV」)。
// 2026-08-10 口径：不再存在"拆分行并入汇总"的关系——这些一律是独立手工指标,
// 不计入部门总计;本判定仅用于展示层归类(月度明细分组等),不得用于任何求和兜底。
// 铁律不变：部门级/整体 GMV 聚合只认汇总行 indicator === 'GMV'。
function isGmvSplitIndicator(ind) {
  if (!ind || ind === 'GMV') return false;
  if (DEPT_TOTAL_EXTRA_INDICATORS.includes(String(ind))) return false;
  return String(ind).includes('GMV');
}

function round(value, digits = 0) {
  const n = Number(value || 0);
  if (!Number.isFinite(n)) return 0;
  return Number(n.toFixed(digits));
}

// 归一化指标名用于周环比匹配：去掉括号口径与空白，容忍「私域GMV → 私域（语培）GMV」这类改名。
function normIndicator(ind) {
  return String(ind || '').replace(/[（(][^）)]*[）)]/g, '').replace(/\s+/g, '').trim();
}

/**
 * 「整体完成率 / 部门 GMV 合计」的唯一判据（2026-09-02 审计 M-2）。
 * ------------------------------------------------------------------
 * 为什么单独抽出来：weeklyReportController.regenerateConclusion 曾自己写了一份
 * `unit === '万元' && !includes('利润') && !includes('GMV')` 的模糊匹配，
 * 于是「高意向客户金额(万元)」「XX利润率」这类行被无差别加进同一个分母 ——
 * 违反 GMV 聚合铁律，而且与本文件的口径两套算法各算各的。
 * 现行口径（见 utils/gmvComposition.js 文件头）：
 *   · 只认 exact indicator === 'GMV' 的部门汇总行，严禁 includes('GMV')；
 *   · 净利润是推算值，永远不进这个分母（也不是 GMV 行，天然被挡掉）；
 *   · 公司视角再按显式白名单收窄到「拓展组 + 私域组」(dept 1/2)，
 *     并叠加 DEPT_TOTAL_EXTRA_INDICATORS（当前为空）；
 *   · 部门视角（行已被上游按部门过滤）不再套白名单，否则白名单外的部门
 *     会算出恒为 0 的「整体完成率 0%，低于时间进度」。
 * @param {Array} kpiRows  KPI 行（周报口径用 indicator，DB 口径用 indicator_name，两种都认）
 * @param {{companyView?:boolean}} opts
 */
function summarizeGmvRollup(kpiRows, { companyView = true } = {}) {
  const nameOf = (k) => (k.indicator !== undefined ? k.indicator : k.indicator_name);
  const rows = (kpiRows || []).filter((k) => String(nameOf(k)) === 'GMV'
    && (!companyView || isDeptInGmvTotal(k.dept_id)));
  const extra = companyView ? sumExtraGmvIndicators(kpiRows) : { target: 0, actual: 0 };
  const target = rows.reduce((s, k) => s + (parseFloat(k.target) || 0), 0) + extra.target;
  const actual = rows.reduce((s, k) => s + (parseFloat(k.actual) || 0), 0) + extra.actual;
  return {
    target: round(target, 2),
    actual: round(actual, 2),
    rate: percentRate(actual, target),
    // 有没有可用的 GMV 行：调用方据此决定「不报整体完成率」还是「报 0%」
    has_data: rows.length > 0 || extra.target > 0 || extra.actual > 0,
  };
}

/**
 * 方向感知的状态三件套（2026-08-29 DT-N4 / 2026-09-02 审计 M-4）。
 * 反向指标（客诉率等 lower_better）的原始完成率 actual/target 语义是反的：
 * 健康的 2%/5% 算出 40% 会被判「落后」，恶化的 15%/5% 算出 300% 反而判「超前」。
 * 判定/着色一律走 effectiveRate 折算后的有效完成率；展示的 rate 仍是原始值。
 * 返回的 progress_status / progress_label 沿用全站既有契约
 * （progress_status ∈ ahead|on_track|behind，同 projectController；label 为中文，同 kpiController）。
 */
function paceOf(indicator, actual, target, rawRate, timeProgress) {
  const judged = effectiveRate(indicator, actual, target, rawRate);
  const status = getProgressStatus(judged, timeProgress);
  return {
    effective_rate: judged,
    direction: directionOf(indicator),
    status,                                   // 兼容既有字段名（周报模板/PNG 已在读）
    progress_status: status,                  // 前端着色统一入口（M-4：不要再用原始 rate 自算）
    progress_label: getProgressLabel(judged, timeProgress),
  };
}

/**
 * 部门级 KPI 汇总（经营会口径）。
 * - 去掉「净利润/利润」：这里的利润是推算值，非财务口径，部门会不展示。
 * - GMV 合并分组：优先部门汇总行 indicator==='GMV'，缺失则由拆分行(私域/学习会员)求和兜底。
 * - 其它部门级指标(高意向客户/客诉率/新订单量/订单总量等)保留为次要。
 * - 周环比：与上一份周报的 kpi_summary 快照比（KPI 是季度累计，上周实际值只存在上份周报里）。
 */
function buildDeptKpiSummary(kpiSummary, prevKpiSummary = [], timeProgress = 0, { companyView = true } = {}) {
  const rollup = (rows) => {
    const byDept = new Map();
    (rows || []).forEach((k) => {
      const id = k.dept_id;
      if (!byDept.has(id)) byDept.set(id, { dept_id: id, dept_name: k.dept_name, gmvRollup: [], gmvSplit: [], others: [] });
      const d = byDept.get(id);
      const ind = k.indicator;
      // 2026-08-10 口径：GMV 类独立指标(学习会员/CPS 等)不再是"拆分行",归入 others 独立展示
      if (ind === 'GMV') d.gmvRollup.push(k);
      else if (isProfitIndicator(ind)) { /* 净利润：推算值，部门会剔除 */ }
      else d.others.push(k);
    });
    const result = new Map();
    for (const [id, d] of byDept) {
      // 只认汇总行,不再用独立指标求和兜底(独立指标与部门 GMV 无构成关系,兜底会算错)
      const gmvRows = d.gmvRollup;
      let gmv = null;
      if (gmvRows.length) {
        const actual = gmvRows.reduce((s, k) => s + (Number(k.actual) || 0), 0);
        const target = gmvRows.reduce((s, k) => s + (Number(k.target) || 0), 0);
        gmv = { actual, target, rate: percentRate(actual, target), unit: '万元' };
      }
      result.set(id, {
        dept_id: id, dept_name: d.dept_name, gmv,
        // 展示用原始完成率一律由 actual/target 现算（与 GMV 行同一口径），不复用调用方的 completion_rate：
        // 「上周快照」只换 actual，若 rate 仍沿用当期 completion_rate，wow_rate_delta 恒为 0，
        // 落后指标会被写成「连续两周未动」（审计 R4 新发现 #1）。目标<=0 时无从计算才回落到传入值。
        others: d.others.map((k) => {
          const actual = Number(k.actual) || 0;
          const target = Number(k.target) || 0;
          const rate = target > 0 ? percentRate(actual, target) : (Number(k.completion_rate) || 0);
          return { indicator: k.indicator, actual, target, rate, unit: k.unit };
        }),
      });
    }
    return result;
  };

  const cur = rollup(kpiSummary);
  const prev = rollup(prevKpiSummary);

  const departments = [];
  for (const [id, d] of cur) {
    const p = prev.get(id);
    let gmv = d.gmv;
    if (gmv) {
      const pg = p && p.gmv;
      // GMV 是 higher_better，paceOf 会原样返回原始完成率；走同一个出口是为了让
      // GMV 行与其它指标行都带上 progress_status/progress_label（前端着色的唯一依据）
      gmv = {
        ...gmv,
        wow_actual_delta: pg ? round(gmv.actual - pg.actual, 0) : null,
        wow_rate_delta: pg ? gmv.rate - pg.rate : null,
        ...paceOf('GMV', gmv.actual, gmv.target, gmv.rate, timeProgress),
      };
    }
    const pOthers = p ? new Map(p.others.map((o) => [normIndicator(o.indicator), o])) : new Map();
    const others = d.others.map((o) => {
      const po = pOthers.get(normIndicator(o.indicator));
      // 反向指标（客诉率等）就躺在 others 里：这里若直接 getProgressStatus(o.rate)，
      // 健康的 2%/5% 会被判 behind 并写进「关键变化」——即审计 M-4 说的「话说反了」
      return {
        ...o,
        wow_actual_delta: po ? round(o.actual - po.actual, 1) : null,
        wow_rate_delta: po ? o.rate - po.rate : null,
        ...paceOf(o.indicator, o.actual, o.target, o.rate, timeProgress),
      };
    });
    departments.push({ dept_id: id, dept_name: d.dept_name, gmv, others });
  }
  departments.sort((a, b) => (DEPT_SORT_ORDER[a.dept_id] ?? 99) - (DEPT_SORT_ORDER[b.dept_id] ?? 99));

  // 部门 GMV 合计（2026-08-23 业务口径）= 拓展组 GMV + 私域组 GMV。
  // 白名单外部门不进合计，但各部门明细 departments 仍完整展示。
  const inTotal = companyView ? departments.filter((d) => isDeptInGmvTotal(d.dept_id)) : departments;
  const extraCur = companyView ? sumExtraGmvIndicators(kpiSummary) : { target: 0, actual: 0 };
  const extraPrev = companyView ? sumExtraGmvIndicators(prevKpiSummary) : { target: 0, actual: 0 };
  const totalActual = inTotal.reduce((s, d) => s + (d.gmv ? d.gmv.actual : 0), 0) + extraCur.actual;
  const totalTarget = inTotal.reduce((s, d) => s + (d.gmv ? d.gmv.target : 0), 0) + extraCur.target;
  const prevVals = [...prev.values()];
  const prevTotalActual = (companyView ? prevVals.filter((d) => isDeptInGmvTotal(d.dept_id)) : prevVals)
    .reduce((s, d) => s + (d.gmv ? d.gmv.actual : 0), 0) + extraPrev.actual;
  const hasPrev = prevVals.some((d) => d.gmv) || extraPrev.actual > 0 || extraPrev.target > 0;

  return {
    time_progress: timeProgress,
    departments,
    total_gmv: {
      actual: round(totalActual, 0), target: round(totalTarget, 0),
      rate: percentRate(totalActual, totalTarget),
      wow_actual_delta: hasPrev ? round(totalActual - prevTotalActual, 0) : null,
      // 合计行同样透出 progress_status/progress_label：前端合计卡此前自己用原始 rate 判色（M-4）
      ...paceOf('GMV', totalActual, totalTarget,
        totalTarget > 0 ? Math.round((totalActual / totalTarget) * 100) : 0, timeProgress),
    },
  };
}

// 把部门级数据整理成喂给 LLM 的结构化文本（不含净利润）。
function formatDeptSummaryForPrompt(deptSummary, projectProgress = [], riskList = [], businessSummary = {}) {
  const lines = [];
  const tg = deptSummary.total_gmv;
  if (tg && tg.actual) {
    lines.push(`部门 GMV 合计：${tg.actual} 万（完成率 ${tg.rate}%${tg.wow_actual_delta != null ? `，较上周 ${tg.wow_actual_delta >= 0 ? '+' : ''}${tg.wow_actual_delta} 万` : ''}）`);
  }
  (deptSummary.departments || []).forEach((d) => {
    const seg = [`【${d.dept_name}】`];
    if (d.gmv) seg.push(`GMV ${d.gmv.actual} 万 / 完成率 ${d.gmv.rate}%${d.gmv.wow_actual_delta != null ? `（较上周 ${d.gmv.wow_actual_delta >= 0 ? '+' : ''}${d.gmv.wow_actual_delta} 万 / ${d.gmv.wow_rate_delta >= 0 ? '+' : ''}${d.gmv.wow_rate_delta}pct）` : ''}`);
    (d.others || []).forEach((o) => {
      // 反向指标喂给 LLM 的必须是「上限 + 是否超标」，不是原始完成率：
      // 只给「客诉率 完成率 40%」这一串，模型会照着写成「客诉率完成率偏低需加力」（审计 M-4）
      const pace = o.direction === 'lower_better'
        ? `上限 ${o.target}${o.unit || ''}（越低越好，${o.status === 'behind' ? '已超标' : '未超标'}）`
        : `完成率 ${o.rate}%${o.status === 'behind' ? '（低于时间进度）' : ''}`;
      seg.push(`${o.indicator} ${o.actual}${o.unit || ''} / ${pace}${o.wow_actual_delta != null ? `（较上周 ${o.wow_actual_delta >= 0 ? '+' : ''}${o.wow_actual_delta}）` : ''}`);
    });
    lines.push(seg.join('；'));
  });
  lines.push(`时间进度：${deptSummary.time_progress}%`);
  lines.push(`风险项目：${riskList.length} 个`);
  if (projectProgress.length) {
    const top = projectProgress.slice(0, 6).map((p) => `${p.dept_name}·${p.name}（${p.project_progress_text || projectProgressText(p)}${p.operating_status || p.status ? '，' + (p.operating_status || p.status) : ''}）`);
    lines.push(`本周有进展项目（${projectProgress.length} 个）：${top.join('、')}`);
  }
  const cps = businessSummary.cps;
  if (cps && cps.enabled && cps.has_data && cps.delta && Math.abs(cps.delta.actual_amount || 0) > 0) {
    lines.push(`CPS 投流实收较上周 ${cps.delta.actual_amount >= 0 ? '+' : ''}${Math.round(cps.delta.actual_amount)} 元`);
  }
  const aso = businessSummary.aso;
  if (aso && aso.enabled && aso.has_data && aso.delta && Math.abs(aso.delta.t3_keywords || 0) > 0) {
    lines.push(`ASO 到榜 T3 关键词较上周 ${aso.delta.t3_keywords >= 0 ? '+' : ''}${aso.delta.t3_keywords} 个`);
  }
  return lines.join('\n');
}

// 规则降级版结论（部门口径、无净利润），LLM 不可用时使用。
function generateDeptRuleConclusion(deptSummary, riskList = [], projectProgress = []) {
  const parts = [];
  const tg = deptSummary.total_gmv;
  if (tg && tg.actual) {
    let s = `本周部门 GMV 合计 ${tg.actual} 万`;
    if (tg.wow_actual_delta) s += `，较上周${tg.wow_actual_delta > 0 ? '增加' : '减少'} ${Math.abs(tg.wow_actual_delta)} 万`;
    parts.push(s + '。');
  }
  const behind = [];
  (deptSummary.departments || []).forEach((d) => {
    if (d.gmv && d.gmv.status === 'behind') behind.push(`${d.dept_name} GMV 完成率 ${d.gmv.rate}%（低于时间进度）`);
    // 同 buildKeyChanges：反向指标报「实际值 vs 上限」，报原始完成率会把话说反（审计 M-4）。
    // 「低于时间进度」这句也随之下沉到每一条里——正反两种条目混在一起时，
    // 统一挂在句尾的那句话必然对其中一半是错的。
    (d.others || []).forEach((o) => {
      if (o.status !== 'behind') return;
      behind.push(o.direction === 'lower_better'
        ? `${d.dept_name}${o.indicator} ${o.actual}${o.unit || ''}（已超上限 ${o.target}${o.unit || ''}）`
        : `${d.dept_name}${o.indicator} ${o.rate}%（低于时间进度）`);
    });
  });
  if (behind.length) parts.push(`需重点关注：${behind.join('、')}。`);
  parts.push(riskList.length ? `当前有 ${riskList.length} 个风险项目。` : '风险项目 0 个。');
  if (projectProgress.length === 0) parts.push('本周无项目更新，请各负责人及时录入进展。');
  return parts.join('');
}

// 结论正文里不允许出现的口径（净利润是推算值、非财务口径）。模型偶尔无视提示词，必须事后拦。
const FORBIDDEN_CONCLUSION_RE = /利润/;

/** 预测与上周承诺 → 喂给结论提示词的补充段（2026-10 P2-11「承诺→兑现」） */
function formatCommitmentContext(extra = {}) {
  const lines = [];
  const f = extra.forecast;
  if (f && f.p50 != null) {
    lines.push(`全年 GMV 预测：P50 ${f.p50} 万 / 目标 ${f.target ?? '—'} 万，达成概率 ${f.prob_pct ?? '—'}%${f.gap > 0 ? `，预计缺口 ${f.gap} 万` : ''}`);
  }
  if (extra.lastConclusion) lines.push(`上周结论（原文节选）：${String(extra.lastConclusion).slice(0, 300)}`);
  const cr = extra.commitmentReview;
  if (cr && cr.total) {
    lines.push(`上周承诺的下周重点 ${cr.total} 项，本周有进展 ${cr.fulfilled} 项（有记录不等于承诺已完成，需核对具体动作）；未见进展：${cr.items.filter((i) => !i.delivered).slice(0, 4).map((i) => i.name).join('、') || '无'}`);
  }
  return lines.join('\n');
}

// 生成本周结论：优先 LLM（经营视角），失败/未配置/越界降级规则版。
async function generateAIConclusion(deptSummary, projectProgress, riskList, businessSummary, extra = {}) {
  const ruleFallback = generateDeptRuleConclusion(deptSummary, riskList, projectProgress);
  let llm;
  try { llm = require('../ai/services/aiLLMProvider'); } catch (e) { return { text: ruleFallback, source: 'rule' }; }
  if (!llm.isAvailable()) return { text: ruleFallback, source: 'rule' };
  try {
    const dataText = formatDeptSummaryForPrompt(deptSummary, projectProgress, riskList, businessSummary);
    const commitText = formatCommitmentContext(extra);
    const systemPrompt = [
      '你是增长业务的经营分析助手。基于给定的部门级周度数据，写一段面向部门经营会的本周结论。',
      '要求：中文；总共 3 段以内，每段 1-3 句；',
      '持续运营项目按周期目标、检查点和运营状态分析；时间只参考，旧总体百分比不得比较时间或推断里程碑，资料不足为待评估；历史目标不可用当前值回填。',
      '第一段讲整体达成与增长（用部门 GMV 与环比），第二段点出需要加力的部门指标（低于时间进度的），第三段一句给下周着力点或收尾（可结合项目里程碑与风险）。',
      commitText ? '若给了全年预测与上周承诺，第三段先用一句话对照「上周承诺→本周兑现」，再给下周着力点；预测数字只引用给定值。' : '',
      '口径是部门级，不要出现分组/拆分指标名（如私域、学习会员）。',
      '严禁提及“净利润”“利润”或任何利润数字——那是推算值、非财务口径。',
      '客观、简练、不夸张，不用 markdown，不用 emoji，不用标题。',
    ].join('');
    const userPrompt = `本周（部门经营）数据：\n${dataText}${commitText ? `\n\n预测与承诺：\n${commitText}` : ''}\n\n请直接输出本周结论正文。`;
    const text = await llm.chatText({ systemPrompt, userPrompt, taskType: 'weekly_conclusion', maxTokens: 1200, reasoningEffort: 'none', temperature: 0.3 });
    const { cleanLLMOutput } = require('../ai/utils/aiOutputParser');
    const clean = cleanLLMOutput(String(text || '')).trim();
    if (!clean || clean.length < 20) return { text: ruleFallback, source: 'rule' };
    if (FORBIDDEN_CONCLUSION_RE.test(clean)) {
      console.warn('周报 AI 结论提及利润口径，已降级规则版');
      return { text: ruleFallback, source: 'rule', rejected: 'forbidden_profit' };
    }
    return { text: clean, source: 'ai' };
  } catch (e) {
    console.error('周报 AI 结论生成失败，降级规则版:', e.message);
    return { text: ruleFallback, source: 'rule' };
  }
}

// 关键变化：部门口径、按重要性排序、去净利润、含项目趋势。返回数组（供前端逐条编辑），排序后取 Top N。
// type 对齐前端配色 dotMap：risk/deviation/progress/achieved。
function buildKeyChanges(deptSummary, projectProgress = [], riskList = [], businessSummary = {}) {
  const items = [];
  const W = { risk: 0, deviation: 1, growth: 2, milestone: 3, steady: 4 };

  // 每条都带结构化归属（dept_id / scope）：部门视角按它过滤，不靠「文本里有没有部门名」猜
  riskList.forEach((p) => items.push({ w: W.risk, type: 'risk', dept_id: p.dept_id, text: `${p.dept_name}·${p.name} 状态为风险` }));

  (deptSummary.departments || []).forEach((d) => {
    if (d.gmv && d.gmv.status === 'behind') items.push({ w: W.deviation, type: 'deviation', dept_id: d.dept_id, text: `${d.dept_name} GMV 完成率 ${d.gmv.rate}%，低于时间进度` });
    (d.others || []).forEach((o) => {
      if (o.status === 'behind') {
        const flat = o.wow_rate_delta === 0 ? '，连续两周未动' : '';
        // 反向指标（客诉率等）落后时，「完成率 300%，低于时间进度」是自相矛盾的一句话：
        // 300% 是 actual/target 的原始比值，对 lower_better 指标越大越糟。
        // 这类指标改说人话——实际值超了上限多少（审计 M-4）。
        const text = o.direction === 'lower_better'
          ? `${d.dept_name} ${o.indicator} ${o.actual}${o.unit || ''}，已超上限 ${o.target}${o.unit || ''}${flat}`
          : `${d.dept_name} ${o.indicator} 完成率 ${o.rate}%，低于时间进度${flat}`;
        items.push({ w: W.deviation, type: 'deviation', dept_id: d.dept_id, text });
      }
    });
  });

  (deptSummary.departments || []).forEach((d) => {
    if (d.gmv && d.gmv.wow_actual_delta != null && d.gmv.wow_actual_delta >= 50) {
      items.push({ w: W.growth, type: 'achieved', dept_id: d.dept_id, text: `${d.dept_name} GMV 环比 +${d.gmv.wow_actual_delta} 万（${d.gmv.actual} 万 / ${d.gmv.rate}%）` });
    }
  });

  (projectProgress || []).forEach((p) => {
    const pct = Number(p.progress_pct) || 0;
    if (p.management_mode !== 'continuous' && pct >= PROJECT_HIGH_PROGRESS_PCT) items.push({ w: W.milestone, type: 'progress', dept_id: p.dept_id, text: `${p.dept_name}·${p.name} 进度达 ${pct}%` });
  });

  (deptSummary.departments || []).forEach((d) => {
    (d.others || []).forEach((o) => {
      if (o.status === 'behind' || o.wow_actual_delta == null || o.wow_actual_delta === 0) return;
      // 「环比上升」对反向指标是坏消息：客诉率 +1% 被当成亮点写进关键变化，就是把话说反了。
      // lower_better 只有下降才进正向条目，上升交给上面的 behind 分支（没落后就不必报）。
      const good = o.direction === 'lower_better' ? o.wow_actual_delta < 0 : o.wow_actual_delta > 0;
      if (!good) return;
      const sign = o.wow_actual_delta > 0 ? '+' : '';
      items.push({ w: W.steady, type: 'progress', dept_id: d.dept_id, text: `${d.dept_name} ${o.indicator} 环比 ${sign}${o.wow_actual_delta}${o.unit || ''}` });
    });
  });

  const cps = businessSummary.cps;
  if (cps && cps.enabled && cps.has_data && cps.delta && Math.abs(cps.delta.actual_amount || 0) > 0) {
    const up = cps.delta.actual_amount >= 0;
    items.push({ w: up ? W.growth : W.deviation, type: up ? 'achieved' : 'deviation', scope: 'company', text: `CPS 投流实收较上周${up ? '增加' : '减少'} ${Math.abs(Math.round(cps.delta.actual_amount))} 元` });
  }
  const aso = businessSummary.aso;
  if (aso && aso.enabled && aso.has_data && aso.delta && Math.abs(aso.delta.t3_keywords || 0) > 0) {
    const up = aso.delta.t3_keywords >= 0;
    items.push({ w: W.steady, type: 'progress', scope: 'company', text: `ASO 到榜 T3 关键词较上周${up ? '增加' : '减少'} ${Math.abs(aso.delta.t3_keywords)} 个` });
  }

  items.sort((a, b) => a.w - b.w);
  return items.slice(0, 8).map((i) => ({
    type: i.type,
    text: i.text,
    ...(i.scope ? { scope: i.scope } : {}),
    ...(i.dept_id !== undefined && i.dept_id !== null ? { dept_id: Number(i.dept_id) } : {}),
  }));
}

// —— 审计 R4 P1-10：缺失的对照周期（上周/上月/上季没有 ASO/CPS 数据）保留 null ——
// 以前一律 Number(x)||0 转成 0，delta 就成了「本周 − 0」的假增量，周报会写「较上周增加 X」。
// 有数据时维持原有数值口径；无数据时整组为 null，delta* 返回 null（前端显示「—」）。
function hasAsoDashboardData(dashboard) {
  if (!dashboard) return false;
  const s = dashboard.summary || {};
  return (Array.isArray(dashboard.trend) && dashboard.trend.length > 0)
    || Number(s.optimized_keywords) > 0 || Number(s.total_volume) > 0 || Number(s.total_cost) > 0;
}

function hasCpsDashboardData(dashboard) {
  if (!dashboard) return false;
  const p = dashboard.period || {};
  if (p.recorded_rows !== undefined) return Number(p.recorded_rows) > 0;
  return Number(p.actual_amount) > 0 || Number(p.actual_count) > 0 || Number(p.effective_amount) > 0
    || (Array.isArray(dashboard.trend) && dashboard.trend.length > 0);
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function roundOrNull(value, digits = 0) {
  const n = numberOrNull(value);
  return n === null ? null : round(n, digits);
}

function deltaValue(current, compare, digits = 0) {
  // 任一侧缺失 → 不算增量（null），绝不能把缺失当 0 相减
  const a = numberOrNull(current);
  const b = numberOrNull(compare);
  if (a === null || b === null) return null;
  return round(a - b, digits);
}

function deltaRate(current, compare) {
  const a = numberOrNull(current);
  const b = numberOrNull(compare);
  if (a === null || b === null) return null;
  return round((a - b) * 100, 2);
}

const NULL_ASO_SUMMARY = {
  optimized_keywords: null, t1_keywords: null, t1_2_keywords: null, t3_keywords: null,
  t3_rate: null, t1_rate: null, t1_2_rate: null, total_volume: null, total_cost: null,
};
const NULL_CPS_SUMMARY = {
  actual_amount: null, actual_count: null, effective_amount: null, effective_count: null,
  new_sign: null, renewal: null, refund_count: null, after_sale_refund: null,
  refund_rate: null, complaint_rate: null, complaints: null, alert_count: null,
};

function normalizeAsoSummary(dashboard, hasData = hasAsoDashboardData(dashboard)) {
  if (!hasData) return { ...NULL_ASO_SUMMARY };
  const s = dashboard?.summary || {};
  const hasT1 = s.t1_keywords !== undefined && s.t1_keywords !== null;
  const hasT1Rate = s.t1_rate !== undefined && s.t1_rate !== null;
  return {
    optimized_keywords: Number(s.optimized_keywords) || 0,
    t1_keywords: Number(hasT1 ? s.t1_keywords : s.t1_2_keywords) || 0,
    t1_2_keywords: Number(s.t1_2_keywords) || 0,
    t3_keywords: Number(s.t3_keywords) || 0,
    t3_rate: Number(s.t3_rate) || 0,
    t1_rate: Number(hasT1Rate ? s.t1_rate : s.t1_2_rate) || 0,
    t1_2_rate: Number(s.t1_2_rate) || 0,
    total_volume: Number(s.total_volume) || 0,
    total_cost: round(s.total_cost, 2),
  };
}

function normalizeCpsSummary(dashboard, hasData = hasCpsDashboardData(dashboard)) {
  if (!hasData) return { ...NULL_CPS_SUMMARY };
  const p = dashboard?.period || {};
  return {
    actual_amount: round(p.actual_amount, 2),
    actual_count: Number(p.actual_count) || 0,
    effective_amount: round(p.effective_amount, 2),
    effective_count: Number(p.effective_count) || 0,
    new_sign: Number(p.new_sign) || 0,
    renewal: Number(p.renewal) || 0,
    refund_count: (Number(p.new_refund) || 0) + (Number(p.renewal_refund) || 0),
    after_sale_refund: Number(p.after_sale_refund) || 0,
    refund_rate: Number(p.refund_rate) || 0,
    complaint_rate: Number(p.complaint_rate) || 0,
    complaints: Number(p.complaints) || 0,
    alert_count: Number(dashboard?.alert_count) || 0,
  };
}

function normalizeCpsDayOverDay(dashboard) {
  const d = dashboard?.day_over_day || {};
  const toPct = value => (value == null ? null : round(Number(value) * 100, 2));
  return {
    current_date: d.current_date || null,
    compare_date: d.compare_date || null,
    actual_amount: roundOrNull(d.actual_amount, 2),
    actual_count: numberOrNull(d.actual_count),
    refund_count: numberOrNull(d.refund_count),
    actual_amount_delta: roundOrNull(d.actual_amount_delta, 2),
    actual_amount_delta_pct: toPct(d.actual_amount_delta_pct),
    actual_count_delta: numberOrNull(d.actual_count_delta),
    actual_count_delta_pct: toPct(d.actual_count_delta_pct),
    refund_count_delta: numberOrNull(d.refund_count_delta),
    refund_count_delta_pct: toPct(d.refund_count_delta_pct),
  };
}

function emptyKeywordChanges() {
  return { new_t1: [], new_t3: [], lost_t1: [], lost_t3: [] };
}

async function buildBusinessSummary(weekStartStr, weekEndStr, options = {}) {
  const prevWeekStart = moment(weekStartStr).subtract(7, 'days').format('YYYY-MM-DD');
  const prevWeekEnd = moment(weekEndStr).subtract(7, 'days').format('YYYY-MM-DD');
  const businessSummary = {};

  if (options.includeAso) {
    try {
      const [currentAso, compareAso] = await Promise.all([
        asoDashboardService.getDashboard({ start_date: weekStartStr, end_date: weekEndStr, summary_only: true }),
        asoDashboardService.getDashboard({ start_date: prevWeekStart, end_date: prevWeekEnd, summary_only: true }),
      ]);
      const currentHasData = hasAsoDashboardData(currentAso);
      const compareHasData = hasAsoDashboardData(compareAso);
      const current = normalizeAsoSummary(currentAso, currentHasData);
      const compare = normalizeAsoSummary(compareAso, compareHasData);
      const trend = Array.isArray(currentAso?.trend) ? currentAso.trend : [];
      businessSummary.aso = {
        enabled: true,
        period: { start: weekStartStr, end: weekEndStr },
        has_data: currentHasData,
        compare_available: compareHasData,
        current,
        compare,
        delta: {
          optimized_keywords: deltaValue(current.optimized_keywords, compare.optimized_keywords),
          t1_keywords: deltaValue(current.t1_keywords, compare.t1_keywords),
          t3_keywords: deltaValue(current.t3_keywords, compare.t3_keywords),
          total_volume: deltaValue(current.total_volume, compare.total_volume),
          total_cost: deltaValue(current.total_cost, compare.total_cost, 2),
          t3_rate_pt: deltaRate(current.t3_rate, compare.t3_rate),
        },
        trend_7d: trend.map(item => ({
          date: item.date,
          t3_keywords: Number(item.t3_keywords) || 0,
          total_volume: Number(item.total_volume) || 0,
          avg_rank: item.avg_rank,
        })),
        keyword_changes: currentAso?.keyword_changes || emptyKeywordChanges(),
      };
    } catch (err) {
      console.error('周报 ASO 数据聚合失败:', err);
      businessSummary.aso = { enabled: true, has_data: false, error: 'ASO 数据读取失败' };
    }
  } else {
    businessSummary.aso = { enabled: false, has_data: false, reason: '当前账号无 ASO 查看权限' };
  }

  if (options.includeCps) {
    try {
      const cpsBaseQuery = options.cpsChannelId ? { channel_ids: String(options.cpsChannelId) } : {};
      const [currentCps, compareCps] = await Promise.all([
        cpsDashboardService.getDashboard({ ...cpsBaseQuery, __scoped: true, start_date: weekStartStr, end_date: weekEndStr, granularity: 'day', summary_only: true }),
        cpsDashboardService.getDashboard({ ...cpsBaseQuery, __scoped: true, start_date: prevWeekStart, end_date: prevWeekEnd, granularity: 'day', summary_only: true }),
      ]);
      const currentHasData = hasCpsDashboardData(currentCps);
      const compareHasData = hasCpsDashboardData(compareCps);
      const current = normalizeCpsSummary(currentCps, currentHasData);
      const compare = normalizeCpsSummary(compareCps, compareHasData);
      const trend = Array.isArray(currentCps?.trend) ? currentCps.trend : [];
      businessSummary.cps = {
        enabled: true,
        period: { start: weekStartStr, end: weekEndStr },
        has_data: currentHasData,
        compare_available: compareHasData,
        current,
        compare,
        delta: {
          actual_amount: deltaValue(current.actual_amount, compare.actual_amount, 2),
          actual_count: deltaValue(current.actual_count, compare.actual_count),
          effective_amount: deltaValue(current.effective_amount, compare.effective_amount, 2),
          new_sign: deltaValue(current.new_sign, compare.new_sign),
          renewal: deltaValue(current.renewal, compare.renewal),
          refund_count: deltaValue(current.refund_count, compare.refund_count),
          complaints: deltaValue(current.complaints, compare.complaints),
        },
        trend_7d: trend.map(item => ({
          date: item.date,
          amount: round(item.amount, 2),
          count: Number(item.count) || 0,
          new_sign: Number(item.new_sign) || 0,
          renewal: Number(item.renewal) || 0,
          refund: Number(item.refund) || 0,
          complaints: Number(item.complaints) || 0,
        })),
        top_channels: currentCps?.top_channels || [],
        day_over_day: normalizeCpsDayOverDay(currentCps),
        alerts: {
          alert_count: Number(currentCps?.alert_count) || 0,
        },
      };
    } catch (err) {
      console.error('周报 CPS 数据聚合失败:', err);
      businessSummary.cps = { enabled: true, has_data: false, error: 'CPS 投流数据读取失败' };
    }
  } else {
    businessSummary.cps = { enabled: false, has_data: false, reason: '当前账号无 CPS 查看权限' };
  }

  return businessSummary;
}

/**
 * 生成周报数据
 * @param {Date} weekStart - 本周开始日期
 * @param {Date} weekEnd - 本周结束日期
 */
// ===== 月度/季度 KPI 重建辅助 =====
// KPI 是「季度累计」值(Kpi 表按 quarter 存)，无按月存储。月度部门/分组 GMV 由「周报快照差分」重建：
// 某月增量 = 月末快照累计 − 月初(上月末)快照累计；仅当两快照同季度才差分，跨季度(即该月为季首月)则用月末累计本身。

function quarterOf(dateStr) {
  const m = moment(dateStr);
  return { q: `Q${m.quarter()}`, qNum: m.quarter(), year: m.year() };
}

// 快照行归一 key：dept_id + 归一化指标名（容忍口径改名）。
function snapKey(row) {
  return `${row.dept_id}|${normIndicator(row.indicator)}`;
}

// 用某份历史周报做快照来源时，其 kpi_summary 取的是生成时刻的季度累计值。
// controller 允许传任意 week_start/week_end 原地 update，重生成历史周报会把「当前累计」写进历史快照。
// 生成日与 week_end 相隔过大(阈值：10 天)即视为「事后补生成」，其快照非当周口径，不可用于差分。
const SNAPSHOT_STALE_MAX_DAYS = 10;

// 月度差分的「月末快照」允许距月末的最大天数：正常周节奏下当月最后一份周报的 week_end
// 最多早于月末 6 天，留 10 天余量。超出即说明当月末根本没有周报(如 cron 停机整月漏跑)。
const MONTH_END_SNAPSHOT_MAX_LAG_DAYS = 10;

// 月初基线快照允许早于月初的最大天数：上月最后一份周报的 week_end 正常最多早于月初 6 天。
// 超出即说明月初附近根本没有可用周报，基线缺失 → 月度差分不做（2026-09-04 S3）。
const MONTH_START_SNAPSHOT_MAX_LAG_DAYS = 10;

// stale 快照的回退深度：同一周可能有多份历史周报（早年每次生成都 insert），
// 最新一份 stale 时继续往前找，找到第一份非 stale 的为止。
const SNAPSHOT_CANDIDATES = 6;

// 取指定日期界内最近一份【非 stale】周报快照的 kpi_summary（按 scope 过滤），返回 {week_end, quarter, year, rows} 或 null。
// 2026-09-04 S3：此前最新一份 stale 就直接返回 null，月度回顾因此失去月初基线，
// 而调用方又把「无基线」当成「跨季度」处理 → 整季累计被当成当月新增输出。现在 stale 的跳过继续找。
async function loadReportKpiSnapshot(cutoffDateStr, inclusive, scopePred) {
  try {
    const where = { week_end: inclusive ? { [Op.lte]: cutoffDateStr } : { [Op.lt]: cutoffDateStr } };
    const reps = await WeeklyReport.findAll({
      systemBypass: '周报月度回顾：按 scopePred 筛选共享快照内的 KPI 行',
      where, order: [['week_end', 'DESC'], ['generated_at', 'DESC']], limit: SNAPSHOT_CANDIDATES,
    });
    for (const rep of reps) {
      if (!rep.content_json || !Array.isArray(rep.content_json.kpi_summary)) continue;
      // 守卫：生成日口径不等于历史快照口径，间隔过大则丢弃，避免毒化月度/季度差分。
      if (rep.generated_at) {
        const staleDays = Math.abs(moment(rep.generated_at).diff(moment(rep.week_end), 'days'));
        if (staleDays > SNAPSHOT_STALE_MAX_DAYS) {
          console.error(`周报快照口径可疑(生成日与 week_end 相隔 ${staleDays} 天)，跳过并回退更早一份：week_end=${rep.week_end}`);
          continue;
        }
      }
      const rows = rep.content_json.kpi_summary.filter(scopePred);
      const qi = quarterOf(rep.week_end);
      return { week_end: rep.week_end, quarter: qi.q, year: qi.year, rows };
    }
    return null;
  } catch (e) {
    console.error('读取周报快照失败:', e.message);
    return null;
  }
}

// 构造「较早快照 → 较晚快照」的增量 Map(key → {dept_id,dept_name,indicator,unit,inc})。跨季度(sameQuarter=false)时增量=较晚累计本身。去利润。
function buildIncrementMap(laterRows, earlierRows, sameQuarter) {
  const earlier = new Map();
  if (sameQuarter && Array.isArray(earlierRows)) earlierRows.forEach(r => earlier.set(snapKey(r), Number(r.actual) || 0));
  const out = new Map();
  (laterRows || []).forEach(r => {
    if (isProfitIndicator(r.indicator)) return; // 净利润：推算值，剔除
    out.set(snapKey(r), {
      dept_id: r.dept_id,
      dept_name: r.dept_name,
      indicator: r.indicator,
      unit: r.unit,
      inc: round((Number(r.actual) || 0) - (sameQuarter ? (earlier.get(snapKey(r)) || 0) : 0), 1),
    });
  });
  return out;
}

// 从增量 Map 汇出各部门 GMV 增量。2026-08-10 口径：只认汇总行 indicator==='GMV',
// 不再用独立 GMV 类指标求和兜底(它们与部门 GMV 无构成关系)。
function deptGmvIncrements(incMap) {
  const res = new Map();
  for (const v of incMap.values()) {
    if (v.indicator !== 'GMV') continue;
    const prev = res.get(v.dept_id);
    res.set(v.dept_id, { dept_id: v.dept_id, dept_name: v.dept_name, gmv_inc: round((prev?.gmv_inc || 0) + v.inc, 1) });
  }
  return res;
}

// 月度 KPI 回顾：部门 GMV 本月新增 + 环比上月新增 + 分组(拆分行)明细。基于周报快照差分。
async function buildMonthlyKpiRecap(recapMonthMoment, scope) {
  const scopePred = scope.pred;
  const mStart = moment(recapMonthMoment).startOf('month').format('YYYY-MM-DD');
  const pmStart = moment(recapMonthMoment).subtract(1, 'month').startOf('month').format('YYYY-MM-DD');
  const mEnd = moment(recapMonthMoment).endOf('month').format('YYYY-MM-DD');

  // 三份快照：本月末(≤mEnd)、上月末(<mStart)、上上月末(<pmStart)
  const [endSnap, startSnap, prevStartSnap] = await Promise.all([
    loadReportKpiSnapshot(mEnd, true, scopePred),
    loadReportKpiSnapshot(mStart, false, scopePred),
    loadReportKpiSnapshot(pmStart, false, scopePred),
  ]);

  if (!endSnap || !endSnap.rows.length) {
    return { has_data: false, reason: '缺少本月末周报快照，无法重建月度业务数据' };
  }
  // 月末快照必须真的落在回顾月内：loadReportKpiSnapshot 只保证 week_end ≤ 月末，
  // 回顾月整月没有周报时它会一路退到上月甚至更早，与 startSnap 取到同一份 →
  // 全指标差分恒为 0，会被当成「本月零增长」输出，而不是「缺快照」。
  const endLagDays = moment(mEnd).diff(moment(endSnap.week_end), 'days');
  if (moment(endSnap.week_end).isBefore(mStart) || endLagDays > MONTH_END_SNAPSHOT_MAX_LAG_DAYS) {
    return {
      has_data: false,
      reason: `缺少本月末周报快照（最近一份为 ${endSnap.week_end}，距 ${mEnd} 已 ${endLagDays} 天），无法重建月度业务数据`,
    };
  }

  const sameQ = (a, b) => !!(a && b && a.quarter === b.quarter && a.year === b.year);
  const lagDays = (later, earlier) => moment(later).diff(moment(earlier), 'days');
  // 月初基线是否可用：存在、与月末同季度、且离月初不超过 MONTH_START_SNAPSHOT_MAX_LAG_DAYS。
  const usableBaseline = (snap, laterSnap, monthStartStr) => !!(snap && sameQ(laterSnap, snap)
    && lagDays(monthStartStr, snap.week_end) <= MONTH_START_SNAPSHOT_MAX_LAG_DAYS);
  const isQuarterFirstMonth = (m) => moment(m).month() % 3 === 0; // 1/4/7/10 月

  // 本月增量：季首月「当月新增 = 季度累计」，不需要基线；其余月份必须有月初基线（同季度的上月末快照）。
  // 2026-09-04 S3：此前基线缺失（被 stale 守卫判掉）时 sameQ(endSnap, null) 恒 false，
  // 整季累计被当成「当月新增」且 has_data=true（127 号周报 8 月 555 万 vs 真值 955 万）。
  // 基线缺失就如实说缺失，不给错数。
  let baseRows = null;
  if (!isQuarterFirstMonth(recapMonthMoment)) {
    if (!usableBaseline(startSnap, endSnap, mStart)) {
      return {
        has_data: false,
        reason: startSnap
          ? `缺少月初基线快照（最近一份可用为 ${startSnap.week_end}，与 ${mStart} 不在同一季度或相隔过久），无法重建月度业务数据`
          : `缺少月初基线快照（${mStart} 之前没有可用的周报快照），无法重建月度业务数据`,
      };
    }
    baseRows = startSnap.rows;
  }
  const thisMap = buildIncrementMap(endSnap.rows, baseRows, !!baseRows);

  // 上月增量（环比用）：同一套判定——上月是季首月时用其季度累计；否则需要上上月末的同季度基线。
  let lastMap = null;
  const prevMonthMoment = moment(recapMonthMoment).subtract(1, 'month');
  if (startSnap && lagDays(mStart, startSnap.week_end) <= MONTH_START_SNAPSHOT_MAX_LAG_DAYS) {
    if (isQuarterFirstMonth(prevMonthMoment)) {
      lastMap = buildIncrementMap(startSnap.rows, null, false);
    } else if (usableBaseline(prevStartSnap, startSnap, pmStart)) {
      lastMap = buildIncrementMap(startSnap.rows, prevStartSnap.rows, true);
    }
  }

  const thisDept = deptGmvIncrements(thisMap);
  const lastDept = lastMap ? deptGmvIncrements(lastMap) : null;

  const departments = [...thisDept.values()].map(d => {
    const prev = lastDept ? lastDept.get(d.dept_id) : null;
    return { dept_id: d.dept_id, dept_name: d.dept_name, gmv_inc: d.gmv_inc, gmv_inc_mom: prev ? round(d.gmv_inc - prev.gmv_inc, 1) : null };
  }).sort((a, b) => (DEPT_SORT_ORDER[a.dept_id] ?? 99) - (DEPT_SORT_ORDER[b.dept_id] ?? 99));

  // 合计（2026-08-23 业务口径）= 拓展组 GMV 增量 + 私域组 GMV 增量。
  // 白名单外部门不进合计（departments 明细仍完整展示）；独立业务线默认不叠加。
  const extraIncOf = (map) => {
    if (!map) return 0;
    let s = 0;
    for (const v of map.values()) if (DEPT_TOTAL_EXTRA_INDICATORS.includes(v.indicator)) s += v.inc;
    return s;
  };
  const monthlyCompanyView = !(scope && scope.deptFilter);
  const inTotalDepts = monthlyCompanyView ? departments.filter(d => isDeptInGmvTotal(d.dept_id)) : departments;
  const totalInc = round(inTotalDepts.reduce((s, d) => s + (d.gmv_inc || 0), 0) + (monthlyCompanyView ? extraIncOf(thisMap) : 0), 1);
  const totalIncMom = (lastDept && inTotalDepts.every(d => d.gmv_inc_mom != null))
    ? round(inTotalDepts.reduce((s, d) => s + (d.gmv_inc_mom || 0), 0) + (monthlyCompanyView ? (extraIncOf(thisMap) - extraIncOf(lastMap)) : 0), 1)
    : null;

  // 分组明细：GMV 拆分行(私域/学习会员等)本月新增 + 环比
  const groups = [];
  for (const v of thisMap.values()) {
    if (!isGmvSplitIndicator(v.indicator)) continue;
    const prev = lastMap ? lastMap.get(snapKey(v)) : null;
    groups.push({ label: `${v.dept_name} · ${v.indicator}`, inc: v.inc, inc_mom: prev ? round(v.inc - prev.inc, 1) : null });
  }

  return {
    has_data: true,
    approximate: true, // 基于周报快照差分，为近似值
    total_gmv_inc: totalInc,
    total_gmv_inc_mom: totalIncMom,
    departments,
    groups,
    snapshot_dates: { month_end: endSnap.week_end, month_start: baseRows ? startSnap.week_end : null },
  };
}

// 月度规则结论（无 LLM，去净利润）。
function generateMonthlyRuleConclusion(label, kpiRecap, aso, cps) {
  const parts = [];
  if (kpiRecap && kpiRecap.has_data) {
    let s = `${label}部门 GMV 合计新增 ${kpiRecap.total_gmv_inc} 万`;
    if (kpiRecap.total_gmv_inc_mom != null) s += `，环比上月${kpiRecap.total_gmv_inc_mom >= 0 ? '增加' : '减少'} ${Math.abs(kpiRecap.total_gmv_inc_mom)} 万`;
    const deptSeg = (kpiRecap.departments || []).filter(d => d.gmv_inc).map(d => `${d.dept_name} ${d.gmv_inc >= 0 ? '+' : ''}${d.gmv_inc} 万`);
    if (deptSeg.length) s += `（${deptSeg.join('、')}）`;
    parts.push(s + '。');
  }
  if (aso && aso.has_data && aso.delta && Math.abs(aso.delta.t3_keywords || 0) > 0) {
    parts.push(`ASO 到榜 T3 关键词较上月${aso.delta.t3_keywords >= 0 ? '增加' : '减少'} ${Math.abs(aso.delta.t3_keywords)} 个。`);
  }
  if (cps && cps.has_data && cps.delta && Math.abs(cps.delta.actual_amount || 0) > 0) {
    parts.push(`CPS 投流实收较上月${cps.delta.actual_amount >= 0 ? '增加' : '减少'} ${Math.abs(Math.round(cps.delta.actual_amount))} 元。`);
  }
  if (!parts.length) parts.push(`${label}暂无可对比的完整月度业务数据。`);
  if (kpiRecap && kpiRecap.approximate) parts.push('（部门/分组 GMV 为周报快照差分近似值）');
  return parts.join('');
}

// 上月全月数据回顾（跨月/每月第一份周报时补充）：整月 ASO/CPS + 月环比(对上上月)。
// 只放数据、不含工作小结；数据缺失如实标注 has_data=false，不假装完整。
async function buildMonthlyRecap(recapMonthMoment, options = {}, scope = null) {
  const mStart = moment(recapMonthMoment).startOf('month').format('YYYY-MM-DD');
  const mEnd = moment(recapMonthMoment).endOf('month').format('YYYY-MM-DD');
  const pmStart = moment(recapMonthMoment).subtract(1, 'month').startOf('month').format('YYYY-MM-DD');
  const pmEnd = moment(recapMonthMoment).subtract(1, 'month').endOf('month').format('YYYY-MM-DD');
  const recap = {
    month: moment(recapMonthMoment).format('YYYY-MM'),
    label: moment(recapMonthMoment).format('M月'),
    period: { start: mStart, end: mEnd },
    compare_period: { start: pmStart, end: pmEnd },
  };

  if (options.includeAso) {
    try {
      const [cur, prev] = await Promise.all([
        asoDashboardService.getDashboard({ start_date: mStart, end_date: mEnd, summary_only: true }),
        asoDashboardService.getDashboard({ start_date: pmStart, end_date: pmEnd, summary_only: true }),
      ]);
      const currentHasData = hasAsoDashboardData(cur);
      const compareHasData = hasAsoDashboardData(prev);
      const current = normalizeAsoSummary(cur, currentHasData);
      const compare = normalizeAsoSummary(prev, compareHasData);
      recap.aso = {
        enabled: true,
        has_data: currentHasData,
        compare_available: compareHasData,
        current, compare,
        delta: {
          optimized_keywords: deltaValue(current.optimized_keywords, compare.optimized_keywords),
          t1_keywords: deltaValue(current.t1_keywords, compare.t1_keywords),
          t3_keywords: deltaValue(current.t3_keywords, compare.t3_keywords),
          total_volume: deltaValue(current.total_volume, compare.total_volume),
          total_cost: deltaValue(current.total_cost, compare.total_cost, 2),
          t3_rate_pt: deltaRate(current.t3_rate, compare.t3_rate),
        },
      };
    } catch (err) {
      console.error('月度回顾 ASO 聚合失败:', err.message);
      recap.aso = { enabled: true, has_data: false, error: 'ASO 月度数据读取失败' };
    }
  } else {
    recap.aso = { enabled: false, has_data: false };
  }

  if (options.includeCps) {
    try {
      const cpsBaseQuery = options.cpsChannelId ? { channel_ids: String(options.cpsChannelId) } : {};
      const [cur, prev] = await Promise.all([
        cpsDashboardService.getDashboard({ ...cpsBaseQuery, __scoped: true, start_date: mStart, end_date: mEnd, granularity: 'day', summary_only: true }),
        cpsDashboardService.getDashboard({ ...cpsBaseQuery, __scoped: true, start_date: pmStart, end_date: pmEnd, granularity: 'day', summary_only: true }),
      ]);
      const currentHasData = hasCpsDashboardData(cur);
      const compareHasData = hasCpsDashboardData(prev);
      const current = normalizeCpsSummary(cur, currentHasData);
      const compare = normalizeCpsSummary(prev, compareHasData);
      recap.cps = {
        enabled: true,
        has_data: currentHasData,
        compare_available: compareHasData,
        current, compare,
        delta: {
          actual_amount: deltaValue(current.actual_amount, compare.actual_amount, 2),
          actual_count: deltaValue(current.actual_count, compare.actual_count),
          new_sign: deltaValue(current.new_sign, compare.new_sign),
          renewal: deltaValue(current.renewal, compare.renewal),
          refund_count: deltaValue(current.refund_count, compare.refund_count),
        },
      };
    } catch (err) {
      console.error('月度回顾 CPS 聚合失败:', err.message);
      recap.cps = { enabled: true, has_data: false, error: 'CPS 月度数据读取失败' };
    }
  } else {
    recap.cps = { enabled: false, has_data: false };
  }

  // 部门/分组 GMV 月度数据（周报快照差分重建）+ 月度核心结论（规则版，无 LLM）
  if (scope) {
    try {
      recap.kpi = await buildMonthlyKpiRecap(recapMonthMoment, scope);
    } catch (err) {
      console.error('月度回顾 KPI 差分失败:', err.message);
      recap.kpi = { has_data: false, error: '月度 KPI 差分失败' };
    }
  } else {
    recap.kpi = { has_data: false, reason: '无部门范围上下文' };
  }
  recap.conclusion = {
    text: generateMonthlyRuleConclusion(recap.label, recap.kpi, recap.aso, recap.cps),
    source: 'rule',
  };

  return recap;
}

// 判定本周报是否触发「季度回顾」：即所回顾的自然月是某季度的末月(3/6/9/12月)，则该季度刚完整结束。
// 返回 {quarter,qNum,year, start,end, prevQuarter,prevYear, prevStart,prevEnd, label} 或 null。
function resolveRecapQuarter(recapMonthMoment) {
  if (!recapMonthMoment) return null;
  const m = moment(recapMonthMoment);
  const monthIdx = m.month(); // 0-based：2/5/8/11 = Mar/Jun/Sep/Dec
  if (![2, 5, 8, 11].includes(monthIdx)) return null;
  const qNum = m.quarter();
  const year = m.year();
  const qStartM = moment(m).startOf('quarter');
  const qEndM = moment(m).endOf('quarter');
  const pqStartM = moment(qStartM).subtract(1, 'quarter').startOf('quarter');
  const pqEndM = moment(qStartM).subtract(1, 'day');
  return {
    quarter: `Q${qNum}`, qNum, year,
    label: `Q${qNum}`,
    start: qStartM.format('YYYY-MM-DD'), end: qEndM.format('YYYY-MM-DD'),
    prevQuarter: `Q${pqStartM.quarter()}`, prevYear: pqStartM.year(),
    prevStart: pqStartM.format('YYYY-MM-DD'), prevEnd: pqEndM.format('YYYY-MM-DD'),
  };
}

// 季度全季数据回顾（跨季度/季末月的第一份周报时补充）。
// 部门/分组 KPI 直接查 Kpi 历史季度行(季末即最终累计，口径干净)；QoQ 对上一季度；ASO/CPS 全季 + 季环比。去净利润。
async function buildQuarterlyRecap(qInfo, options = {}, scope = null) {
  const recap = {
    quarter: qInfo.quarter, label: qInfo.label, year: qInfo.year,
    period: { start: qInfo.start, end: qInfo.end },
    compare_quarter: { label: qInfo.prevQuarter, year: qInfo.prevYear, start: qInfo.prevStart, end: qInfo.prevEnd },
  };

  // 1) 部门/分组 KPI —— 直接查 Kpi 表(本季 + 上季)，复用 buildDeptKpiSummary(时间进度=100，季末口径)。
  try {
    const where = { quarter: qInfo.quarter, year: qInfo.year };
    const prevWhere = { quarter: qInfo.prevQuarter, year: qInfo.prevYear };
    if (scope && scope.deptFilter) { where.dept_id = scope.deptFilter; prevWhere.dept_id = scope.deptFilter; }
    else if (scope && scope.excludeDeptIds && scope.excludeDeptIds.length) {
      where.dept_id = { [Op.notIn]: scope.excludeDeptIds };
      prevWhere.dept_id = { [Op.notIn]: scope.excludeDeptIds };
    }
    const [curKpisRaw, prevKpisRaw] = await Promise.all([Kpi.findAll({ where: markScoped(where) }), Kpi.findAll({ where: markScoped(prevWhere) })]);
    // 与周报主体同口径剔除已归档指标：否则 10 月首份周报的季度回顾会突然冒出
    // 「私域（语培）GMV 1/120（1%）」这类周度主体从未展示过的死指标（审计 DT-N1）
    const { excludeArchived } = require('../utils/indicatorLifecycle');
    const curKpis = excludeArchived(curKpisRaw);
    const prevKpis = excludeArchived(prevKpisRaw);
    const toSummary = (rows) => rows.map(kpi => ({
      dept_id: kpi.dept_id,
      dept_name: (options.deptMap && options.deptMap[kpi.dept_id]) || '未知部门',
      indicator: kpi.indicator_name,
      target: fmtNum(kpi.target, kpi.unit),
      actual: fmtNum(kpi.actual, kpi.unit),
      completion_rate: percentRate(kpi.actual, kpi.target),
      unit: displayUnit(kpi.unit),
    }));
    const curSummary = toSummary(curKpis);
    const prevSummary = toSummary(prevKpis);
    // 季末视角：时间进度=100，wow_* 实为 QoQ(本季−上季)
    const deptSummary = buildDeptKpiSummary(curSummary, prevSummary, 100, { companyView: !(scope && scope.deptFilter) });
    // 分组明细：各组 GMV(汇总行 + 拆分行)完成率
    const groups = curSummary
      .filter(k => k.indicator === 'GMV' || isGmvSplitIndicator(k.indicator))
      .map(k => ({ label: `${k.dept_name} · ${k.indicator}`, actual: k.actual, target: k.target, rate: k.completion_rate, unit: k.unit }));
    recap.kpi = {
      has_data: curSummary.length > 0,
      total_gmv: deptSummary.total_gmv,     // {actual,target,rate,wow_actual_delta(=QoQ)}
      departments: deptSummary.departments, // 含 gmv{...status} + others
      groups,
    };
  } catch (err) {
    console.error('季度回顾 KPI 聚合失败:', err.message);
    recap.kpi = { has_data: false, error: '季度 KPI 读取失败' };
  }

  // 2) ASO 全季 + 季环比
  if (options.includeAso) {
    try {
      const [cur, prev] = await Promise.all([
        asoDashboardService.getDashboard({ start_date: qInfo.start, end_date: qInfo.end, summary_only: true }),
        asoDashboardService.getDashboard({ start_date: qInfo.prevStart, end_date: qInfo.prevEnd, summary_only: true }),
      ]);
      const currentHasData = hasAsoDashboardData(cur);
      const compareHasData = hasAsoDashboardData(prev);
      const current = normalizeAsoSummary(cur, currentHasData);
      const compare = normalizeAsoSummary(prev, compareHasData);
      recap.aso = {
        enabled: true,
        has_data: currentHasData,
        compare_available: compareHasData,
        current, compare,
        delta: {
          optimized_keywords: deltaValue(current.optimized_keywords, compare.optimized_keywords),
          t3_keywords: deltaValue(current.t3_keywords, compare.t3_keywords),
          total_volume: deltaValue(current.total_volume, compare.total_volume),
          total_cost: deltaValue(current.total_cost, compare.total_cost, 2),
          t3_rate_pt: deltaRate(current.t3_rate, compare.t3_rate),
        },
      };
    } catch (err) {
      console.error('季度回顾 ASO 聚合失败:', err.message);
      recap.aso = { enabled: true, has_data: false, error: 'ASO 季度数据读取失败' };
    }
  } else {
    recap.aso = { enabled: false, has_data: false };
  }

  // 3) CPS 全季 + 季环比
  if (options.includeCps) {
    try {
      const cpsBaseQuery = options.cpsChannelId ? { channel_ids: String(options.cpsChannelId) } : {};
      const [cur, prev] = await Promise.all([
        cpsDashboardService.getDashboard({ ...cpsBaseQuery, __scoped: true, start_date: qInfo.start, end_date: qInfo.end, granularity: 'day', summary_only: true }),
        cpsDashboardService.getDashboard({ ...cpsBaseQuery, __scoped: true, start_date: qInfo.prevStart, end_date: qInfo.prevEnd, granularity: 'day', summary_only: true }),
      ]);
      const currentHasData = hasCpsDashboardData(cur);
      const compareHasData = hasCpsDashboardData(prev);
      const current = normalizeCpsSummary(cur, currentHasData);
      const compare = normalizeCpsSummary(prev, compareHasData);
      recap.cps = {
        enabled: true,
        has_data: currentHasData,
        compare_available: compareHasData,
        current, compare,
        delta: {
          actual_amount: deltaValue(current.actual_amount, compare.actual_amount, 2),
          actual_count: deltaValue(current.actual_count, compare.actual_count),
          new_sign: deltaValue(current.new_sign, compare.new_sign),
          renewal: deltaValue(current.renewal, compare.renewal),
          refund_count: deltaValue(current.refund_count, compare.refund_count),
        },
      };
    } catch (err) {
      console.error('季度回顾 CPS 聚合失败:', err.message);
      recap.cps = { enabled: true, has_data: false, error: 'CPS 季度数据读取失败' };
    }
  } else {
    recap.cps = { enabled: false, has_data: false };
  }

  recap.conclusion = { text: generateQuarterlyRuleConclusion(recap), source: 'rule' };
  return recap;
}

// 季度规则结论（无 LLM，去净利润）。
function generateQuarterlyRuleConclusion(recap) {
  const parts = [];
  const kpi = recap.kpi;
  if (kpi && kpi.has_data && kpi.total_gmv && (kpi.total_gmv.actual || kpi.total_gmv.target)) {
    const tg = kpi.total_gmv;
    let s = `${recap.label} 部门 GMV 合计 ${tg.actual} 万（完成率 ${tg.rate}%`;
    if (tg.wow_actual_delta != null) s += `，环比上季度${tg.wow_actual_delta >= 0 ? '增加' : '减少'} ${Math.abs(tg.wow_actual_delta)} 万`;
    s += '）';
    const deptSeg = (kpi.departments || []).filter(d => d.gmv).map(d => `${d.dept_name} ${d.gmv.actual}万/${d.gmv.rate}%`);
    if (deptSeg.length) s += `。${deptSeg.join('、')}`;
    parts.push(s + '。');
    const behind = (kpi.departments || []).filter(d => d.gmv && d.gmv.status === 'behind').map(d => d.dept_name);
    if (behind.length) parts.push(`未达季度目标：${behind.join('、')}。`);
  }
  if (recap.aso && recap.aso.has_data && recap.aso.delta && Math.abs(recap.aso.delta.t3_keywords || 0) > 0) {
    parts.push(`ASO 全季到榜 T3 关键词较上季${recap.aso.delta.t3_keywords >= 0 ? '增加' : '减少'} ${Math.abs(recap.aso.delta.t3_keywords)} 个。`);
  }
  if (recap.cps && recap.cps.has_data && recap.cps.delta && Math.abs(recap.cps.delta.actual_amount || 0) > 0) {
    parts.push(`CPS 全季投流实收较上季${recap.cps.delta.actual_amount >= 0 ? '增加' : '减少'} ${Math.abs(Math.round(recap.cps.delta.actual_amount))} 元。`);
  }
  if (!parts.length) parts.push(`${recap.label} 暂无可对比的完整季度业务数据。`);
  return parts.join('');
}

// 判定本周报是否为"某自然月结束后的第一份周报"，是则返回该刚结束的自然月(moment)，否则 null。
// 规则：本周结束日所在月的 1 号落在 (上周结束日, 本周结束日] 区间内 → 上一个自然月刚完整结束、本周是其后第一份周报。
// 对齐周界/跨月两种情况都能恰好命中一次(每月第一份周报)。
function resolveRecapMonth(weekEndStr) {
  const weekEndM = moment(weekEndStr);
  const prevWeekEndM = moment(weekEndStr).subtract(7, 'days');
  const firstOfCurMonth = moment(weekEndStr).startOf('month');
  if (firstOfCurMonth.isAfter(prevWeekEndM) && firstOfCurMonth.isSameOrBefore(weekEndM)) {
    return moment(weekEndStr).subtract(1, 'month').startOf('month');
  }
  return null;
}

// 漏周补发兜底：主路径(纯日期判定)判为「本周不含月度回顾」时，检查「上一个自然月」的月度回顾是否已存在于任何已存周报中，
// 若从未出现过(如那个周五 cron 停机漏跑)则补设为上一个自然月。幂等：已出现过就不补，不与主路径重复触发。
// 异常一律降级(退回纯日期行为)，绝不 throw 打断整报。
async function resolveRecapMonthWithBackfill(weekEndStr) {
  const primary = resolveRecapMonth(weekEndStr);
  if (primary) return primary;
  try {
    // 候选月 = 本周所在月的上一个自然月（此刻应已完整结束、理应早有回顾）。
    const candidate = moment(weekEndStr).startOf('month').subtract(1, 'month').startOf('month');
    const candidateStr = candidate.format('YYYY-MM');
    // 只在候选月已完整结束(其月末早于本周末)时才考虑补发，避免边界误触。
    if (!candidate.endOf('month').isBefore(moment(weekEndStr))) return null;
    // 仅扫描候选月结束之后的周报即可覆盖「该月回顾本应出现的所有周报」，量有界、成本低。
    const since = moment(weekEndStr).startOf('month').subtract(1, 'month').endOf('month').format('YYYY-MM-DD');
    const reports = await WeeklyReport.findAll({
      where: { week_end: { [Op.gt]: since } },
      attributes: ['content_json'],
      order: [['week_end', 'DESC']],
      systemBypass: 'weeklyReportService：检测漏周月度回顾的只读扫描',
    });
    const already = reports.some(r => r.content_json
      && r.content_json.monthly_recap
      && r.content_json.monthly_recap.month === candidateStr);
    if (already) return null;
    return moment(weekEndStr).startOf('month').subtract(1, 'month').startOf('month');
  } catch (err) {
    console.error('月度回顾漏周补发检测失败，退回纯日期判定:', err.message);
    return null;
  }
}

async function generateWeeklyReportData(weekStart, weekEnd, deptFilter = null, isAdmin = true, options = {}) {
  const weekStartStr = moment(weekStart).format('YYYY-MM-DD');
  const weekEndStr = moment(weekEnd).format('YYYY-MM-DD');
  const lastWeekStart = moment(weekStart).subtract(7, 'days').format('YYYY-MM-DD');
  const lastWeekEnd = moment(weekEnd).subtract(7, 'days').format('YYYY-MM-DD');

  // 季度锚定以【week_end】为准：跨季周(如 06-29~07-05，周一二在 Q2、周三起在 Q3)属于新季度，
  // 主数据应显示新季度(Q3)累计，上季度只以「收官回顾」(quarterly_recap)形式出现。
  // 此前锚定 week_start 导致进入新季度后最新周报仍满篇上季度数据。
  const currentQuarter = moment(weekEnd).quarter();
  const currentYear = moment(weekEnd).year();
  const quarterLabel = `Q${currentQuarter}`;

  // 预加载部门映射表，避免硬编码 dept_id → dept_name
  const allDepartments = await Department.findAll({ attributes: ['id', 'name', 'type'] });
  const deptMap = {};
  allDepartments.forEach(d => { deptMap[d.id] = d.name; });

  // 袁博组权限隔离：非 admin 排除 type=manager 的部门数据
  const managerDeptIds = allDepartments.filter(d => d.type === 'manager').map(d => d.id);
  const excludeDeptIds = isAdmin ? [] : managerDeptIds;

  // 1. 本周数据摘要（对比上周）
  // 必须带 year：kpis 表跨年会有同 quarter 的历史行，只按 quarter 过滤会混入其他年份数据。
  const kpiWhere = { quarter: quarterLabel, year: currentYear };
  if (deptFilter) kpiWhere.dept_id = deptFilter;
  else if (excludeDeptIds.length) kpiWhere.dept_id = { [Op.notIn]: excludeDeptIds };
  const currentKpis = await Kpi.findAll({
    where: markScoped(kpiWhere)
  });

  // 累计值锚到 week_end（审计 R4 P1-5）：kpis.actual 是「生成时刻」的值，补生成/重生成历史周时
  // 会把今天的数据当成那周的累计值，与已经锚到周末的「本周增量」不同源。用 audit_logs 回放到
  // week_end 23:59:59；回放不出来（日志缺失/当时行还不存在 → null）才回落到当前值。
  //
  // 四个时点一次批量回放（审计 R4 P1-12）：上上周初 / 上周初(=本周初) / 本月初 / 本周末。
  // 原来同一份 kpis + audit_logs 被查了 5 遍（含周初重复一次），现在 Kpi 1 条 + AuditLog 1 条。
  const kpiReplayScope = { year: currentYear, quarter: quarterLabel };
  const atWeekStart = new Date(`${weekStartStr}T00:00:00`);
  const atPrevWeekStart = new Date(atWeekStart.getTime() - 7 * 86400000);
  const atWeekEnd = new Date(`${weekEndStr}T23:59:59`);
  const atMonthStart = new Date(`${weekEndStr.slice(0, 7)}-01T00:00:00`);
  let weekEndActuals = null;
  let weekStartActuals = null;
  let prevWeekStartActuals = null;
  let monthStartActuals = null;
  try {
    const { getKpiActualsAtMany } = require('./kpiHistoryService');
    [weekEndActuals, weekStartActuals, prevWeekStartActuals, monthStartActuals] =
      await getKpiActualsAtMany([atWeekEnd, atWeekStart, atPrevWeekStart, atMonthStart], kpiReplayScope);
  } catch (e) {
    console.warn('还原 KPI 历史累计值失败，沿用当前值:', e.message);
  }

  // 时间进度必须锚到 week_end，不能落回 new Date()：季度本身就是按 week_end 判的（见上方注释），
  // 而 cron 周五 18:00 生成上一完整周，恒偏后 5 天≈5.4 个百分点。实测 id=126 存了 64%（生成时刻的
  // Q3 进度），按 week_end 应为 59%——这 5 个点会把「完成率 44%」的指标推过严重预警线，
  // 报出一条本不该存在的预警；跨季更离谱（id=119 存 11%，真值 5.4%，翻倍）。
  //
  // 位置说明（2026-09-02 复审 C-1）：这两行原本在下方 kpiSummaryGrouped 处才计算，
  // 于是 kpiSummary 各行拿不到时间进度、也就带不上 progress_status —— 结果是
  // 屏幕上的部门计分卡（走 kpi_dept_summary）方向感知正确，而**导出的 Word/HTML
  // 与旧报告降级渲染**（走 kpi_summary / kpi_summary_grouped）仍按原始完成率着色：
  // 客诉率 2%/5% 在发给经营会的那一份里照旧染成「落后绿」。前移到 kpiSummary 之前，
  // 让两条渲染路径共用同一份判定。
  const quarterAnchor = moment(weekEnd).endOf('day').toDate();
  const reportTimeProgress = Math.round(getQuarterTimeProgress(quarterLabel, currentYear, quarterAnchor));

  const { excludeArchived: excludeArchivedKpis } = require('../utils/indicatorLifecycle');
  // 已归档指标不进周报（历史数据在核心指标页仍可查看编辑）
  const kpiSummary = excludeArchivedKpis(currentKpis).map(kpi => {
    // 累计值取周末回放值（P1-5）；回放为 null（当时不存在/日志缺失）回落当前值
    const replayed = weekEndActuals ? weekEndActuals.get(kpi.id) : undefined;
    const actualValue = (replayed === null || replayed === undefined) ? kpi.actual : replayed;
    // 与环比 / 回顾段同一取整（percentRate）：toFixed 对负数（如净利润为负）进位方向不同，同一指标会差 1；
    // 极小正值完成率保留两位小数而不取整成 0（审计 R4 P1-6）。
    const rate = percentRate(actualValue, kpi.target);
    const dUnit = displayUnit(kpi.unit);
    return {
      kpi_id: kpi.id,               // 供环比按行还原历史值（不参与展示）
      dept_id: kpi.dept_id,
      dept_name: deptMap[kpi.dept_id] || '未知部门',
      indicator: kpi.indicator_name,
      target: fmtNum(kpi.target, kpi.unit),
      actual: fmtNum(actualValue, kpi.unit),
      completion_rate: rate,
      unit: dUnit,
      // 方向感知的状态：反向指标（客诉率等）不能用原始完成率判好坏。
      // 导出件与降级渲染都读这里，别再各自用 completion_rate 自算。
      ...paceOf(kpi.indicator_name, kpi.actual, kpi.target, rate, reportTimeProgress)
    };
  });

  // KPI 分层分组：Row1 部门级 GMV+利润，Row2 各组 GMV，Row3 其他业务指标
  // 仅汇总行「GMV」进入部门GMV合计与各组GMV，拆分行(私域/学习会员等)归入 Row3，避免重复计入
  const gmvKpis = kpiSummary.filter(k => k.indicator === 'GMV');
  const extraGmvKpis = kpiSummary.filter(k => DEPT_TOTAL_EXTRA_INDICATORS.includes(k.indicator));
  // 利润判定统一走 isProfitIndicator（铁律唯一出处）：includes('利润') 会把将来的
  // 「利润率」(%) 等指标静默吞进利润行/剔出其它指标，且 % 会被当万元求和。
  const profitKpis = kpiSummary.filter(k => isProfitIndicator(k.indicator));
  // 其它业务指标：排除 GMV 汇总行与利润(推算值不展示)。
  // 2026-08-10 口径：GMV 类独立指标(学习会员/CPS 等)不再是拆分行,作为独立指标在此展示。
  const otherKpis = kpiSummary.filter(k => k.indicator !== 'GMV'
    && !DEPT_TOTAL_EXTRA_INDICATORS.includes(k.indicator)
    && !isProfitIndicator(k.indicator));

  // 计算部门汇总 GMV 和利润
  // 部门 GMV 总计（2026-08-23 业务口径）= 拓展组 GMV + 私域组 GMV。
  // 目标与实际同口径，Row2 各组明细仍完整展示；kpiSummary 已按数据范围过滤，不会越权计入。
  const reportCompanyView = !deptFilter;
  const extraGmv = reportCompanyView ? sumExtraGmvIndicators(kpiSummary) : { target: 0, actual: 0 };
  const inTotalGmvKpis = reportCompanyView ? gmvKpis.filter(k => isDeptInGmvTotal(k.dept_id)) : gmvKpis;
  const totalGmvTarget = inTotalGmvKpis.reduce((s, k) => s + (k.target || 0), 0) + extraGmv.target;
  const totalGmvActual = inTotalGmvKpis.reduce((s, k) => s + (k.actual || 0), 0) + extraGmv.actual;
  const totalGmvRate = percentRate(totalGmvActual, totalGmvTarget);

  const totalProfitTarget = profitKpis.reduce((s, k) => s + (k.target || 0), 0);
  const totalProfitActual = profitKpis.reduce((s, k) => s + (k.actual || 0), 0);
  const totalProfitRate = percentRate(totalProfitActual, totalProfitTarget);

  // 时间进度必须锚到 week_end，不能落回 new Date()：季度本身就是按 week_end 判的（见上方注释），
  // 而 cron 周五 18:00 生成上一完整周，恒偏后 5 天≈5.4 个百分点。实测 id=126 存了 64%（生成时刻的
  // Q3 进度），按 week_end 应为 59%——这 5 个点会把「完成率 44%」的指标推过严重预警线，
  // 报出一条本不该存在的预警；跨季更离谱（id=119 存 11%，真值 5.4%，翻倍）。
  const kpiSummaryGrouped = {
    time_progress: reportTimeProgress,
    row1: [
      // 只保留部门 GMV；部门利润是推算值，经营会不展示（去净利润）
      // row1 是手工字面量（不来自 kpiSummary.map），所以要单独补一次方向感知状态，
      // 否则导出件里这一行会退回按原始 rate 着色（复审 C-1）。GMV 是正向指标，
      // paceOf 对它等价于原判据，补上只是为了让三行走同一条取色路径。
      {
        label: '部门 GMV', rate: totalGmvRate, target: totalGmvTarget, actual: totalGmvActual,
        unit: '万元', indicator: 'GMV',
        ...paceOf('GMV', totalGmvActual, totalGmvTarget, totalGmvRate, reportTimeProgress),
      },
    ].filter(item => item.target > 0 || item.actual > 0),
    // Row2：各部门 GMV + 独立业务线(学习会员GMV 不隶属任何部门，直接用指标名作标签)
    row2: gmvKpis.map(k => ({ label: `${k.dept_name} GMV`, ...k }))
      .concat(extraGmvKpis.map(k => ({ label: k.indicator, ...k }))),
    row3: otherKpis.map(k => ({ label: `${k.dept_name} · ${k.indicator}`, ...k })),
  };

  // 部门级 KPI 汇总 + 周环比（经营会口径：去净利润、合并分组）。
  //
  // 环比数据源 = KPI 数据本身，不再取「上一份周报的快照」。
  // 旧做法(读 prevReport.content_json.kpi_summary)有硬伤：漏发一周→差值实际跨两周仍标「较上周」、
  // 一周内重复生成/历史脏数据(14 天跨度、重复周)→基线取错、报告被删→环比失真。
  // 现改为从 audit_logs 还原「上周同一周边界(本周 week_start 前一刻)」的 KPI 累计值，
  // 锚点固定为自然周边界，与是否生成过上一份周报彻底解耦。
  // 还原不出来的指标(如该季度中途才新建)→ 无环比，显示「—」，绝不拿别的数顶替。
  let prevKpiSummary = [];
  try {
    // 上周同一周边界（本周 week_start 前一刻）的累计值 = 上方批量回放的 atWeekStart
    const prevActuals = weekStartActuals;
    if (!prevActuals) throw new Error('周初 KPI 历史回放失败');
    // 构造与 kpi_summary 同形的「上周快照」：把 actual 换成历史值，并按同一个 target 重算
    // completion_rate（否则完成率仍是当期值，wow_rate_delta 恒为 0——审计 R4 新发现 #1）。
    prevKpiSummary = kpiSummary
      .filter((k) => prevActuals.get(k.kpi_id ?? k.id) != null)
      .map((k) => {
        const prevActual = prevActuals.get(k.kpi_id ?? k.id);
        const target = Number(k.target) || 0;
        return {
          ...k,
          actual: prevActual,
          completion_rate: percentRate(prevActual, target),
        };
      });
  } catch (e) {
    console.warn('还原上周 KPI 值失败，本期无环比:', e.message);
  }
  const kpiDeptSummary = buildDeptKpiSummary(kpiSummary, prevKpiSummary, reportTimeProgress, { companyView: reportCompanyView });

  // 「上周增量」与「本月累计增量」同样从 KPI 修改历史还原（口径与本周增量完全一致）。
  // 四个时点：上上周初 / 上周初(=本周初) / 本月初 / 本周末。
  //   本周增量 = 本周末 − 本周初；上周增量 = 本周初 − 上周初；本月累计 = 本周末 − 本月初。
  // 任一端还原不出来 → 该项留空显示「—」，不编造。
  try {
    const vPrevWeekStart = prevWeekStartActuals;
    const vWeekStart = weekStartActuals;
    const vMonthStart = monthStartActuals;
    const vWeekEnd = weekEndActuals;
    if (!vPrevWeekStart || !vWeekStart || !vMonthStart || !vWeekEnd) {
      throw new Error('KPI 历史回放失败');
    }
    const diff = (a, b) => (a == null || b == null ? null : Math.round((a - b) * 100) / 100);

    // 按 (dept_id, indicator) 建索引，回填到 kpi_dept_summary 的对应行
    const byKey = new Map();
    kpiSummary.forEach((k) => {
      const id = k.kpi_id ?? k.id;
      // 本周增量也必须锚到周末。buildDeptKpiSummary 算的 wow_actual_delta 用的是
      // 【生成时刻】的 Kpi 当前值减周初值，而 cron 固定周五 18:00 生成上一完整周，
      // 恒差 5 天——多算的那 5 天会把「本周」冲高，实测 id=126 里部门 GMV 合计
      // 写成 +377 万（真值 +226 万，虚增 66%），同一行还出现「本周 255 > 本月累计 226」
      // 这种数学上不可能的组合。三列同源才不会互相打架。
      const thisWeek = diff(vWeekEnd.get(id), vWeekStart.get(id));
      byKey.set(`${k.dept_id}|${k.indicator}`, {
        ...(thisWeek == null ? {} : { wow_actual_delta: thisWeek }),
        last_week_delta: diff(vWeekStart.get(id), vPrevWeekStart.get(id)),
        month_to_date_delta: diff(vWeekEnd.get(id), vMonthStart.get(id)),
      });
    });
    const attach = (deptId, indicator, target) => {
      const extra = byKey.get(`${deptId}|${indicator}`);
      if (extra && target) Object.assign(target, extra);
    };
    (kpiDeptSummary.departments || []).forEach((d) => {
      attach(d.dept_id, 'GMV', d.gmv);
      (d.others || []).forEach((o) => attach(d.dept_id, o.indicator, o));
    });
    // 部门 GMV 合计：把各部门 GMV 行的两项增量相加（任一部门缺失则整体留空）。
    // 必须与合计本体同口径(isDeptInGmvTotal 白名单)，否则新团队一录 GMV 行就会出现
    // 「本季累计不含它、上周增量含它」的劈叉。
    const gmvRows = (kpiDeptSummary.departments || [])
      .filter((d) => !reportCompanyView || isDeptInGmvTotal(d.dept_id))
      .map((d) => d.gmv).filter(Boolean);
    const sumOrNull = (field) => {
      if (!gmvRows.length || gmvRows.some((g) => g[field] == null)) return null;
      return Math.round(gmvRows.reduce((s, g) => s + g[field], 0) * 100) / 100;
    };
    if (kpiDeptSummary.total_gmv) {
      const totalThisWeek = sumOrNull('wow_actual_delta');
      if (totalThisWeek != null) kpiDeptSummary.total_gmv.wow_actual_delta = totalThisWeek;
      kpiDeptSummary.total_gmv.last_week_delta = sumOrNull('last_week_delta');
      kpiDeptSummary.total_gmv.month_to_date_delta = sumOrNull('month_to_date_delta');
    }
  } catch (e) {
    console.warn('还原上周/本月累计增量失败，相关列留空:', e.message);
  }

  // 按部门排序：袁博(3) → 拓展(1) → 运营(2)
  const sortByDept = (a, b) => (DEPT_SORT_ORDER[a.dept_id] ?? 99) - (DEPT_SORT_ORDER[b.dept_id] ?? 99);

  // 2. 重点工作进展
  // 优先按项目更新日志归属到周报周期，避免周一编辑 next_week_focus 覆盖 Project.updated_at 后丢失上周进展。
  const projectScopeWhere = {};
  if (deptFilter) projectScopeWhere.dept_id = deptFilter;
  else if (excludeDeptIds.length) projectScopeWhere.dept_id = { [Op.notIn]: excludeDeptIds };

  const updateLogs = await ProjectUpdateLog.findAll({
    where: {
      update_date: { [Op.between]: [weekStartStr, weekEndStr] },
      progress_content: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }] }
    },
    include: [{
      model: Project,
      required: true,
      where: projectScopeWhere,
      include: [{ model: Department, attributes: ['name'] }]
    }],
    order: [['update_date', 'DESC'], ['created_at', 'DESC'], ['id', 'DESC']]
  });

  const cycleOptions = { quarter: quarterLabel, year: currentYear, now: quarterAnchor, asOfDate: weekEndStr };
  const cycleLogCache = new Map();
  const loadCycleLogs = async ids => {
    const missing = [...new Set(ids)].filter(id => !cycleLogCache.has(id));
    if (!missing.length) return;
    missing.forEach(id => cycleLogCache.set(id, []));
    const logs = await ProjectUpdateLog.findAll({
      where: { project_id: { [Op.in]: missing }, update_date: { [Op.lte]: weekEndStr } },
      order: [['update_date', 'DESC'], ['created_at', 'DESC'], ['id', 'DESC']], raw: true
    });
    logs.forEach(log => cycleLogCache.get(log.project_id)?.push(log));
  };
  await loadCycleLogs(updateLogs.map(log => log.project_id));
  const periodLogFields = (p, progressLog) => {
    if (p.management_mode !== 'continuous' && progressLog.management_mode !== 'continuous') return projectLogReportFields(p, progressLog, cycleOptions);
    const goalLog = selectProjectCycleLog(cycleLogCache.get(p.id), cycleOptions);
    const fields = projectLogReportFields(p, { ...progressLog, cycle_goal_snapshot: goalLog?.cycle_goal_snapshot || null }, cycleOptions);
    if (!goalLog) fields.project_progress_text = '截至周末未记录本期周期目标快照 · 待评估';
    return fields;
  };

  const projectProgressById = new Map();
  updateLogs.forEach(log => {
    const p = log.Project;
    if (!p || projectProgressById.has(p.id)) return;
    projectProgressById.set(p.id, {
      id: p.id,
      dept_id: p.dept_id,
      dept_name: p.Department?.name || '',
      name: p.name,
      owner_name: p.owner_name,
      ...periodLogFields(p.get ? p.get({ plain: true }) : p, log.get ? log.get({ plain: true }) : log),
      weekly_progress: log.progress_content || p.weekly_progress,
      progress_pct: log.progress_pct ?? p.progress_pct,
      status: log.status || p.status,
      updated_at: moment(log.update_date).format('YYYY-MM-DD')
    });
  });

  // 兜底窗口带「补录期」：团队实际是在周期结束后(通常下一个周五)才集中补写本周进展，
  // 若只认 updated_at ∈ [周一, 周日]，这些补录条目会被整批漏掉——2026-08-03 那周就因此
  // 只出了 4 个项目，而真正写了本周进展的 11 个项目(08-14 补录)全部落选。
  // 因此把窗口延到 week_end + 7 天(且不超过当前时刻)，与「周五补录上周」的实际节奏对齐。
  const SETTLEMENT_DAYS = 7;
  const settlementEnd = new Date(Math.min(
    moment(weekEnd).endOf('day').add(SETTLEMENT_DAYS, 'days').valueOf(),
    Date.now()
  ));
  const fallbackWhere = {
    ...projectScopeWhere,
    status: { [Op.ne]: '完成' },
    updated_at: { [Op.between]: [weekStart, settlementEnd] },
    weekly_progress: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }] }
  };
  const loggedProjectIds = Array.from(projectProgressById.keys());
  if (loggedProjectIds.length) fallbackWhere.id = { [Op.notIn]: loggedProjectIds };
  const fallbackProjects = await Project.findAll({
    where: markScoped(fallbackWhere),
    include: [{ model: Department, attributes: ['name'] }],
    order: [['updated_at', 'DESC']]
  });

  // All report sections use snapshots as of week end, never today's cycle table.
  const reportProjects = async rows => {
    const plain = rows.map(p => p.get ? p.get({ plain: true }) : p);
    await loadCycleLogs(plain.map(p => p.id));
    return plain.map(p => ({ ...p, ...periodLogFields(p, { ...p, update_date: weekEndStr }) }));
  };
  const decoratedFallback = await reportProjects(fallbackProjects);
  decoratedFallback.forEach(p => {
    projectProgressById.set(p.id, {
      id: p.id,
      dept_id: p.dept_id,
      dept_name: p.Department?.name || '',
      name: p.name,
      owner_name: p.owner_name,
      ...projectReportFields(p, p.cycle_goal, cycleOptions),
      project_progress_text: p.project_progress_text,
      weekly_progress: p.weekly_progress,
      progress_pct: p.progress_pct,
      status: p.status,
      updated_at: moment(p.updated_at).format('YYYY-MM-DD HH:mm')
    });
  });

  // 同部门同名项目去重（保留 id 最大的一份）：团队跨季度会「重建」同名新项目(如 Q3 新建 ASO项目/鸿蒙有礼)，
  // 旧项目若本周也有编辑或下周重点未清空，会导致周报里新旧两份同时出现。id 更大 = 更新建的当季项目。
  // 保留优先级：① 未完成且未隐藏(在办可见) > ② updated_at 更新 > ③ id 更大。
  // 各调用方对缺失字段(如无 updated_at / 无 status)均退化到下一级判据，保持既有正常去重不回归。
  const dedupeActiveScore = (it) => (String(it.status || '') !== '完成' && !it._hidden ? 1 : 0);
  const dedupeUpdatedTs = (it) => {
    const t = it.updated_at ? moment(it.updated_at).valueOf() : NaN;
    return Number.isNaN(t) ? -Infinity : t;
  };
  // it 是否比 prev 更该保留。
  const dedupePreferred = (it, prev) => {
    const as = dedupeActiveScore(it), ap = dedupeActiveScore(prev);
    if (as !== ap) return as > ap;
    const us = dedupeUpdatedTs(it), up = dedupeUpdatedTs(prev);
    if (us !== up) return us > up;
    return (Number(it.id) || 0) > (Number(prev.id) || 0);
  };
  const dedupeProjects = (items) => {
    const byKey = new Map();
    (items || []).forEach((it) => {
      const key = `${it.dept_id}|${String(it.name || '').trim()}`;
      const prev = byKey.get(key);
      if (!prev || dedupePreferred(it, prev)) byKey.set(key, it);
    });
    return (items || []).filter((it) => byKey.get(`${it.dept_id}|${String(it.name || '').trim()}`) === it);
  };

  const projectProgress = dedupeProjects(Array.from(projectProgressById.values())).sort(sortByDept);

  // 3. 风险与预警
  // 声明风险/阻塞或运营检查点未达成；风险备注本身不构成风险声明。
  const riskWhere = {
    status: { [Op.ne]: '完成' }
  };
  if (deptFilter) riskWhere.dept_id = deptFilter;
  else if (excludeDeptIds.length) riskWhere.dept_id = { [Op.notIn]: excludeDeptIds };
  const riskProjects = await Project.findAll({
    where: markScoped(riskWhere),
    include: [{ model: Department, attributes: ['name'] }]
  });

  // 同部门同名项目去重（新旧两个同名项目都为风险时避免两行 + 计数虚高），口径对齐其它列表。
  const riskList = dedupeProjects((await reportProjects(riskProjects)).filter(p => ['风险', '阻塞中'].includes(p.status) || (p.management_mode === 'continuous' && ['需关注', '阻塞中'].includes(p.operating_status))).map(p => ({
    ...projectReportFields(p, p.cycle_goal, cycleOptions),
    project_progress_text: p.project_progress_text,
    status: p.status,
    id: p.id,
    dept_id: p.dept_id,
    dept_name: p.Department?.name || '',
    name: p.name,
    owner_name: p.owner_name,
    risk_desc: p.risk_desc || p.block_reason || p.operating_status_reason,
    progress_pct: p.progress_pct
  }))).sort(sortByDept);

  // 严重预警指标 — 优先从 KPI 数据提取，降级到 Performance 表
  let severeWarnings = [];

  // 优先从 KPI 数据中提取完成率低于时间进度的指标。
  // 与 reportTimeProgress 同源（都锚 week_end 且同样取整），否则同一份报告里会并存
  // 63.86 与 64 两个时间进度，预警线和文案各按各的算。
  const currentTimeProgress = reportTimeProgress;
  // 2026-08-10 口径下「学习会员GMV / CPS GMV / 其他新形态GMV」等已是独立指标，
  // 不再由任何汇总行代表——按旧的「拆分行」逻辑跳过它们会直接漏报严重预警。
  // 已归档指标无需在此再判：kpiSummary 构造时已由 excludeArchivedKpis 剔除。
  kpiSummary.forEach(k => {
    // 没定目标的指标要跳过：completion_rate 的算法是 target>0 ? ... : 0，
    // 所以「只录了实际、没录目标」的季度会恒等于 0%，无条件命中严重预警。
    // 这类行不是落后，是还没定目标——报出去只会淹没真正的预警。
    if (!(k.target > 0)) return;
    // 反向指标（客诉率等）先过方向折算：健康的 2%/5% 原始完成率 40% 会被误推进预警，
    // 恶化的 15%/5%(300%) 反而豁免——判定用有效完成率，展示仍用原始值（DT-N4）
    const judgedRate = effectiveRate(k.indicator, k.actual, k.target, k.completion_rate);
    if (judgedRate < currentTimeProgress * SEVERE_WARNING_TIME_RATIO && judgedRate < SEVERE_WARNING_MAX_RATE) {
      severeWarnings.push({
        dept_id: k.dept_id,
        dept_name: k.dept_name,
        business_type: '-',
        indicator: k.indicator,
        completion_rate: k.completion_rate,
        gap: Math.round(k.target - k.actual),
        source: 'KPI'
      });
    }
  });

  // 降级：Performance 表有数据时补充
  if (severeWarnings.length === 0) {
    const perfWhere = {};
    if (deptFilter) perfWhere.dept_id = deptFilter;
    else if (excludeDeptIds.length) perfWhere.dept_id = { [Op.notIn]: excludeDeptIds };
    const performances = await Performance.findAll({
      where: markScoped(perfWhere),
      include: [{ model: Department, attributes: ['name'] }]
    });
    performances.forEach(p => {
      const totalTarget = (parseFloat(p.q1_target) || 0) + (parseFloat(p.q2_target) || 0) + (parseFloat(p.q3_target) || 0) + (parseFloat(p.q4_target) || 0);
      const totalActual = (parseFloat(p.q1_actual) || 0) + (parseFloat(p.q2_actual) || 0) + (parseFloat(p.q3_actual) || 0) + (parseFloat(p.q4_actual) || 0);
      if (totalTarget !== 0) {
        const rate = (totalActual / totalTarget) * 100;
        if (rate < SEVERE_WARNING_MAX_RATE) {
          severeWarnings.push({
            dept_id: p.dept_id,
            dept_name: p.Department?.name || '',
            business_type: p.business_type,
            indicator: p.indicator,
            completion_rate: Math.round(rate),
            gap: Math.round(totalTarget - totalActual),
            source: 'Performance'
          });
        }
      }
    });
  }

  // 4. 下周重点工作（基于项目填写的 next_week_focus 字段，而非 due_date 时间）
  // 已完成项目即便残留 next_week_focus 也不再列入下周安排
  const focusWhere = {
    status: { [Op.ne]: '完成' },
    next_week_focus: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }] }
  };
  if (deptFilter) focusWhere.dept_id = deptFilter;
  else if (excludeDeptIds.length) focusWhere.dept_id = { [Op.notIn]: excludeDeptIds };
  const focusProjects = await Project.findAll({
    where: markScoped(focusWhere),
    include: [{ model: Department, attributes: ['name'] }],
    order: [['updated_at', 'DESC']]
  });

  // 本周关注：高优先级项目 + 需决策项目 + 风险项目（管理层关注焦点）
  // 已完成项目不再进「本周关注」：此前只按 优先级/待决策 筛、不看状态，
  // 导致 4 个已完成的高优项目（深圳指尖复投、学习会员内容迭代、CPS新签单量达标、玄鸟广告）常驻关注区。
  const attentionWhere = {
    status: { [Op.ne]: '完成' },
    [Op.or]: [
      { priority: '高' },
      { decision_needed: true },
      { status: { [Op.in]: ['风险', '阻塞中'] } },
    ]
  };
  if (deptFilter) attentionWhere.dept_id = deptFilter;
  else if (excludeDeptIds.length) attentionWhere.dept_id = { [Op.notIn]: excludeDeptIds };
  const attentionProjects = await Project.findAll({
    where: markScoped(attentionWhere),
    include: [{ model: Department, attributes: ['name'] }],
    order: [['updated_at', 'DESC']]
  });

  const weekAttention = (await reportProjects(attentionProjects)).map(p => ({
    ...projectReportFields(p, p.cycle_goal, cycleOptions),
    project_progress_text: p.project_progress_text,
    id: p.id,
    dept_id: p.dept_id,
    dept_name: p.Department?.name || '',
    name: p.name,
    owner_name: p.owner_name,
    status: p.status,
    priority: p.priority,
    decision_needed: p.decision_needed,
    risk_desc: p.risk_desc || p.block_reason || p.operating_status_reason,
    progress_pct: p.progress_pct,
    next_action: p.next_action,
  }));
  const weekAttentionDeduped = dedupeProjects(weekAttention).sort(sortByDept);

  const nextWeekKeyWork = (await reportProjects(focusProjects)).map(p => ({
    ...projectReportFields(p, p.cycle_goal, cycleOptions),
    project_progress_text: p.project_progress_text,
    id: p.id,
    dept_id: p.dept_id,
    dept_name: p.Department?.name || '',
    name: p.name,
    owner_name: p.owner_name,
    next_week_focus: p.next_week_focus,
    progress_pct: p.progress_pct,
    status: p.status
  }));
  const nextWeekKeyWorkDeduped = dedupeProjects(nextWeekKeyWork).sort(sortByDept);

  // D表下月跟进非空事项
  const currentMonth = moment(weekStart).format('YYYY-MM');
  const taskWhere = {
    month: currentMonth,
    next_month_plan: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }] }
  };
  if (deptFilter) taskWhere.dept_id = deptFilter;
  else if (excludeDeptIds.length) taskWhere.dept_id = { [Op.notIn]: excludeDeptIds };
  const followUpTasks = await MonthlyTask.findAll({
    where: markScoped(taskWhere),
    include: [{ model: Department, attributes: ['name'] }]
  });

  const followUps = followUpTasks.map(t => ({
    id: t.id,
    dept_id: t.dept_id,
    dept_name: t.Department?.name || '',
    task: t.task,
    owner_name: t.owner_name,
    next_month_plan: t.next_month_plan
  }));

  // 5. 新增成果
  const achievementWhere = {
    created_at: { [Op.between]: [weekStart, weekEnd] }
  };
  if (deptFilter) achievementWhere.dept_id = deptFilter;
  else if (excludeDeptIds.length) achievementWhere.dept_id = { [Op.notIn]: excludeDeptIds };
  const newAchievements = await Achievement.findAll({
    where: markScoped(achievementWhere),
    include: [{ model: Department, attributes: ['name'] }],
    order: [['created_at', 'DESC']]
  });

  const achievementList = newAchievements.map(a => ({
    id: a.id,
    dept_id: a.dept_id,
    dept_name: a.Department?.name || '',
    project_name: a.project_name,
    owner_name: a.owner_name,
    achievement_type: a.achievement_type,
    quantified_result: a.quantified_result,
    priority: a.priority
  }));

  const businessSummary = await buildBusinessSummary(weekStartStr, weekEndStr, options);

  // 跨月/每月第一份周报：补充上个自然月的全月数据回顾(部门/分组 GMV + 月度结论 + ASO/CPS + 月环比)，避免跨月当周月度数据不完整。
  // 季末月(3/6/9/12)的第一份周报：再补一份整季度回顾(部门/分组完成率 + 季度结论 + QoQ + ASO/CPS 全季)。
  const excludeSet = new Set(excludeDeptIds);
  const recapScope = {
    deptFilter,
    excludeDeptIds,
    pred: (row) => (!deptFilter || row.dept_id === deptFilter) && !excludeSet.has(row.dept_id),
  };
  const recapMonthMoment = await resolveRecapMonthWithBackfill(weekEndStr);
  const monthlyRecap = recapMonthMoment ? await buildMonthlyRecap(recapMonthMoment, options, recapScope) : null;
  const quarterInfo = resolveRecapQuarter(recapMonthMoment);
  const quarterlyRecap = quarterInfo ? await buildQuarterlyRecap(quarterInfo, { ...options, deptMap }, recapScope) : null;

  // 承诺→兑现 + 全年预测（2026-10 P2-11，仅公司视角生成；部门视角由控制器白名单剔除）
  const commitment = isAdmin && !deptFilter
    ? await require('./weeklyCommitmentService').buildForWeek({ weekStartStr, lastWeekStart, projectProgress }).catch((e) => {
      console.error('周报承诺→兑现构建失败(不影响周报):', e.message); return null;
    })
    : null;
  // 本周结论：AI 经营视角草稿（部门口径、无净利润），LLM 不可用时降级规则版。
  const aiConclusion = await generateAIConclusion(kpiDeptSummary, projectProgress, riskList, businessSummary, commitment || {});
  // 提醒效果脚注（管理员视角；部门视角由白名单剔除）
  const reminderEffectiveness = isAdmin && !deptFilter
    ? await require('./reminderEffectivenessService').weeklyFootnote({ weekStartStr, weekEndStr }).catch(() => null)
    : null;
  // 关键变化：部门口径、按重要性排序、去净利润、含项目趋势。
  const keyChanges = buildKeyChanges(kpiDeptSummary, projectProgress, riskList, businessSummary);

  return {
    week_start: weekStartStr,
    week_end: weekEndStr,
    generated_at: moment().format('YYYY-MM-DD HH:mm:ss'),
    // 本周结论：AI 草稿 / 规则降级
    week_conclusion: aiConclusion.text,
    week_conclusion_source: aiConclusion.source,
    // 关键变化（排序瘦身、去净利润、含项目趋势）
    key_changes: keyChanges,
    summary: {
      kpi_summary: kpiSummary,
      total_updated_projects: projectProgress.length,
      total_risk_projects: riskList.length,
      total_severe_warnings: severeWarnings.length,
      total_next_week_key_work: nextWeekKeyWorkDeduped.length,
      total_new_achievements: newAchievements.length
    },
    kpi_summary: kpiSummary,
    kpi_summary_grouped: kpiSummaryGrouped,
    kpi_dept_summary: kpiDeptSummary,
    project_progress: projectProgress,
    risk_and_warnings: {
      risk_projects: riskList,
      severe_warnings: severeWarnings
    },
    next_week_key_work: nextWeekKeyWorkDeduped,
    week_attention: weekAttentionDeduped,
    new_achievements: achievementList,
    business_summary: businessSummary,
    aso_summary: businessSummary.aso,
    cps_summary: businessSummary.cps,
    monthly_recap: monthlyRecap,
    quarterly_recap: quarterlyRecap,
    // 管理员视角附加段（2026-10）：部门视角不在 DEPT_VISIBLE_TOP_KEYS，按白名单剔除
    ...(commitment && commitment.commitmentReview ? { commitment_review: commitment.commitmentReview } : {}),
    ...(reminderEffectiveness ? { reminder_effectiveness: reminderEffectiveness } : {}),
  };
}

// 【已删除·2026-09-02 审计 R7】generateWeekConclusion / extractKeyChanges 两个函数原本躺在这里：
// 无任何调用方、不在 module.exports 里，却各自维护着一套与现行口径相左的判据
// （unit === '万元' 全量求和当整体完成率、getProgressStatus(原始 completion_rate) 无方向感知）。
// 留着的唯一作用是让下一个人照抄错口径 —— 现行实现是 buildDeptKpiSummary + generateDeptRuleConclusion
// + buildKeyChanges，整体完成率一律走 summarizeGmvRollup。

// summarizeGmvRollup / paceOf 导出给 weeklyReportController 复用：
// 部门视角的 week_conclusion 由控制器重算，它此前自己写了一份模糊匹配的口径（审计 M-2）。
// 口径 helper 只能有一份，改这里就等于同时改了两个出口。
module.exports = {
  generateWeeklyReportData, generateMonthlyRuleConclusion, generateQuarterlyRuleConclusion,
  summarizeGmvRollup, paceOf,
  // 仅供单测锁死方向感知与口径不变量（审计 M-2 / M-4）；月度差分与快照回退（2026-09-04 S3）
  _internal: {
    generateAIConclusion, formatCommitmentContext, FORBIDDEN_CONCLUSION_RE,
    buildDeptKpiSummary, buildKeyChanges, generateDeptRuleConclusion,
    buildMonthlyKpiRecap, loadReportKpiSnapshot,
    normalizeAsoSummary, normalizeCpsSummary, normalizeCpsDayOverDay, deltaValue, deltaRate,
    hasAsoDashboardData, hasCpsDashboardData, percentRate,
    SNAPSHOT_STALE_MAX_DAYS, MONTH_START_SNAPSHOT_MAX_LAG_DAYS, MONTH_END_SNAPSHOT_MAX_LAG_DAYS,
  },
};
