/**
 * 周报模板数据适配层
 * ------------------------------------------------------------------
 * 职责：把既有的周报 content_json（由 weeklyReportService 产出，本文件绝不改动其取数逻辑）
 *      转换成新版周报模板 src/templates/weekly-report.html 的数据契约。
 *
 * 设计原则：
 *  1. 纯函数、只读输入：不查库、不改 content，只做字段映射与格式化。
 *  2. 缺字段就降级为「—」，绝不编造数值。content_json 里没有的口径（如上周增量、
 *     本月累计快照）一律留空，宁可显示「—」也不能拿别的数糊上去。
 *  3. 语义色统一按「完成率 − 时间进度」的差值判定，全站一个基准。
 */

// ---------- 语义色与文案 ----------
// 差值(完成率 − 时间进度)：>=0 领先；>=-7 接近；否则落后。
const { projectProgressText } = require('../utils/projectManagement');
const reportProjectProgress = p => p.management_mode === 'continuous' ? (p.project_progress_text || projectProgressText(p)) : (p.progress_pct == null ? '—' : `${Math.round(Number(p.progress_pct) || 0)}%`);
const { isProfitIndicator } = require('../utils/gmvComposition');

const NEAR_BAND = 7;

function toneOf(rate, timeProgress) {
  if (!Number.isFinite(rate) || !Number.isFinite(timeProgress)) return 'muted';
  const d = rate - timeProgress;
  if (d >= 0) return 'ahead';
  if (d >= -NEAR_BAND) return 'near';
  return 'behind';
}

/** 主要指标用完整表述（领先时间进度 12%），次要指标用短表述（落后 8%） */
function gapText(rate, timeProgress, { full = false } = {}) {
  if (!Number.isFinite(rate) || !Number.isFinite(timeProgress)) return '独立口径';
  const d = Math.round(rate - timeProgress);
  if (d >= 0) return full ? `领先时间进度 ${d}%` : `领先 ${d}%`;
  return full ? `落后时间进度 ${-d}%` : `落后 ${-d}%`;
}

// ---------- 数值格式化 ----------
const DASH = '—';

