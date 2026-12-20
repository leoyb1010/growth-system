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
const { createHash } = require('node:crypto');

const { effectiveRate, directionOf } = require('../utils/indicatorDirection');

const NEAR_BAND = 7;

function toneOf(rate, timeProgress) {
  if (!Number.isFinite(rate) || !Number.isFinite(timeProgress)) return 'muted';
  const d = rate - timeProgress;
  if (d >= 0) return 'ahead';
  if (d >= -NEAR_BAND) return 'near';
  return 'behind';
}

// 原来的达标判据包括相等。展示时把持平与真正领先分开。
function paceTone(rate, timeProgress) {
  return rate != null && rate === timeProgress ? 'ink' : toneOf(rate, timeProgress);
}

/** 主要指标用完整表述（领先时间进度 12%），次要指标用短表述（落后 8%） */
function gapText(rate, timeProgress, { full = false } = {}) {
  if (!Number.isFinite(rate) || !Number.isFinite(timeProgress)) return '独立口径';
  const d = Number((rate - timeProgress).toFixed(2));
  if (d === 0) return '持平';
  if (d > 0) return full ? `领先时间进度 ${d}%` : `领先 ${d}%`;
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
  return (Math.round(n) || 0).toLocaleString('en-US').replace(/^-/, '−');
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
  const rounded = Math.round(Math.abs(n));
  const sign = !rounded ? '' : n > 0 ? '+' : '−';
  return `${sign}${group(rounded)}${unit}`;
}

/** 元 → 万元，保留 1 位，如 1825053 → "182.5万" */
function yuanToWan(v, digits = 1) {
  const n = num(v);
  if (n === null) return DASH;
  return decimal(n / 10000, digits) + '万';
}

function decimal(n, digits) {
  const s = n.toFixed(digits);
  return Number(s) === 0 ? (0).toFixed(digits) : s.replace(/^-/, '−');
}

function pct(v) {
  const n = num(v);
  return n === null ? DASH : String(Math.round(n)).replace(/^-/, '−') + '%';
}

function signedPct(v, digits = 1) {
  const n = num(v);
  if (n === null) return DASH;
  const r = Number(n.toFixed(digits));
  const sign = r > 0 ? '+' : r < 0 ? '−' : '';
  return `${sign}${Math.abs(r).toFixed(digits)}%`;
}

/** 数量类指标按其单位输出，如 6.94 万单 */
function withUnit(v, unit) {
  const n = num(v);
  if (n === null) return DASH;
  const s = Math.abs(n) >= 100 ? group(n) : String(Number(n.toFixed(2))).replace(/^-/, '−');
  return `${s}${unit || ''}`;
}

function signedWithUnit(v, unit) {
  const n = num(v);
  if (n === null) return DASH;
  const a = Number(Math.abs(n).toFixed(2));
  const sign = !a ? '' : n > 0 ? '+' : '−';
  return `${sign}${a >= 100 ? group(a) : a}${unit || ''}`;
}

// ---------- 周期辅助 ----------
function quarterOf(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [year, month, day] = dateStr.split('-').map(Number);
  const utc = Date.UTC(year, month - 1, day);
  if (new Date(utc).toISOString().slice(0, 10) !== dateStr) return null;
  return { quarter: 'Q' + Math.ceil(month / 3), year, utc };
}

/** 该周属于本季度第几周（按周结束日归属季度，与周报季度锚定口径一致） */
function weekIndexInQuarter(weekEnd) {
  const q = quarterOf(weekEnd);
  if (!q) return null;
  const qStartMonth = (Number(q.quarter.slice(1)) - 1) * 3;
  const days = (q.utc - Date.UTC(q.year, qStartMonth, 1)) / 86400000;
  return Math.min(13, Math.floor(days / 7) + 1);
}

/** 客单价 = 实收金额 / 签约单数（元） */
function avgPrice(amount, count) {
  const a = num(amount), n = num(count);
  if (a === null || !n) return DASH;
  return decimal(a / n, 1) + '元';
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

// ICU 拼音排序的 23 个声母区间，不把未登记的汉字回显到周报。
const pinyin = new Intl.Collator('zh-CN-u-co-pinyin');
const initials = 'ABCDEFGHJKLMNOPQRSTWXYZ';
const boundaries = '吖丷嚓咑妸发旮哈丌咔垃呣拏喔妑七呥仨他屲夕丫帀';
const businessReadings = { 重: 'C', 长: 'C', 長: 'C', 行: 'H', 厦: 'X', 乐: 'L', 樂: 'L' };
function hanInitial(ch) {
  if (businessReadings[ch]) return businessReadings[ch];
  let lo = 0, hi = boundaries.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (pinyin.compare(ch, boundaries[mid]) < 0) hi = mid;
    else lo = mid;
  }
  return initials[lo];
}

function channelAbbr(name) {
  const parts = String(name || '').normalize('NFKC').match(/[A-Za-z]+|\d+|\p{Script=Han}/gu) || [];
  const code = parts.map(part => {
    if (/^\d/.test(part)) return part.slice(-2);
    if (!/^[A-Za-z]/.test(part)) return hanInitial(part);
    const word = part.toUpperCase();
    if (parts.length > 1) return word[0];
    if (word.length <= 2) return word;
    return word[0] + (word.slice(1).match(/[^AEIOU]/)?.[0] || word.at(-1));
  }).join('');
  if (/^\d+$/.test(code)) return 'C' + code.slice(-5);
  return code.length > 6 ? code.slice(0, 3) + code.slice(-2) : code || 'CH';
}

// 不按本周排名或碰撞组编号。即便本周只剩一个同名渠道也保留身份后缀。
function channelLabel(ch, index = 0) {
  const name = String(ch.channel_name || ch.channel_code || '').trim();
  const id = String(ch.channel_id ?? '').trim();
  if (!id && !name) return 'CH-N' + (index + 1);
  const suffix = /^\d+$/.test(id) ? BigInt(id).toString()
    : createHash('sha256').update(id || name).digest('hex').slice(0, 5).toUpperCase();
  return channelAbbr(name) + '-' + suffix;
}

// 同主站顶卡，季度实绩先累加再取整。增量按部门逐列补齐，缺一个部门就保留未知。
function aggregateProfit(rows, deltas, otherWow) {
  const profits = rows.filter(k => isProfitIndicator(k.indicator));
  if (!profits.length) return null;
  const sum = field => profits.reduce((s, row) => s + (num(row[field]) ?? 0), 0);
  if (profits.length === 1 && !('target' in profits[0]) && !('actual' in profits[0])) return profits[0];
  const target = profits.some(row => num(row.target) !== null) ? sum('target') : null;
  const actual = profits.some(row => num(row.actual) !== null) ? Math.round(sum('actual')) : null;
  const result = { target, actual, completion_rate: target > 0 && actual !== null ? Math.round(actual / target * 100) : null };
  for (const field of ['wow_actual_delta', 'last_week_delta', 'month_to_date_delta']) {
    const values = profits.map(row => num(row[field])
      ?? num(otherWow.get(`${row.dept_id}::${row.indicator}`)?.[field])
      ?? num(deltas?.[`${row.dept_id}|${row.indicator}`]?.[field]));
    result[field] = values.includes(null) ? null : values.reduce((a, b) => a + b, 0);
  }
  return result;
}

/**
 * 源条目定位键：把渲染行映射回 content_json 里的源数组元素，用于「隐藏这一条」。
 * 优先用业务 id（稳定，重排也不错位）；无 id 的（如 key_changes）退化为下标。
 */
function srcKey(list, item, index) {
  return item && item.id != null ? `${list}#${item.id}` : `${list}@${index}`;
}

function highlightTone(tag) {
  // “超标完成”指超额交付，单独的“超标”指越过上限。混合表述优先提示风险。
  if (/风险|预警|阻塞|落后|回落|下降|下跌|未达|(?<!完成|达成)超标(?!完成|达成)/.test(tag)) return 'behind';
  return /领先|达成|超额|回升|增长|高位|新高|达标|超标完成|完成超标/.test(tag) ? 'ahead' : 'ink';
}