function num(v) {
  if (v == null || (typeof v === 'string' && v.trim() === '') || !['number', 'string'].includes(typeof v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function completionRate(target, actual, rate) {
  return num(target) > 0 && num(actual) !== null ? num(rate) : null;
}

/** 千分位整数，如 1357 → "1,357" */
function group(v) {
  const n = num(v);
  if (n === null) return DASH;
  return Math.round(n).toLocaleString('en-US');
}

/** 金额（万元单位的原值）→ "1,357万" */
function wan(v, unit = '万') {
  const n = num(v);
  if (n === null) return DASH;
  return `${group(n)}${unit}`;
}

/** 带符号增量 → "+164万" / "−58万" */
function signedWan(v, unit = '万') {
  const n = num(v);
  if (n === null) return DASH;
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  return `${sign}${group(Math.abs(n))}${unit}`;
}

/** 元 → 万元，保留 1 位，如 1825053 → "182.5万" */
function yuanToWan(v, digits = 1) {
  const n = num(v);
  if (n === null) return DASH;
  return `${(n / 10000).toFixed(digits)}万`;
}

function pct(v) {
  const n = num(v);
  return n === null ? DASH : `${Math.round(n)}%`;
}

function signedPct(v, digits = 1) {
  const n = num(v);
  if (n === null) return DASH;
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  return `${sign}${Math.abs(n).toFixed(digits)}%`;
}

/** 数量类指标按其单位输出，如 6.94 万单 */
function withUnit(v, unit) {
  const n = num(v);
  if (n === null) return DASH;
  const s = Math.abs(n) >= 100 ? group(n) : String(Number(n.toFixed(2)));
  return `${s}${unit || ''}`;
}

function signedWithUnit(v, unit) {
  const n = num(v);
  if (n === null) return DASH;
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  const a = Math.abs(n);
  return `${sign}${a >= 100 ? group(a) : Number(a.toFixed(2))}${unit || ''}`;
}

// ---------- 周期辅助 ----------
function quarterOf(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  return { quarter: `Q${Math.floor(d.getMonth() / 3) + 1}`, year: d.getFullYear() };
}

/** 该周属于本季度第几周（按周结束日归属季度，与周报季度锚定口径一致） */
function weekIndexInQuarter(weekEnd) {
  const q = quarterOf(weekEnd);
  if (!q) return null;
  const qStartMonth = (Number(q.quarter.slice(1)) - 1) * 3;
  const qStart = new Date(q.year, qStartMonth, 1);
  const end = new Date(`${weekEnd}T00:00:00`);
  const days = Math.floor((end - qStart) / 86400000);
  return Math.max(1, Math.floor(days / 7) + 1);
}

/** 渠道名 → 首字母简称：山东谷本 → SDGB */
const PINYIN_INITIAL = {
  山: 'S', 东: 'D', 谷: 'G', 本: 'B', 深: 'S', 圳: 'Z', 指: 'Z', 尖: 'J',
  杭: 'H', 州: 'Z', 普: 'P', 推: 'T', 中: 'Z', 文: 'W', 测: 'C', 试: 'S',
  渠: 'Q', 道: 'D', 科: 'K', 大: 'D', 讯: 'X', 飞: 'F',
};
/** 客单价 = 实收金额 / 签约单数（元） */
function avgPrice(amount, count) {
  const a = num(amount), n = num(count);
  if (a === null || !n) return DASH;
  return `${(a / n).toFixed(1)}元`;
}

/** 日均实收：优先按 trend_7d 的有效天数摊，退化为按 7 天 */
function dailyAvg(trend, amount) {
  const a = num(amount);
  if (a === null) return DASH;
  const days = Array.isArray(trend) ? trend.filter(d => d && num(d.amount) !== null).length : 0;
  return yuanToWan(a / (days || 7));
}

/** 周内首日 / 末日实收，取 trend_7d 两端（无数据则「—」） */
function firstLastAmount(trend) {
  const list = Array.isArray(trend) ? trend.filter(d => d && num(d.amount) !== null) : [];
  if (!list.length) return DASH;
  return `${yuanToWan(list[0].amount)} / ${yuanToWan(list[list.length - 1].amount)}`;
}

function channelAbbr(name) {
  const s = String(name || '').trim();
  if (!s) return DASH;
  if (/^[A-Za-z0-9\s]+$/.test(s)) return s.toUpperCase().replace(/\s+/g, '').slice(0, 6);
  const letters = Array.from(s).map(ch => PINYIN_INITIAL[ch]).filter(Boolean).join('');
  return letters || s.slice(0, 4);
}


/**
 * 源条目定位键：把渲染行映射回 content_json 里的源数组元素，用于「隐藏这一条」。
 * 优先用业务 id（稳定，重排也不错位）；无 id 的（如 key_changes）退化为下标。
 */
function srcKey(list, item, index) {
  return item && item.id != null ? `${list}#${item.id}` : `${list}@${index}`;
}

// ---------- 主转换 ----------
/**
 * @param {object} content  周报 content_json（原样，不修改）
 * @param {object} opts     { reportId, title }
 * @returns {object} 模板数据契约（见 handoff/sample-data.json）
 */
function buildReportData(content, opts = {}) {
  const c = content || {};
  const grouped = c.kpi_summary_grouped || {};
  const progress = num(grouped.time_progress);
  const TP = progress !== null && progress >= 0 && progress <= 100 ? progress : null;
  const progressNote = (rate, full = false) => rate === null ? '资料不足，暂不作达成判断'
    : TP === null ? '时间进度未知，暂不作进度判断' : gapText(rate, TP, { full });
  const deptSummary = c.kpi_dept_summary || {};
  const totalGmv = deptSummary.total_gmv || {};
  const cps = c.cps_summary || (c.business_summary && c.business_summary.cps) || {};
  const kpiRows = Array.isArray(c.kpi_summary) ? c.kpi_summary : [];
  const q = quarterOf(c.week_end || c.week_start) || { quarter: 'Q?' };
  const issueNo = opts.reportId != null ? `第 ${opts.reportId} 期` : '';

  const findKpi = (predicate) => kpiRows.find(predicate) || null;
  const rowsOf = (key) => (Array.isArray(grouped[key]) ? grouped[key] : []);

  // ===== meta =====
  const meta = {
    title: opts.title || 'X 增长业务周报',
    range: `${c.week_start || ''} – ${c.week_end || ''}`,
    issue: issueNo,
    quarterWeek: `${q.quarter} 第 ${weekIndexInQuarter(c.week_end) || '-'} 周`,
    generatedAt: c.generated_at || '',
    asOf: c.week_end || '',   // 检查点是否已过，按周报截止日判断
    // Preserve unknown metadata for the renderer; an absent progress must not become a fake 0% line.
    timeProgress: TP === null ? null : Math.round(TP),
    footnoteLeft: `数据来源：growth-system 周报${opts.reportId != null ? ` #${opts.reportId}` : ''}　·　生成时间 ${c.generated_at || ''}`,
    // 口径说明必须与 gmvComposition.js 的现行口径一致：部门 GMV 总计 = 拓展组 GMV + 私域组 GMV，
    // 学习会员/CPS GMV 等为独立业务指标，不计入总计。
    footnoteRight: '部门 GMV 总计 = 拓展组 GMV + 私域组 GMV　·　学习会员 / CPS GMV 等为独立指标不计入　·　ASO 默认不在周报展示',
  };

  // ===== headline =====
  const gmvRate = completionRate(totalGmv.target, totalGmv.actual, totalGmv.rate);
  const cpsCur = cps.current || {};
  const cpsCmp = cps.compare || {};
  const cpsDelta = cps.delta || {};
  const cpsWowPct = num(cpsCmp.actual_amount)
    ? (num(cpsDelta.actual_amount) / num(cpsCmp.actual_amount)) * 100
    : null;

  const headline = {
    quarterLabel: `${q.quarter} 部门 GMV 累计`,
    quarterValue: group(totalGmv.actual),
    quarterUnit: '万',
    quarterGoal: `/ 目标 ${wan(totalGmv.target)}`,
    completion: pct(gmvRate),
    completionValue: Math.round(num(gmvRate) ?? 0),
    gapText: progressNote(gmvRate, true),
    gapTone: toneOf(gmvRate, TP),
    kpis: [
      {
        label: '本周 GMV 新增',
        value: signedWan(totalGmv.wow_actual_delta),
        // content_json 未提供「上周增量」口径，不编造
        sub: '本季累计 ' + wan(totalGmv.actual),
        subTone: 'muted',
      },
      {
        label: 'CPS 本周实收',
        value: yuanToWan(cpsCur.actual_amount),
        sub: cpsWowPct === null ? '环比 —' : `环比 ${signedPct(cpsWowPct)}`,
        subTone: cpsWowPct === null ? 'muted' : (cpsWowPct >= 0 ? 'ahead' : 'behind'),
      },
    ],
  };

  // ===== summary =====
  const profitKpi = findKpi(k => isProfitIndicator(k.indicator));
  const pickRate = (indicator) => {
    const row = findKpi(k => k.indicator === indicator);
    return row ? num(row.completion_rate) : null;
  };
  const opsGmvRow = rowsOf('row2').find(r => r.dept_id === 2) || null;

  const statCandidates = [
    profitKpi && { label: '预估利润完成率', rate: num(profitKpi.completion_rate) },
    { label: 'CPS GMV 完成率', rate: pickRate('CPS GMV') },
    { label: '新订单量完成率', rate: pickRate('新订单量') },
    opsGmvRow && { label: '运营组 GMV 完成率', rate: num(opsGmvRow.completion_rate) },
  ].filter(x => x && x.rate !== null);

  const summary = {
    // week_conclusion 由既有规则/AI 生成，此处只取首段作为摘要，不改写其内容
    text: String(c.week_conclusion || '').split(/\n\s*\n/)[0].trim(),
    stats: statCandidates.slice(0, 4).map(s => ({
      label: s.label,
      value: pct(s.rate),
      note: gapText(s.rate, TP),
      tone: toneOf(s.rate, TP),
    })),
  };

  // ===== primary（固定 2 项：部门 GMV / 部门预估利润）=====
  const mkPrimary = (name, target, actual, inputRate, deltas, unit = '万') => {
    const rate = completionRate(target, actual, inputRate);
    return ({
    name,
    goal: wan(target, unit),
    pct: pct(rate),
    value: Math.round(num(rate) ?? 0),
    gap: progressNote(rate, true),
    tone: toneOf(rate, TP),
    // 三个增量全部来自 KPI 修改历史还原（见 kpiHistoryService），还原不出才留「—」
    wk: (deltas && deltas.wow_actual_delta) == null ? DASH : signedWan(deltas.wow_actual_delta, unit),
    last: (deltas && deltas.last_week_delta) == null ? DASH : signedWan(deltas.last_week_delta, unit),
    month: (deltas && deltas.month_to_date_delta) == null ? DASH : signedWan(deltas.month_to_date_delta, unit),
    quarter: wan(actual, unit),
    });
  };

  // 各行的三个增量(本周/上周/本月累计)索引，供主要指标与其他指标共用
  const deptWow = new Map();      // dept_id -> {三个增量}
  const otherWow = new Map();     // `${dept_id}::${indicator}` -> {三个增量}
  let profitDeltas = null;
  (deptSummary.departments || []).forEach(d => {
    if (!d || d.dept_id == null) return;
    if (d.gmv) deptWow.set(d.dept_id, d.gmv);
    (d.others || []).forEach(o => {
      if (o && o.indicator) otherWow.set(`${d.dept_id}::${o.indicator}`, o);
      if (o && isProfitIndicator(o.indicator)) profitDeltas = o;
    });
  });

  const primary = [];
  const gmvRow1 = rowsOf('row1').find(r => r.indicator === 'GMV');
  if (gmvRow1 || totalGmv.actual != null) {
    primary.push(mkPrimary('部门 GMV', totalGmv.target ?? gmvRow1?.target,
      totalGmv.actual ?? gmvRow1?.actual, gmvRate ?? gmvRow1?.rate, totalGmv));
  }
  if (profitKpi) {
    // 净利润常挂在管理部门(不在 departments 列表里)，此时用 kpi_deltas 兜底取该行增量
    const pd = profitDeltas || (c.kpi_deltas && c.kpi_deltas[`${profitKpi.dept_id}|${profitKpi.indicator}`]) || null;
    primary.push(mkPrimary('部门预估利润', profitKpi.target, profitKpi.actual, num(profitKpi.completion_rate), pd));
  }

  // ===== secondary（其他业务指标）=====
  const secondary = [];
  const pushSecondary = (row, deltas) => {
    const rate = num(row.completion_rate);
    const unit = row.unit === '万元' ? '万' : (row.unit || '');
    const d = deltas || {};
    secondary.push({
      name: row.label || `${row.dept_name || ''} ${row.indicator}`.trim(),
      value: Math.round(rate ?? 0),
      pct: pct(rate),
      gap: gapText(rate, TP),
      tone: toneOf(rate, TP),
      wk: d.wow_actual_delta == null ? DASH : signedWithUnit(d.wow_actual_delta, unit),
      last: d.last_week_delta == null ? DASH : signedWithUnit(d.last_week_delta, unit),
      month: d.month_to_date_delta == null ? DASH : signedWithUnit(d.month_to_date_delta, unit),
      quarter: withUnit(row.actual, unit),
      goal: withUnit(row.target, unit),
    });
  };

  // 环比增量：部门 GMV 汇总行取 departments[].gmv，其余指标取 departments[].others[]
  rowsOf('row2').forEach(r => pushSecondary(r, deptWow.get(r.dept_id)));
  // 其他业务指标（学习会员 / CPS GMV / 订单量等，均为独立口径，不计入部门 GMV 总计）
  rowsOf('row3').forEach(r => pushSecondary(r, otherWow.get(`${r.dept_id}::${r.indicator}`)));

  // CPS 投流实收：非 KPI 口径，单独一行，不参与完成率
  if (cps.has_data) {
    secondary.push({
      name: 'CPS 投流实收',
      value: 0, pct: DASH, gap: '独立口径', tone: 'muted',
      wk: yuanToWan(cpsCur.actual_amount),
      last: yuanToWan(cpsCmp.actual_amount),
      month: DASH,
      quarter: DASH,
      goal: DASH,
    });
  }

  // ===== highlights（本周业务表现）=====
  const changes = Array.isArray(c.key_changes) ? c.key_changes : [];
  const firstText = (type) => {
    const hit = changes.find(k => k.type === type);
    return hit ? String(hit.text) : null;
  };
  const highlights = [];
  highlights.push({
    kind: '总量表现',
    tag: progressNote(gmvRate),
    tone: toneOf(gmvRate, TP),
    title: gmvRate === null ? 'GMV 季度资料不足' : `GMV 季度完成率 ${pct(gmvRate)}`,
    desc: `季度累计 ${wan(totalGmv.actual)}，本周新增 ${signedWan(totalGmv.wow_actual_delta)}。`,
  });
  const structureDesc = rowsOf('row2')
    .map(r => `${r.dept_name} GMV 完成率 ${pct(r.completion_rate)}`).join('，');
  if (structureDesc) {
    highlights.push({
      kind: '结构表现',
      tag: TP === null ? '时间进度未知' : opsGmvRow && num(opsGmvRow.completion_rate) !== null && num(opsGmvRow.completion_rate) >= TP ? '贡献高位' : '结构分化',
      tone: TP === null ? 'muted' : opsGmvRow && num(opsGmvRow.completion_rate) !== null && num(opsGmvRow.completion_rate) >= TP ? 'ahead' : 'near',
      title: '各组贡献结构',
      desc: `${structureDesc}。`,
    });
  }
  if (cps.has_data) {
    highlights.push({
      kind: '业务表现',
      tag: cpsWowPct === null ? '独立口径' : (cpsWowPct >= 0 ? '环比回升' : '环比回落'),
      tone: cpsWowPct === null ? 'muted' : (cpsWowPct >= 0 ? 'ahead' : 'behind'),
      title: `CPS 实收环比 ${cpsWowPct === null ? DASH : signedPct(cpsWowPct)}`,
      // 同样不提客诉/退款率（口径不可靠，见 stats2 处说明）
      desc: `本周实收 ${yuanToWan(cpsCur.actual_amount)}，签约 ${group(cpsCur.actual_count)} 单，`
        + `客单价 ${avgPrice(cpsCur.actual_amount, cpsCur.actual_count)}，`
        + `上周实收 ${yuanToWan(cpsCmp.actual_amount)}。`,
    });
  } else if (firstText('deviation')) {
    highlights.push({ kind: '业务表现', tag: '关注', tone: 'behind', title: '需关注项', desc: firstText('deviation') });
  }

  // ===== CPS 速览 =====
  const channels = Array.isArray(cps.top_channels) ? cps.top_channels : [];
  const maxAmount = channels.reduce((m, ch) => Math.max(m, num(ch.amount) || 0), 0);
  const totalAmount = channels.reduce((s, ch) => s + (num(ch.amount) || 0), 0);
  const cpsBlock = {
    range: `${(cps.period && cps.period.start) || c.week_start || ''} – ${(cps.period && cps.period.end) || c.week_end || ''}`,
    stats1: [
      { label: '本周实收', value: yuanToWan(cpsCur.actual_amount) },
      { label: '上周实收', value: yuanToWan(cpsCmp.actual_amount), tone: 'muted' },
      {
        label: '环比变化',
        value: cpsWowPct === null ? DASH : signedPct(cpsWowPct),
        tone: cpsWowPct === null ? 'muted' : (cpsWowPct >= 0 ? 'ahead' : 'behind'),
      },
      { label: '本周签约金额', value: yuanToWan(cpsCur.effective_amount) },
    ],
    // 刻意不展示「客诉」与「退款率」：
    //  · complaint_count 全库从未录入(恒为 0)，显示 0 是虚假的准确；
    //  · refund_rate = (新签退款+续费退款)/(新签+续费)，分子漏掉了体量最大的售后退款，
    //    实测低估近 8 倍(3.02% vs 含售后 26.8%)。口径修好前不进汇报。
    stats2: [
      { label: '签约单数', value: `${group(cpsCur.actual_count)} 单` },
      { label: '客单价', value: avgPrice(cpsCur.actual_amount, cpsCur.actual_count) },
      { label: '日均实收', value: dailyAvg(cps.trend_7d, cpsCur.actual_amount) },
      { label: '首日 / 末日实收', value: firstLastAmount(cps.trend_7d) },
    ],
    channels: channels.map(ch => ({
      name: channelAbbr(ch.channel_name),
      v: yuanToWan(ch.amount),
      w: maxAmount ? Math.round(((num(ch.amount) || 0) / maxAmount) * 100) : 0,
      share: totalAmount ? `${Math.round(((num(ch.amount) || 0) / totalAmount) * 100)}%` : DASH,
    })),
  };

  // ===== works（重点工作）=====
  // 尊重周报页编辑态的「隐藏」标记(_hidden)：用户在页面上隐掉的条目不进导出图
  const progressList = (Array.isArray(c.project_progress) ? c.project_progress : []).filter(p => !p._hidden);
  const nextList = (Array.isArray(c.next_week_key_work) ? c.next_week_key_work : []).filter(p => !p._hidden);
  const nextById = new Map();
  nextList.forEach(p => {
    if (p.id != null) nextById.set(String(p.id), p.next_week_focus);
    if (p.name) nextById.set(`n:${p.name}`, p.next_week_focus);
  });
  const oneLine = (s, max = 60) => {
    const t = String(s || '').replace(/\s*\n+\s*/g, ' ').replace(/^\d+[、.]\s*/, '').trim();
    if (!t) return DASH;
    return t.length > max ? `${t.slice(0, max)}…` : t;
  };
  // 正文类字段（本周进展 / 下周安排）全文输出：保留换行与「1. 2.」编号，不截断。
  // 此前用 oneLine 压成单行并截到 60/80 字加「…」，长图和编辑面板都看不到后半段（2026-10-26）。
  const fullText = (s) => {
    const t = String(s || '').replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return t || DASH;
  };
  // 运营项目的本期目标原样透出，由模板画目标条（完成率 / 检查点 / 实际与目标）
  const goalOf = (p) => (p.cycle_goal && p.cycle_goal.target_value != null ? {
    metric_name: p.cycle_goal.metric_name, target_value: p.cycle_goal.target_value, actual_value: p.cycle_goal.actual_value,
    unit: p.cycle_goal.unit || '', checkpoint_value: p.cycle_goal.checkpoint_value, checkpoint_date: p.cycle_goal.checkpoint_date,
    quarter: p.cycle_goal.quarter || '',
  } : null);
  const nextOf = (p) => nextById.get(String(p.id)) ?? nextById.get(`n:${p.name}`);
  // 版式固定 4 行：优先「本周有进展 且 有下周安排」的项目，避免整行「—」占位；
  // 不足 4 项再用其余项目补齐，保持顺序稳定。
  const scored = progressList.map((p, i) => ({
    p, i,
    score: (nextOf(p) ? 2 : 0) + (String(p.weekly_progress || '').trim() ? 1 : 0),
  }));
  // 全量展示本周有进展的项目，不再截断（此前固定 4 条会把真实项目挡在报告外）
  const works = scored
    .sort((a, b) => a.i - b.i)
    .map(({ p, i }) => ({
      _key: srcKey('project_progress', p, i),
      name: oneLine(p.name, 22),
      stage: p.operating_status || p.status || '进行中',
      managementMode: p.management_mode,
      progressValue: p.management_mode === 'continuous' ? null : Math.max(0, Math.min(100, Number(p.progress_pct) || 0)),
      owner: p.owner_name || DASH,
      progress: reportProjectProgress(p),
      now: fullText(p.weekly_progress),
      next: fullText(nextOf(p)),
      dept: p.dept_name || '',
      goal: goalOf(p),
    }));

  // ===== 下周重点工作（完整列表，此前整块缺失）=====
  const nextWeekItems = nextList.map((p, i) => ({
    _key: srcKey('next_week_key_work', p, i),
    name: oneLine(p.name, 26),
    owner: p.owner_name || DASH,
    dept: p.dept_name || '',
    progress: reportProjectProgress(p),
    focus: fullText(p.next_week_focus),
  }));

  // ===== 本周关注（需要决策/风险/临期）=====
  const attentionItems = (Array.isArray(c.week_attention) ? c.week_attention : [])
    .filter(p => !p._hidden)
    .map((p, i) => ({
      _key: srcKey('week_attention', p, i),
      name: oneLine(p.name, 26),
      owner: p.owner_name || DASH,
      status: p.status || '',
      tag: p.decision_needed ? '待决策' : (p.status === '风险' ? '风险' : (p.priority || '关注')),
      tone: p.decision_needed || p.status === '风险' ? 'behind' : 'near',
      desc: oneLine(p.risk_desc || p.next_action, 70),
    }));

  // ===== 风险与预警 =====
  const rw = c.risk_and_warnings || {};
  const riskItems = []
    .concat((rw.risk_projects || []).filter(p => !p._hidden).map((p, i) => ({ _key: srcKey('risk_and_warnings.risk_projects', p, i), name: oneLine(p.name, 26), owner: p.owner_name || DASH, tag: '风险', tone: 'behind', desc: oneLine(p.risk_desc || p.next_action, 70) })))
    .concat((rw.severe_warnings || []).filter(p => !p._hidden).map((p, i) => ({ _key: srcKey('risk_and_warnings.severe_warnings', p, i), name: oneLine(p.indicator || p.name, 26), owner: p.dept_name || DASH, tag: '严重预警', tone: 'behind', desc: oneLine(p.text || p.desc, 70) })));

  // ===== 新增成果 =====
  const achievementItems = (Array.isArray(c.new_achievements) ? c.new_achievements : [])
    .filter(a => !a._hidden)
    .map((a, i) => ({
      _key: srcKey('new_achievements', a, i),
      name: oneLine(a.project_name || a.name, 26),
      owner: a.owner_name || DASH,
      type: a.achievement_type || '',
      desc: oneLine(a.quantified_result, 70),
    }));

  // ===== 关键变化 =====
  const CHANGE_TONE = { achieved: 'ahead', progress: 'near', deviation: 'behind' };
  const keyChanges = (Array.isArray(c.key_changes) ? c.key_changes : [])
    .map((k, i) => ({ ...k, _idx: i }))
    .filter(k => !k._hidden)
    .map(k => ({
      _key: srcKey('key_changes', k, k._idx),
      tone: CHANGE_TONE[k.type] || 'muted',
      text: oneLine(k.text, 90),
    }));

  // ===== nextFocus =====
  // 在「重点工作」里被隐藏的项目也不进页脚：否则用户藏掉的项目会从这一行冒出来
  const hiddenProjects = new Set((Array.isArray(c.project_progress) ? c.project_progress : [])
    .filter(p => p && p._hidden && p.id != null).map(p => String(p.id)));
  const focusItems = nextList.filter(p => p.id == null || !hiddenProjects.has(String(p.id)))
    .slice(0, 4).map(p => oneLine(p.name, 16)).filter(x => x !== DASH);
  const nextFocus = focusItems.length ? focusItems.join('　·　') : DASH;

  // ===== 模块显隐 =====
  // 用户在周报页勾掉的区块不给数据 → 模板整块跳过，版式自然收缩。
  // 配置随 content_json 一起保存（PUT /weekly-reports/:id/content），因此导出 PNG 时自动生效。
  const sections = normalizeSections(c.png_sections);
  const out = {
    meta,
    headline: sections.headline ? headline : null,
    summary: sections.summary ? summary : { text: '', stats: [] },
    primary: sections.primary ? primary : [],
    secondary: sections.secondary ? secondary : [],
    highlights: sections.highlights ? highlights : [],
    cps: sections.cps ? cpsBlock : { range: '', stats1: [], stats2: [], channels: [] },
    works: sections.works ? works : [],
    nextWeekItems: sections.nextWeekItems ? nextWeekItems : [],
    attentionItems: sections.attentionItems ? attentionItems.concat(riskItems) : [],
    achievementItems: sections.achievementItems ? achievementItems : [],
    keyChanges: sections.keyChanges ? keyChanges : [],
    nextFocus: sections.nextFocus ? nextFocus : '',
  };
  // headline 是版式骨架（含标题条），关掉时仍需给模板一个空壳避免取值报错
  if (!out.headline) out.headline = { quarterLabel: '', quarterValue: DASH, quarterUnit: '', quarterGoal: '', completion: DASH, completionValue: 0, gapText: '', gapTone: 'muted', kpis: [] };

  // 用户在周报页做的自定义改写叠加在派生结果之上（数值仍由 KPI 派生，改写只覆盖被显式指定的字段）
  return applyOverrides(out, c.png_overrides);
}

/**
 * 把用户自定义内容合并进派生数据。
 * - 只覆盖 override 中显式出现的字段，其余保持派生值（避免一次改写把整块钉死）。
 * - 数组按下标合并：允许只改第 2 条的某个字段，不影响其它条目。
 * - undefined / null 视为「未改写」，直接跳过。
 */
function applyOverrides(base, ov) {
  if (!ov || typeof ov !== 'object') return base;
  const merge = (b, o) => {
    if (o === undefined || o === null) return b;
    if (Array.isArray(b) && Array.isArray(o)) {
      return b.map((item, i) => (i < o.length ? merge(item, o[i]) : item));
    }
    // 按条目稳定键存的改写（keyListOverrides 的产物）：{ "project_progress#31": {...} }；
    // 换不成键的旧条目以下标字符串保留，仍按位置叠加
    if (Array.isArray(b) && o && typeof o === 'object') {
      return b.map((item, i) => {
        const hit = item && item._key != null && o[item._key] != null ? o[item._key] : o[String(i)];
        return merge(item, hit);
      });
    }
    if (Array.isArray(b) || Array.isArray(o)) return Array.isArray(o) ? o : b;
    if (b && typeof b === 'object' && o && typeof o === 'object') {
      const out = { ...b };
      Object.keys(o).forEach(k => { out[k] = merge(b[k], o[k]); });
      return out;
    }
    return o;
  };
  return merge(base, ov);
}

/**
 * 把列表型改写从「下标」换成「条目稳定键」（_key，如 project_progress#31）。
 * 下标会随隐藏条目、重排和周五重生成漂移：#135 里给「鸿蒙有礼」写的进展，在隐藏了前面
 * 几个项目后落到了「商务储备」上。下标只在「用户正看着的那一版」里有意义，因此由保存接口
 * 用库里现存内容渲染出的同一份数据（view）来换；换不到键的条目原样以下标字符串保留。
 */
function keyListOverrides(ov, view) {
  if (!ov || typeof ov !== 'object' || Array.isArray(ov) || !view) return ov;
  const out = { ...ov };
  Object.keys(out).forEach((list) => {
    const src = out[list];
    const items = view[list];
    if (!src || typeof src !== 'object' || !Array.isArray(items) || !items.some(x => x && x._key != null)) return;
    // 对象里整数键会被 JS 排在最前；先放已有键、后放新下标，保证「新写的覆盖旧的」
    const isIdx = ([k]) => /^\d+$/.test(k);
    const raw = Array.isArray(src) ? src.map((v, i) => [String(i), v]) : Object.entries(src);
    const entries = raw.filter(e => !isIdx(e)).concat(raw.filter(isIdx));
    if (!entries.some(isIdx)) return;   // 已是键值形式
    const keyed = {};
    entries.forEach(([k, v]) => {
      if (v === undefined || v === null) return;
      const item = /^\d+$/.test(k) ? items[Number(k)] : null;
      const target = item && item._key != null ? item._key : k;
      // 同一条目既有旧键又有新下标改写时，逐字段合并，新写的覆盖旧的
      keyed[target] = keyed[target] && typeof keyed[target] === 'object' && typeof v === 'object'
        ? { ...keyed[target], ...v } : v;
    });
    out[list] = keyed;
  });
  return out;
}

/** 可切换的区块清单（顺序即渲染顺序，供前端生成勾选项） */
const SECTION_KEYS = ['headline', 'summary', 'primary', 'secondary', 'highlights', 'cps', 'keyChanges', 'works', 'nextWeekItems', 'attentionItems', 'achievementItems', 'nextFocus'];
const SECTION_LABELS = {
  headline: '顶部季度概览',
  summary: '本周经营摘要',
  primary: '主要指标',
  secondary: '其他业务指标',
  highlights: '本周业务表现',
  cps: 'CPS 业务速览',
  keyChanges: '本周关键变化',
  works: '重点工作汇报',
  nextWeekItems: '下周重点工作',
  attentionItems: '本周关注与风险',
  achievementItems: '新增成果',
  nextFocus: '下周汇报重点',
};

/** 缺省全开；只认已知 key，未知项忽略，避免脏配置把区块整片关掉 */
function normalizeSections(raw) {
  const out = {};
  SECTION_KEYS.forEach(k => { out[k] = true; });
  if (raw && typeof raw === 'object') {
    SECTION_KEYS.forEach(k => { if (raw[k] === false) out[k] = false; });
  }
  return out;
}

module.exports = {
  buildReportData, applyOverrides, keyListOverrides,
  SECTION_KEYS, SECTION_LABELS, normalizeSections,
  // 导出内部工具便于单测
  _internal: { toneOf, gapText, channelAbbr, weekIndexInQuarter, yuanToWan, signedWan, avgPrice, dailyAvg },
};