function attentionTone(tag) {
  return /风险|预警|阻塞|落后|回落|下降|下跌|超标/.test(tag) ? 'behind' : 'ink';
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
  const progressNote = (rate, full = false) => rate === null ? '资料不足，暂不判断'
    : TP === null ? '时间进度未知，暂不比较' : gapText(rate, TP, { full });
  const deptSummary = c.kpi_dept_summary || {};
  const totalGmv = deptSummary.total_gmv || {};
  const cpsSource = c.cps_summary || c.business_summary?.cps || {};
  const cps = cpsSource.has_data === false ? {} : cpsSource;
  const kpiRows = Array.isArray(c.kpi_summary) ? c.kpi_summary : [];
  const q = quarterOf(c.week_end || c.week_start) || { quarter: 'Q?' };
  const quarterMonth = Number(q.quarter.slice(1)) * 3;
  const quarterDays = q.year ? (Date.UTC(q.year, quarterMonth, 1) - Date.UTC(q.year, quarterMonth - 3, 1)) / 86400000 : null;
  const issueNo = opts.reportId != null ? `第 ${opts.reportId} 期` : '';

  const findKpi = (predicate) => kpiRows.find(predicate) || null;
  const rowsOf = (key) => (Array.isArray(grouped[key]) ? grouped[key] : []);

  // ===== meta =====
  const meta = {
    title: opts.title || 'X 增长业务周报',
    range: [c.week_start, c.week_end].filter(Boolean).join(' – '),
    quarterDays,
    issue: issueNo,
    quarterWeek: q.year ? [q.quarter, c.week_end && `第 ${weekIndexInQuarter(c.week_end)} 周`].filter(Boolean).join(' ') : '',
    generatedAt: c.generated_at || '',
    asOf: c.week_end || '',   // 检查点是否已过，按周报截止日判断
    // Preserve unknown metadata for the renderer; an absent progress must not become a fake 0% line.
    timeProgress: TP === null ? null : Math.round(TP),
    footnoteLeft: `数据来源：growth-system 周报${opts.reportId != null ? ` #${opts.reportId}` : ''}${c.generated_at ? `　·　生成时间 ${c.generated_at}` : ''}`,
    // 口径说明必须与 gmvComposition.js 的现行口径一致：部门 GMV 总计 = 拓展组 GMV + 私域组 GMV，
    // 学习会员/CPS GMV 等为独立业务指标，不计入总计。
    footnoteRight: '部门 GMV 总计 = 拓展组 GMV + 私域组 GMV　·　学习会员 / CPS GMV 等为独立指标不计入　·　ASO 默认不在周报展示',
  };

  // ===== headline =====
  const gmvRate = completionRate(totalGmv.target, totalGmv.actual, totalGmv.rate);
  const cpsCur = cps.current || {};
  const cpsCmp = cps.compare || {};
  const cpsDelta = cps.delta || {};
  const cpsWowPct = num(cpsCmp.actual_amount) > 0 && num(cpsDelta.actual_amount) !== null
    ? (num(cpsDelta.actual_amount) / num(cpsCmp.actual_amount)) * 100
    : null;

  const roundedWow = cpsWowPct === null ? null : Number(cpsWowPct.toFixed(1));
  const cpsWowTone = roundedWow === null ? 'muted' : roundedWow === 0 ? 'ink' : roundedWow > 0 ? 'ahead' : 'behind';
  const headline = {
    quarterLabel: `${q.year ? q.quarter : '本季'} 部门 GMV 累计`,
    quarterValue: group(totalGmv.actual),
    quarterUnit: '万',
    quarterGoal: `/ 目标 ${wan(totalGmv.target)}`,
    completion: pct(gmvRate),
    completionValue: Math.round(num(gmvRate) ?? 0),
    gapText: progressNote(gmvRate, true),
    gapTone: paceTone(gmvRate, TP),
    kpis: [
      {
        label: '本周 GMV 新增',
        value: signedWan(totalGmv.wow_actual_delta),
        sub: '上周新增 ' + signedWan(totalGmv.last_week_delta),
        subTone: 'muted',
      },
      ...(cpsSource.has_data === false ? [] : [{
        label: 'CPS 本周实收',
        value: yuanToWan(cpsCur.actual_amount),
        sub: roundedWow === null ? '环比 —' : `环比 ${signedPct(roundedWow)}`,
        subTone: cpsWowTone,
      }]),
    ],
  };

  // ===== summary =====
  const deptWow = new Map();
  const otherWow = new Map();
  for (const dept of deptSummary.departments || []) {
    if (dept?.dept_id == null) continue;
    if (dept.gmv) deptWow.set(dept.dept_id, dept.gmv);
    for (const row of dept.others || []) {
      if (row?.indicator) otherWow.set(`${dept.dept_id}::${row.indicator}`, row);
    }
  }
  const profitKpi = aggregateProfit(kpiRows, c.kpi_deltas, otherWow);
  // 只有百分比的旧快照仍可展示。显式缺失实绩或无有效目标的行不能冒充 0%。
  const rowRate = row => ('target' in row || 'actual' in row)
    ? completionRate(row.target, row.actual, row.completion_rate) : num(row.completion_rate);
  const pickRate = (indicator) => {
    const row = findKpi(k => k.indicator === indicator);
    return row ? rowRate(row) : null;
  };
  const opsGmvRow = rowsOf('row2').find(r => r.dept_id === 2) || null;

  const statCandidates = [
    profitKpi && { label: '预估利润完成率', rate: rowRate(profitKpi) },
    { label: 'CPS GMV 完成率', rate: pickRate('CPS GMV') },
    { label: '新订单量完成率', rate: pickRate('新订单量') },
    opsGmvRow && { label: `${opsGmvRow.dept_name || '私域组'} GMV 完成率`, rate: rowRate(opsGmvRow) },
  ].filter(x => x && x.rate !== null);

  const summary = {
    editable: true,
    // week_conclusion 由既有规则/AI 生成，此处只取首段作为摘要，不改写其内容
    text: String(c.week_conclusion || '').split(/\n\s*\n/)[0].trim(),
    stats: statCandidates.slice(0, 4).map(s => ({
      label: s.label,
      value: pct(s.rate),
      note: TP === null ? '时间进度未知' : gapText(s.rate, TP),
      tone: paceTone(s.rate, TP),
    })),
  };

  // ===== primary（固定 2 项：部门 GMV / 部门预估利润）=====
  const mkPrimary = (name, target, actual, inputRate, deltas, unit = '万') => {
    const rate = completionRate(target, actual, inputRate);
    return {
      name, goal: wan(target, unit), pct: pct(rate), value: Math.round(rate ?? 0),
      gap: progressNote(rate, true), tone: paceTone(rate, TP),
      // 三个增量全部来自 KPI 修改历史还原（见 kpiHistoryService），还原不出才留「—」
      wk: signedWan(deltas?.wow_actual_delta, unit),
      last: signedWan(deltas?.last_week_delta, unit),
      month: signedWan(deltas?.month_to_date_delta, unit),
      quarter: wan(actual, unit),
    };
  };

  const primary = [];
  const gmvRow1 = rowsOf('row1').find(r => r.indicator === 'GMV');
  if (gmvRow1 || totalGmv.actual != null) {
    primary.push(mkPrimary('部门 GMV', totalGmv.target ?? gmvRow1?.target,
      totalGmv.actual ?? gmvRow1?.actual, gmvRate ?? gmvRow1?.rate, totalGmv));
  }
  if (profitKpi) {
    primary.push(mkPrimary('部门预估利润', profitKpi.target, profitKpi.actual, profitKpi.completion_rate, profitKpi));
  }

  // ===== secondary（其他业务指标）=====
  const secondary = [];
  const pushSecondary = (row, deltas) => {
    const rate = rowRate(row);
    const inverse = row.inverse === true || row.direction === 'lower_better' || directionOf(row.indicator) === 'lower_better';
    const unit = row.unit === '万元' ? '万' : (row.unit || '');
    const actual = num(row.actual), target = num(row.target);
    const canJudge = inverse && actual !== null && target !== null && target >= 0;
    const diff = canJudge ? actual - target : null;
    const status = !canJudge ? DASH : diff <= 0 ? '达标' : '超标';
    const diffText = !canJudge ? DASH : signedWithUnit(diff, unit === '%' ? 'pt' : unit);
    const judged = rate === null || !inverse ? rate
      : num(row.effective_rate) ?? effectiveRate(row.indicator, row.actual, row.target, rate);
    const d = deltas || {};
    secondary.push({
      name: row.label || `${row.dept_name || ''} ${row.indicator}`.trim(),
      // 保留旧调用方读取的有效值，反向行不展示完成率，按实绩与上限的差值判定状态。
      value: Math.round(judged ?? 0),
      inverse,
      pct: inverse ? DASH : pct(rate),
      ...(inverse ? { status } : {}),
      gap: inverse ? diffText : rate === null ? DASH : TP === null ? '未知' : gapText(rate, TP),
      tone: inverse ? (!canJudge ? 'muted' : diff <= 0 ? 'ahead' : 'behind') : paceTone(rate, TP),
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
    const hit = changes.find(k => !k._hidden && k.type === type);
    return hit ? String(hit.text) : null;
  };
  const highlights = [];
  highlights.push({
    _key: 'highlights#gmv', kind: '总量表现',
    tag: progressNote(gmvRate).replace(/^(领先|落后) (\d+(?:\.\d+)?)%$/, '$1 $2 个百分点'),
    tone: paceTone(gmvRate, TP),
    title: gmvRate === null ? 'GMV 季度资料不足' : `GMV 季度完成率 ${pct(gmvRate)}`,
    desc: `季度累计 ${wan(totalGmv.actual)}，本周新增 ${signedWan(totalGmv.wow_actual_delta)}。`,
  });
  const structureDesc = rowsOf('row2')
    .map(r => `${r.dept_name} GMV 完成率 ${pct(rowRate(r))}`).join('，');
  if (structureDesc) {
    highlights.push({
      _key: 'highlights#structure', kind: '结构表现',
      tag: TP === null ? '时间进度未知' : opsGmvRow && rowRate(opsGmvRow) !== null && rowRate(opsGmvRow) > TP ? '贡献高位' : '结构分化',
      tone: TP === null ? 'muted' : opsGmvRow && rowRate(opsGmvRow) !== null && rowRate(opsGmvRow) > TP ? 'ahead' : 'ink',
      title: '各组贡献结构',
      desc: `${structureDesc}。`,
    });
  }
  if (cps.has_data) {
    highlights.push({
      _key: 'highlights#cps', kind: '业务表现',
      tag: roundedWow === null ? '暂无对比' : roundedWow === 0 ? '环比持平' : (roundedWow > 0 ? '环比回升' : '环比回落'),
      tone: cpsWowTone,
      title: `CPS 实收环比 ${roundedWow === null ? DASH : signedPct(roundedWow)}`,
      // 同样不提客诉/退款率（口径不可靠，见 stats2 处说明）
      desc: `本周实收 ${yuanToWan(cpsCur.actual_amount)}，签约 ${group(cpsCur.actual_count)} 单，`
        + `客单价 ${avgPrice(cpsCur.actual_amount, cpsCur.actual_count)}，`
        + `上周实收 ${yuanToWan(cpsCmp.actual_amount)}。`,
    });
  } else if (firstText('deviation')) {
    highlights.push({ _key: 'highlights#deviation', kind: '业务表现', tag: '关注', tone: 'behind', title: '需关注项', desc: firstText('deviation') });
  }

  // ===== CPS 速览 =====
  const channels = (Array.isArray(cps.top_channels) ? cps.top_channels : [])
    .filter(Boolean).sort((a, b) => (num(b.amount) ?? -Infinity) - (num(a.amount) ?? -Infinity)
      || (num(a.channel_id) ?? Infinity) - (num(b.channel_id) ?? Infinity));
  const totalAmount = channels.reduce((sum, ch) => sum + Math.max(num(ch.amount) ?? 0, 0), 0);
  const cpsBlock = {
    range: [cps.period?.start || c.week_start, cps.period?.end || c.week_end].filter(Boolean).join(' – '),
    stats1: [
      { label: '本周实收', value: yuanToWan(cpsCur.actual_amount) },
      { label: '上周实收', value: yuanToWan(cpsCmp.actual_amount), tone: 'muted' },
      {
        label: '环比变化',
        value: roundedWow === null ? DASH : signedPct(roundedWow),
        tone: cpsWowTone,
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
    channels: channels.map((ch, index) => {
      // 只拿到 Top 渠道，分母为本表已列非负渠道的合计，条长与数字使用同一口径。
      const amount = num(ch.amount);
      const share = totalAmount > 0 && amount !== null && amount >= 0 ? amount / totalAmount * 100 : null;
      return { name: channelLabel(ch, index), v: yuanToWan(amount), w: share ?? 0, share: pct(share) };
    }),
  };

  // ===== works（重点工作）=====
  // 在过滤之前固定源下标，保证无 id 条目的隐藏、改写仍指向原始数组。
  const visible = (list, items) => (Array.isArray(items) ? items : [])
    .map((item, i) => item && !item._hidden ? { ...item, _key: srcKey(list, item, i) } : null)
    .filter(Boolean);
  const progressList = visible('project_progress', c.project_progress);
  const nextList = visible('next_week_key_work', c.next_week_key_work);
  const nextById = new Map();
  nextList.forEach(p => {
    if (p.id != null) nextById.set(String(p.id), p);
    if (p.name) nextById.set(`n:${p.name}`, p);
  });
  // 正文类字段（本周进展 / 下周安排）全文输出：保留换行与「1. 2.」编号，不截断。
  // 此前用 oneLine 压成单行并截到 60/80 字加「…」，长图和编辑面板都看不到后半段（2026-10-26）。
  const fullText = (s) => {
    const t = String(s ?? '').replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return t || DASH;
  };
  // 运营项目的本期目标原样透出，由模板画目标条（完成率 / 检查点 / 实际与目标）
  const goalOf = (p) => (p.cycle_goal && p.cycle_goal.target_value != null ? {
    metric_name: p.cycle_goal.metric_name, target_value: p.cycle_goal.target_value, actual_value: p.cycle_goal.actual_value,
    unit: p.cycle_goal.unit || '', checkpoint_value: p.cycle_goal.checkpoint_value, checkpoint_date: p.cycle_goal.checkpoint_date,
    quarter: p.cycle_goal.quarter || '',
  } : null);
  const nextOf = p => {
    const match = nextById.get(String(p.id)) ?? nextById.get(`n:${p.name}`);
    if (match?.id != null && p.id != null && String(p.id) !== String(match.id)) return null;
    return match;
  };
  const works = progressList.map(p => ({
    _key: p._key,
    name: fullText(p.name),
    stage: p.operating_status || p.status || '进行中',
    managementMode: p.management_mode,
    progressValue: p.management_mode === 'continuous' || num(p.progress_pct) === null
      ? null : Math.max(0, Math.min(100, Number(p.progress_pct))),
    owner: p.owner_name || DASH,
    progress: reportProjectProgress(p),
    now: fullText(p.weekly_progress),
    next: fullText(nextOf(p)?.next_week_focus),
    dept: p.dept_name || '',
    goal: goalOf(p),
  }));

  // ===== 下周重点工作（完整列表，此前整块缺失）=====
  const nextWeekItems = nextList.map(p => ({
    _key: p._key,
    name: fullText(p.name),
    owner: p.owner_name || DASH,
    dept: p.dept_name || '',
    progress: reportProjectProgress(p),
    focus: fullText(p.next_week_focus),
  }));

  // ===== 本周关注（需要决策/风险/临期）=====
  const attentionRow = (p, fallback) => {
    const blocked = /阻塞/.test(p.status) || /阻塞/.test(p.operating_status);
    const tag = p.decision_needed ? '待决策' : blocked ? '阻塞'
      : p.status === '风险' ? '风险' : p.status === '严重预警' ? '严重预警' : fallback;
    return {
      _key: p._key, name: fullText(p.name), owner: p.owner_name || DASH,
      status: p.status || '', tag, tone: attentionTone(tag),
      desc: fullText(p.risk_desc || p.block_reason || p.next_action),
    };
  };
  // 同一项目优先沿用关注栏的编辑键。先合并再过滤，隐藏该条时不会从风险栏复现。
  const rw = c.risk_and_warnings || {};
  const projectItems = new Map();
  for (const [source, items] of [['week_attention', c.week_attention], ['risk_and_warnings.risk_projects', rw.risk_projects]]) {
    if (!Array.isArray(items)) continue;
    items.forEach((p, i) => {
      if (!p) return;
      const key = srcKey(source, p, i);
      const id = p.id == null ? key : String(p.id);
      const existing = projectItems.get(id);
      if (!existing) {
        projectItems.set(id, { ...p, _key: key, inRisk: source !== 'week_attention' });
      } else if (!p._hidden) {
        existing.inRisk ||= source !== 'week_attention';
        existing.risk_desc ||= p.risk_desc || p.block_reason;
        existing.owner_name ||= p.owner_name;
        existing.decision_needed ||= p.decision_needed;
        if (/阻塞|严重预警/.test(p.status)) existing.status = p.status;
      }
    });
  }
  const attentionItems = [...projectItems.values()].filter(p => !p._hidden)
    .map(p => attentionRow(p, p.inRisk ? '风险' : p.priority || '关注'));
  // 严重预警是指标，不能按项目 id 合并。
  const riskItems = visible('risk_and_warnings.severe_warnings', rw.severe_warnings).map(p => ({
    _key: p._key, name: fullText(p.indicator || p.name), owner: p.dept_name || DASH,
    tag: '严重预警', tone: 'behind',
    desc: fullText(p.text || p.desc || (num(p.completion_rate) !== null ? `完成率 ${pct(p.completion_rate)}` : DASH)),
  }));

  const achievementItems = visible('new_achievements', c.new_achievements).map(a => ({
    _key: a._key,
    name: fullText(a.project_name || a.name),
    owner: a.owner_name || DASH,
    type: a.achievement_type || '',
    desc: fullText(a.quantified_result),
  }));

  const CHANGE_TONE = { achieved: 'ahead', progress: 'ink', deviation: 'behind' };
  const keyChanges = visible('key_changes', changes).map(k => ({
    _key: k._key,
    tone: CHANGE_TONE[k.type] || 'muted',
    text: fullText(k.text),
  }));

  // ===== nextFocus =====
  // 在「重点工作」里被隐藏的项目也不进页脚：否则用户藏掉的项目会从这一行冒出来
  const hiddenProjects = new Set((Array.isArray(c.project_progress) ? c.project_progress : [])
    .filter(p => p && p._hidden && p.id != null).map(p => String(p.id)));
  const focusItems = nextList.filter(p => p.id == null || !hiddenProjects.has(String(p.id)))
    .slice(0, 4).map(p => fullText(p.name)).filter(x => x !== DASH);
  const nextFocus = focusItems.length ? focusItems.join('　·　') : '';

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
    cps: sections.cps && (cps.has_data || channels.length || (cps.has_data == null && num(cpsCur.actual_amount) !== null)) ? cpsBlock : { range: '', stats1: [], stats2: [], channels: [] },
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
  const edited = applyOverrides(out, c.png_overrides);
  // 对象和字符串改写也必须服从整栏隐藏，恢复时仍可使用原改写。
  for (const key of SECTION_KEYS) {
    if (!sections[key]) edited[key] = out[key];
  }
  // 改写后的标签与说明才是最终展示依据，不能复用原来的风险色或去重结果。
  for (const a of edited.attentionItems) a.tone = attentionTone(a.tag);
  edited.highlights.forEach((h, i) => {
    if (h.tag !== highlights[i]?.tag) h.tone = highlightTone(h.tag);
  });
  const shown = new Map();
  edited.works.forEach((work, i) => {
    const plan = nextOf(progressList[i]);
    if (plan && work.next && work.next !== DASH) shown.set(plan._key, { i, text: work.next });
  });
  for (const item of edited.nextWeekItems) {
    const work = shown.get(item._key);
    if (work && work.text === item.focus) item.repeatOf = `works.${work.i}.next`;
  }
  return edited;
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
    // 总量表现固定在首位，只有它时兼容旧面板的单元素数组。可选项及新面板对象都转为稳定键。
    if (list === 'highlights' && Array.isArray(src) && items.length === 1 && src.length === 1
        && items[0]._key === 'highlights#gmv') return;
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
const SECTION_KEYS = ['headline', 'summary', 'primary', 'secondary', 'highlights', 'cps', 'keyChanges', 'works', 'achievementItems', 'attentionItems', 'nextWeekItems', 'nextFocus'];
const SECTION_LABELS = {
  headline: '顶部季度概览',
  summary: '本周经营摘要',
  primary: '核心业务指标',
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
  buildReportData, applyOverrides, keyListOverrides, channelLabel, paceTone,
  SECTION_KEYS, SECTION_LABELS, normalizeSections,
  // 导出内部工具便于单测
  _internal: { signedPct, toneOf, gapText, channelAbbr, weekIndexInQuarter, yuanToWan, signedWan, avgPrice, dailyAvg },
};
