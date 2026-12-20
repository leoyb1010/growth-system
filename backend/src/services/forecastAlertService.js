/**
 * 预测主动告警：对每日预测快照评估规则（含 7 日前对比），命中则建事件并多通道分发。
 * ------------------------------------------------------------------
 *  - 规则结构对齐 CpsAlertRule；触发判断复用 cpsAlertService.shouldTrigger。
 *  - 冷却期去重：同 (rule_code, scope, indicator) 在 cooldown_days 内不重复告警
 *    （预测类条件会连续成立数周，按日去重会每天刷屏）。
 *  - 同一 metric 同一行按 level 从高到低只触发一条（概率<=40 时不再重复报"<=60"）。
 *  - 建议文案：规则文案兜底，LLM 润色 best-effort（失败静默回退，与全站 AI 降级哲学一致）。
 *  - 收件人按数据范围收窄（照 cpsAlertService.notifyAlert 防越权模式）：
 *    管理员收全部；dept scope 额外发给该部门经理；公司级/CPS 级不发部门用户。
 */
const { Op } = require('sequelize');
const { ForecastAlertRule, ForecastAlertEvent, ForecastSnapshot, User } = require('../models');
const { shouldTrigger } = require('./cpsAlertService');
const { findTrendBase, CPS_INDICATOR } = require('./forecastSnapshotService');
const { isHoliday } = require('../utils/cnHolidays');
const notificationService = require('./notificationService');
const { todayString } = require('../utils/businessDate');

const LEVEL_RANK = { info: 0, warning: 1, critical: 2 };

// 反向指标（越低越好）清单来自预测引擎的方向配置（单一事实源）。
// 二期起达成概率已方向感知（P(X≤target)），prob_year 告警对反向指标恢复有效；
// 但 p50 下修/缺口扩大的"恶化方向"语义相反（下修=改善），趋势类指标仍跳过。
const { INDICATOR_DIRECTIONS } = require('./dashboardForecastService');
const INVERSE_INDICATORS = Object.keys(INDICATOR_DIRECTIONS).filter((k) => INDICATOR_DIRECTIONS[k] === 'lower_better');
const TREND_METRICS = ['p50_year_drop_pct', 'gap_widen_pct'];

const DEFAULT_RULES = [
  { code: 'FC_PROB_YEAR_CRIT', name: '全年达成概率告急', metric: 'prob_year', operator: '<=', threshold_value: 40, level: 'critical', scope_type: 'all', cooldown_days: 7, remark: '全年目标达成概率跌破 40%，需要立即干预' },
  { code: 'FC_PROB_YEAR_LOW', name: '全年达成概率偏低', metric: 'prob_year', operator: '<=', threshold_value: 60, level: 'warning', scope_type: 'all', cooldown_days: 7, remark: '全年目标达成概率跌破 60%' },
  // 季度级（2026-10 P1-8）：季度过半仍明显达不到，比全年概率更早、更具体。
  // 只在本季状态正常时评估（待录入 / 数据不足 / 已锁定都不给本季概率，见预测引擎 v10）。
  { code: 'FC_PROB_QUARTER_LOW', name: '本季达成概率偏低', metric: 'prob_quarter', operator: '<', threshold_value: 30, level: 'warning', scope_type: 'all', cooldown_days: 7, remark: '本季时间过半，达成概率仍低于 30%' },
  { code: 'FC_P50_YEAR_DROP', name: '全年预测显著下修', metric: 'p50_year_drop_pct', operator: '>=', threshold_value: 5, level: 'warning', scope_type: 'all', cooldown_days: 7, remark: '全年预测 P50 较 7 日前下修超 5%' },
  { code: 'FC_GAP_WIDEN', name: '全年缺口扩大', metric: 'gap_widen_pct', operator: '>=', threshold_value: 3, level: 'warning', scope_type: 'all', cooldown_days: 7, remark: '全年预计缺口较 7 日前扩大超过全年目标的 3%' },
  { code: 'FC_CPS_RENEWAL_DROP', name: 'CPS 续费流速下滑', metric: 'cps_renewal_drop_pct', operator: '>=', threshold_value: 15, level: 'warning', scope_type: 'cps', cooldown_days: 7, remark: 'CPS 续费净日均较 7 日前下滑超 15%，连包地板松动' },
  { code: 'FC_DATA_STALE', name: 'CPS 数据断更', metric: 'data_stale_days', operator: '>=', threshold_value: 3, level: 'warning', scope_type: 'cps', cooldown_days: 3, remark: 'CPS 日数据超过 3 天未更新，预测已不可信' },
  // 数据修订不是告警，是「这次对比不可比」的说明；info 级，冷却期与 7 日对比窗一致，
  // 免得同一次修订在窗口内的 7 天里天天播报。
  { code: 'FC_DATA_REVISION', name: '历史数据修订', metric: 'data_revision', operator: '>=', threshold_value: 1, level: 'info', scope_type: 'all', cooldown_days: 7, remark: '已完结季度实际或本季目标被修改，7 日对比含口径变化，本期不做下修/缺口判断' },
];

/** 启动时补齐默认规则（只建缺失的 code，不覆盖管理员已调过的阈值） */
async function ensureDefaultRules() {
  for (const r of DEFAULT_RULES) {
    try {
      const exists = await ForecastAlertRule.findOne({ where: { code: r.code }, attributes: ['id'], raw: true });
      if (!exists) await ForecastAlertRule.create(r);
    } catch (e) { console.error(`[预测告警] 默认规则 ${r.code} 初始化失败:`, e.message); }
  }
}

// 方言安全：DATEONLY 在 sqlite 是 'YYYY-MM-DD' 字符串，Postgres 可能是 Date 对象
function dateStr(v) {
  if (!v) return null;
  if (v instanceof Date) {
    return [v.getFullYear(), String(v.getMonth() + 1).padStart(2, '0'), String(v.getDate()).padStart(2, '0')].join('-');
  }
  return String(v).slice(0, 10);
}
function addDaysStr(value, days) {
  const d = new Date(`${dateStr(value)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function daysBetweenStr(a, b) {
  return Math.round((new Date(`${dateStr(b)}T00:00:00Z`) - new Date(`${dateStr(a)}T00:00:00Z`)) / 86400000);
}
function num(v) { return v == null ? null : Number(v); }
function fmtAmount(v, unit) {
  const n = Number(v) || 0;
  // 见 forecastDigestService.fmtAmount 的同款说明：单位已是「万元/万单」时不再压万，
  // 否则 10312.49 万元会被拼成「1.0万万元」。
  const isWanUnit = /^万/.test(String(unit || ''));
  if (isWanUnit) return `${Math.round(n).toLocaleString('en-US')}${unit}`;
  const s = Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1)}万` : `${Math.round(n)}`;
  return unit ? `${s}${unit}` : s;
}
function scopeLabel(snap, deptNameMap) {
  if (snap.scope_type === 'dept') return deptNameMap.get(snap.scope_id) || `部门${snap.scope_id}`;
  if (snap.scope_type === 'cps') return 'CPS';
  return '公司';
}

const TREND_COMPARE_METRICS = ['p50_year_drop_pct', 'gap_widen_pct', 'cps_renewal_drop_pct'];
// 季度级告警的时间门槛：本季时间进度过半才评估（季初概率本来就宽，报了也只是噪声）
const QUARTER_ALERT_MIN_PROGRESS = 50;

/**
 * 告警降级（2026-10 P1-7）：节假日 / 节后补录期 / 本季待录入时，「没录」比「没做」更可能。
 * 10/5 净利润假告警就是国庆 7 天零录入 + 旧公式逐日衰减造的。降级而不是静默：仍然留痕，但不按告急发。
 */
const LEVEL_DOWN = { critical: 'warning', warning: 'info', info: 'info' };
function hasHolidayBetween(fromDay, toDay) {
  if (!fromDay || !toDay) return false;
  for (let d = addDaysStr(fromDay, 1); d <= toDay; d = addDaysStr(d, 1)) {
    try { if (isHoliday(d)) return true; } catch (e) { return false; }
  }
  return false;
}
function downgradeReason(snap, day) {
  const basis = parseHorizons(snap).basis || {};
  try { if (isHoliday(day)) return '节假日期间'; } catch (e) { /* 日期格式异常：不降级 */ }
  if (basis.quarter_state === 'pending_entry') return '本季待录入';
  // 只看最近两周内的假期：观测点停在很久以前是「数据陈旧」（另有 stale_days / 置信 low），不是节后补录
  const recent = addDaysStr(day, -14);
  if (basis.data_as_of && hasHolidayBetween(basis.data_as_of > recent ? basis.data_as_of : recent, day)) return '节后数据待补录';
  return null;
}

/**
 * 数据修订检测（2026-09-03 二期 S-4）。
 * ------------------------------------------------------------------
 * 「全年 P50 变了」有两种完全不同的成因，此前一律按业务变化处理：
 *   ① 预测变了：本季流速、环比、因子的变化 —— 这才是该报的 DROP/WIDEN；
 *   ② 输入变了：已完结季度的实际或本季目标被人改了 —— 两次预测根本不同底，
 *      相减得到的是录入修订量，不是业务变化。
 * 生产实录：8/26 运营组 Q1/Q2 GMV 12.19/9.59 → 125/840（目标 61/80 → 123/160），
 * 次日全年 P50 8525.51 → 10377.76（+21.7%），周报按「较上周 +19.2%」印成业务改善；
 * 反向的误录回退则会同时触发 DROP + WIDEN 两条假告警。
 * 判据：actual_completed_sum / current_target（快照列，012 迁移新增）+ basis.year_target。
 * 缺基线（老快照没这些列）→ 返回 null，即「不判修订」：宁可漏判一次，也不把真实下滑吞掉。
 */
function parseHorizons(row) {
  try { return JSON.parse(row?.horizons_json || '{}'); } catch (e) { return {}; }
}
// 快照所属期间键：公司/部门口径带 basis.current_quarter；CPS 快照没有 basis，
// 用快照行的 year + snapshot_date 所在季度（与 forecastSnapshotService 写 row.year 的口径一致）。
function snapshotPeriodKey(row, parsed) {
  const basis = parsed?.basis || {};
  const day = String(row?.snapshot_date || '');
  const match = /^(\d{4})-(\d{2})-/.exec(day);
  const year = row?.year || (match ? match[1] : null);
  if (basis.current_quarter) return `${year || ''}:${basis.current_quarter}`;
  if (!match) return null;
  return `${year || match[1]}:Q${Math.ceil(Number(match[2]) / 3)}`;
}
/** 两份快照之间**可比**的修订判据字段（老快照没有这些列 → 该字段不参与判定） */
function revisionFields(snap, prev) {
  if (!prev) return [];
  const prevBasis = parseHorizons(prev).basis || {};
  const curBasis = parseHorizons(snap).basis || {};
  return [
    ['已完结季度实际', num(prev.actual_completed_sum), num(snap.actual_completed_sum)],
    ['本季目标', num(prev.current_target), num(snap.current_target)],
    ['全年目标', num(prevBasis.year_target), num(curBasis.year_target)],
  ]
    .filter(([, old, cur]) => old != null && cur != null)
    .map(([label, old, cur]) => ({ label, old, cur }));
}
function detectDataRevision(snap, prev) {
  if (!prev) return null;
  // 跨季不判（2026-09-03 复审 H3）：季度一切换，「已完结季实际」必然多出上季、「本季目标」必然换成新季，
  // 两个判据字段都会变——那是日历翻页，不是有人改了历史。不拦的话每个季初 7 天全量假「修订」，
  // 周报与前端一起印「不可比」。
  const prevBasis = parseHorizons(prev).basis || {};
  const curBasis = parseHorizons(snap).basis || {};
  const prevQ = prevBasis.current_quarter;
  const curQ = curBasis.current_quarter;
  if (prevQ && curQ && prevQ !== curQ) return null;
  // 季末补录不是「修订历史」（2026-10 P1-7）：上季最后一次录入早于季末、季度刚结束，
  // 节后补进来的那几天是本来就该有的数（Q3 9/30 2460 → 10/8–10/10 补录后 2620）。
  // 任一端处于补录窗内，「已完结季度实际」的变化不算修订。
  const inBackfill = !!(prevBasis.backfill || curBasis.backfill);
  // 容差：0.05（万元/单/%）或 0.1% 取大——改 100 元也封 7 天趋势对比，等于把护栏变成噪声源
  const changed = revisionFields(snap, prev)
    .filter((f) => !(inBackfill && f.label === '已完结季度实际'))
    .filter((f) => Math.abs(f.cur - f.old) > Math.max(0.05, Math.abs(f.old) * 1e-3));
  return changed.length ? changed : null;
}

/**
 * 对某快照行计算某 metric 的当前值。返回 {value, extra} 或 null（不适用）。
 * prev 为 7 日前（或更早最近一次）的同位快照，可能为 null。
 */
function computeMetric(metric, snap, prev) {
  const parsed = parseHorizons(snap);
  // 口径护栏：模型/口径版本变更后(如 GMV 目标公式调整)，跨版本的 7 日对比无意义，
  // 会把"口径切换"误报成"预测下修/缺口扩大"。版本不一致时对比类指标一律不适用。
  // 「不一致」按可比世代判（2026-09-04）：v5–v8 同口径只改公式，公式改了预测值当然会动，
  // 但那正是 7 日对比要衡量的东西；严格相等会让每次 bump 后趋势告警失明整整一周
  // （v7→v8 发版后 9/4–9/11 全部 null），只有跨世代（口径换了）才真的不可比。
  // 2026-10 起改回「严格同版本」：同世代只改公式也会让 p50 一夜之间变一截（9/4 v8 上线当天 7 条假下修）。
  // 失明一周的老问题由 evaluateForDate 的「基准改用新版本首份快照」（findTrendBase）解决，不靠放宽比较。
  const prevMismatch = !!(prev && prev.model_version && snap.model_version
    && prev.model_version !== snap.model_version);
  // cps_renewal_drop_pct 比的是 renewal_daily——输入统计量，与模型版本无关；
  // 跟着全局版本一起封 7 天，等于每次发版后 CPS 续费下滑告警失明一周（2026-09-03 复审 M6）。
  if (prevMismatch && TREND_COMPARE_METRICS.includes(metric) && metric !== 'cps_renewal_drop_pct') {
    return null;
  }
  // 跨季护栏（2026-09-04，与 detectDataRevision 同款）：季度一翻页，「全年 P50 / 缺口」的
  // 本季分量就从「Q3 收官预测」换成「Q4 收官预测」，两份快照比的是两个季度的公式，不是业务。
  // 10/1–10/7 只要录一笔 Q4 实际，p50_year_drop 10% / gap_widen 15% 立刻假报（xq.js 复现）。
  // 返回 null 即进 unevaluableKeys：既不新建，也不把旧告警误关成「已恢复」。
  if (prev && TREND_METRICS.includes(metric)) {
    const prevQ = snapshotPeriodKey(prev, parseHorizons(prev));
    const curQ = snapshotPeriodKey(snap, parsed);
    if (prevQ && curQ && prevQ !== curQ) return null;
  }
  // 数据不足（零实际的指标，见 dashboardForecastService 的 insufficient_data）：
  // p50 只是「剩余时间按目标节奏」的占位值，拿它报概率/下修/缺口都是拿占位值当结论。
  // 对比基准那一端同样要看：8/18「其他新形态GMV 全年预测下修 41.3%、缺口扩大 82.6%」
  // 就是拿 8/11 的占位值（a=0 时旧式 p50 = 目标 257.1）去比 8/17 首次录入后的真实值，
  // 一条真实录入被印成了一次业务塌方——四条告警（company+dept 各两条）全出自这里。
  const prevParsedBasis = prev ? parseHorizons(prev).basis : null;
  const eitherInsufficient = !!parsed.basis?.insufficient_data || !!prevParsedBasis?.insufficient_data;
  if (parsed.basis?.insufficient_data && metric === 'prob_year') return null;
  if (eitherInsufficient && TREND_COMPARE_METRICS.includes(metric)) return null;
  // 零实际那一端不看进度（2026-09-03 复审 M1）：insufficient_data 只在季度过了 25% 才标，
  // 季初 25% 内 a=0 的 p50 同样是「剩余时间按目标节奏」的占位值，拿它做对比基准照样是假下修。
  const zeroSide = num(parsed.basis?.current_actual) === 0 || num(prevParsedBasis?.current_actual) === 0;
  if (zeroSide && (metric === 'p50_year_drop_pct' || metric === 'gap_widen_pct')) return null;
  // 停更门：两份快照的观测点（实际值最后变化日）相同 = 期间没有任何新录入，
  // p50 若仍有差异只可能来自校准/季节因子/版本这类模型内部量，不是业务变化，不报。
  const asOfSame = !!parsed.basis?.data_as_of && parsed.basis.data_as_of === prevParsedBasis?.data_as_of;
  if (asOfSame && (metric === 'p50_year_drop_pct' || metric === 'gap_widen_pct')) return null;
  // 数据修订：本期对比不可比 —— 只发 info 说明，不报 DROP/WIDEN
  const revision = detectDataRevision(snap, prev);
  if (revision && TREND_COMPARE_METRICS.includes(metric)) return null;
  if (metric === 'data_revision') {
    // 没有对比基准、或两份快照都缺判据列（012 迁移之前的老快照）→ 判不了，不是"没修订"
    if (!prev || !revisionFields(snap, prev).length) return null;
    // 有可比字段而没检出修订 = 明确的"本期无修订"，返回 0 让旧的修订说明能被自动关闭
    return revision ? { value: 1, extra: { changes: revision, prevDate: dateStr(prev.snapshot_date) } } : { value: 0 };
  }
  switch (metric) {
    case 'prob_quarter': {
      const basis = parsed.basis || {};
      const v = num(snap.prob_quarter);
      if (v == null) return null;
      if (basis.quarter_state && basis.quarter_state !== 'normal') return null;
      if (!(num(basis.time_progress_pct) >= QUARTER_ALERT_MIN_PROGRESS)) return null;
      return { value: v, extra: { progress: num(basis.time_progress_pct), quarter: basis.current_quarter, p50: num(snap.p50_quarter), target: num(basis.current_target) } };
    }
    case 'prob_year': {
      const v = num(snap.prob_year);
      return v == null ? null : { value: v };
    }
    case 'p50_year_drop_pct': {
      const cur = num(snap.p50_year); const old = num(prev?.p50_year);
      if (cur == null || !(old > 0)) return null;
      return { value: ((old - cur) / old) * 100, extra: { old, cur, prevDate: dateStr(prev.snapshot_date) } };
    }
    case 'gap_widen_pct': {
      const curGap = num(snap.gap_year); const oldGap = num(prev?.gap_year);
      const p50 = num(snap.p50_year);
      if (curGap == null || oldGap == null || p50 == null) return null;
      const target = curGap + p50; // gap = target - p50 → target 可回推
      if (!(target > 0)) return null;
      return { value: ((curGap - oldGap) / target) * 100, extra: { oldGap, curGap, target, prevDate: dateStr(prev.snapshot_date) } };
    }
    case 'cps_renewal_drop_pct': {
      if (snap.indicator !== CPS_INDICATOR) return null;
      const cur = num(parsed.model?.renewal_daily);
      const prevParsed = (() => { try { return JSON.parse(prev?.horizons_json || '{}'); } catch (e) { return {}; } })();
      const old = num(prevParsed.model?.renewal_daily);
      if (cur == null || !(old > 0)) return null;
      return { value: ((old - cur) / old) * 100, extra: { old, cur, prevDate: dateStr(prev.snapshot_date) } };
    }
    case 'data_stale_days': {
      if (snap.indicator !== CPS_INDICATOR || !parsed.as_of) return null;
      return { value: daysBetweenStr(parsed.as_of, snap.snapshot_date), extra: { as_of: parsed.as_of } };
    }
    default:
      return null;
  }
}

// 规则文案（LLM 不可用时的兜底建议）
function ruleMessage(rule, snap, m, deptNameMap) {
  const label = scopeLabel(snap, deptNameMap);
  const unit = snap.unit || '';
  const v2 = (x) => Number(x).toFixed(1);
  switch (rule.metric) {
    case 'prob_quarter':
      return {
        message: `${label}·${snap.indicator} ${m.extra?.quarter || '本季'}时间已过 ${Math.round(m.extra?.progress || 0)}%，本季达成概率 ${v2(m.value)}%（阈值${rule.operator}${Number(rule.threshold_value)}）。本季预测 P50 ${fmtAmount(m.extra?.p50, unit)} / 目标 ${fmtAmount(m.extra?.target, unit)}。`,
        suggestion: '建议：①先确认本季实际已录到最新 ②对照预测页的本季区间，判断是节奏问题还是目标偏高 ③剩余时间内能追回的部分立成行动项。',
      };
    case 'prob_year':
      return {
        message: `${label}·${snap.indicator} 全年目标达成概率 ${v2(m.value)}%（阈值${rule.operator}${Number(rule.threshold_value)}）。全年预测 P50 ${fmtAmount(snap.p50_year, unit)}，预计缺口 ${fmtAmount(snap.gap_year, unit)}。`,
        suggestion: '建议：①核对本季实际录入是否完整 ②在预测页用达成概率与缺口定位落后的部门/指标 ③对缺口最大的业务线制定追赶动作并生成行动项跟踪。',
      };
    case 'p50_year_drop_pct':
      return {
        message: `${label}·${snap.indicator} 全年预测 P50 较 ${m.extra.prevDate} 下修 ${v2(m.value)}%（${fmtAmount(m.extra.old, unit)} → ${fmtAmount(m.extra.cur, unit)}）。`,
        suggestion: '建议：确认近 7 天实际数据是否异常（漏录/退款/掉量），若为真实下滑，尽快归因到部门与业务线并调整投入。',
      };
    case 'gap_widen_pct':
      return {
        message: `${label}·${snap.indicator} 全年预计缺口较 ${m.extra.prevDate} 扩大 ${fmtAmount(m.extra.curGap - m.extra.oldGap, unit)}（现缺口 ${fmtAmount(m.extra.curGap, unit)}，占全年目标 ${v2((m.extra.curGap / m.extra.target) * 100)}%）。`,
        suggestion: '建议：缺口在持续扩大而非一次性波动，需上会讨论追赶方案或调整目标口径。',
      };
    case 'cps_renewal_drop_pct':
      return {
        message: `CPS 续费净日均较 ${m.extra.prevDate} 下滑 ${v2(m.value)}%（${fmtAmount(m.extra.old, '元')}/日 → ${fmtAmount(m.extra.cur, '元')}/日）。续费是"不投也跑得动"的底盘，底盘松动影响所有周期预测。`,
        suggestion: '建议：查看 CPS 看板按渠道/产品拆分定位下滑来源，确认是退款异常还是续约率真实走低。',
      };
    case 'data_stale_days':
      return {
        message: `CPS 日数据已 ${Math.round(m.value)} 天未更新（最新数据日 ${m.extra.as_of}），当前预测基于过期数据，参考价值有限。`,
        suggestion: '建议：提醒渠道运营尽快补录/导入 CPS 日数据；数据恢复后预测自动回到可信状态。',
      };
    case 'data_revision': {
      const list = (m.extra.changes || [])
        .map((c) => `${c.label} ${fmtAmount(c.old, unit)} → ${fmtAmount(c.cur, unit)}`).join('；');
      return {
        message: `${label}·${snap.indicator} 的历史录入被修订（对比基准 ${m.extra.prevDate}）：${list}。本期「较上周」含数据修订，不作业务下修/缺口扩大判断。`,
        suggestion: '建议：确认修订后的数值为准确口径；若修订涉及已归档季度，请同步周报与复盘口径，避免同一数字在两处不一致。',
      };
    }
    default:
      return { message: `${label}·${snap.indicator} ${rule.metric}=${v2(m.value)}，阈值${rule.operator}${Number(rule.threshold_value)}`, suggestion: rule.remark || '' };
  }
}

// LLM 润色建议：best-effort，失败/超时/未配置一律返回 null 用规则文案
async function aiSuggestion(rule, snap, m, baseText) {
  try {
    const llm = require('../ai/services/aiLLMProvider');
    if (!llm.isAvailable()) return null;
    const out = await llm.chat({
      json: true,
      taskType: 'forecast_alert_suggestion',
      systemPrompt: '你是业绩增长系统的经营分析助手。基于给出的预测告警上下文，输出 JSON {"suggestion": "..."}：一段 80~160 字的中文行动建议，具体、可执行、面向管理层，不要复述告警本身。',
      prompt: JSON.stringify({
        rule: { name: rule.name, metric: rule.metric, threshold: Number(rule.threshold_value) },
        indicator: snap.indicator, scope: snap.scope_type,
        metric_value: m.value, extra: m.extra || {},
        p50_year: num(snap.p50_year), gap_year: num(snap.gap_year), prob_year: num(snap.prob_year),
        base_suggestion: baseText,
      }),
      fallback: null,
      normalize: require('../ai/utils/aiSchemas').normalizeAlertSuggestion,
      reasoningEffort: 'none',
      maxTokens: 1200,
      // 后台批处理允许合理的模型延迟；15s 曾将正常可用的 Gemini 慢请求提前取消。
      timeout: 45000,
      temperature: 0.3,
    });
    const s = out && typeof out.suggestion === 'string' ? out.suggestion.trim() : '';
    return s.length >= 20 ? s : null;
  } catch (e) {
    return null;
  }
}

// 收件人（2026-10 主动能力 P0-1，业务负责人路由）：谁负责的业务发给谁——
// company → 公司级负责人（推送目标账号）；dept → 该部门经理（无则上卷公司级）；cps → CPS 负责人。
// 不再「管理员全收」：30 天实测 admin(1)/Iris 各 13 条 0 已读。口径见 businessOwnerService。
async function resolveRecipients(evt) {
  return require('./businessOwnerService').forecastAlertOwnerIds(evt);
}

/**
 * 按「规则 + 指标」合并发送（2026-09-03 审计 M1/M6）。
 *
 * 同一个指标的同一条规则会同时在 company 与 dept 两个 scope 上命中，
 * 事件表里两条都要留（它们是不同范围的审计事实），但通知不该发两遍：
 * 三个管理员 × 两个 scope = 一件事六条通知，实测 30 天 27 事件产出 86 条。
 *
 * 合并只对**管理员**做：他们本来就同时看得到公司与部门口径。
 * 部门经理仍然按原样只收自己部门那一条 —— 合并后的正文含公司级数字，
 * 不能因为「顺手合并」就把越权数据发过去。
 */
async function dispatchGroupedAlerts(events) {
  if (!events.length) return;
  const groups = new Map();
  for (const evt of events) {
    const key = `${evt.rule_code}|${evt.indicator}|${evt.metric}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(evt);
  }
  // 业务负责人路由（2026-10）：公司级负责人能看全部范围，收一条合并版；
  // 其余负责人（部门经理 / CPS 负责人）只收自己那条，内容不含公司口径。
  const owners = require('./businessOwnerService');
  const companySet = new Set(await owners.companyOwnerIds());
  const { Department } = require('../models');
  const deptNames = new Map((await Department.findAll({ attributes: ['id', 'name'], raw: true })).map((d) => [Number(d.id), d.name]));

  for (const [, list] of groups) {
    // 代表事件优先取 company：它的口径最全，正文里再列出涉及的部门
    const lead = list.find((e) => e.scope_type === 'company') || list[0];
    const others = list.filter((e) => e.id !== lead.id);
    try {
      const perEvent = [];
      for (const evt of list) perEvent.push([evt, await owners.forecastAlertOwnerIds(evt)]);
      const mergedTo = [...new Set(perEvent.flatMap(([, ids]) => ids.filter((id) => companySet.has(id))))];
      if (mergedTo.length) {
        await notifyEvent(lead, {
          userIds: mergedTo,
          // 范围名直接按 scope_type/scope_id 取，不从标题反解（规则名可改、可含分隔符）
          extraScopes: others.map((e) => (e.scope_type === 'dept' ? (deptNames.get(Number(e.scope_id)) || `部门${e.scope_id}`) : e.scope_type === 'cps' ? 'CPS' : '公司')).filter(Boolean),
        });
      }
      for (const [evt, ids] of perEvent) {
        const rest = ids.filter((id) => !companySet.has(id));
        if (rest.length) await notifyEvent(evt, { userIds: rest });
      }
    } catch (e) {
      console.error('[预测告警] 分组通知失败(已忽略):', e.message);
    }
  }
}

async function notifyEvent(evt, opts = {}) {
  try {
    const userIds = Array.isArray(opts.userIds) ? opts.userIds : await resolveRecipients(evt);
    if (!userIds.length) return;
    // 合并发送时把同规则同指标的其它范围列进正文，避免「只报了公司、部门那条无人知」
    const scopeSuffix = Array.isArray(opts.extraScopes) && opts.extraScopes.length
      ? `\n同时命中：${[...new Set(opts.extraScopes)].join('、')}`
      : '';
    const appUrl = (process.env.APP_PUBLIC_URL || '').replace(/\/+$/, '');
    // info 级（目前只有「历史数据修订」）保持 info：它是一条说明，不是告警，
    // 压成 warning 会让「本期不可比」和「业务在下滑」在收件箱里长得一样。
    const level = evt.level === 'critical' ? 'critical' : evt.level === 'info' ? 'info' : 'warning';
    const icon = level === 'critical' ? '🚨' : level === 'info' ? 'ℹ️' : '⚠️';
    const suggestion = evt.suggestion ? evt.suggestion.replace(/^建议[:：]\s*/, '') : '';
    // 实时告警只落站内：邮件/POPO/推送一律不单发，统一并入每日 09:40 的工作日报一次送达。
    // 此前每条告警都实时外发，一早 6 条告警 × 3 通道就是十几条打扰，业务方明确要求每人每天一封。
    await notificationService.notify(userIds, {
      type: 'forecast_alert',
      channels: ['inapp'],
      level,
      reason: 'threshold',
      // 同一范围（公司 / 某部门 / CPS）30 分钟内的多条预测告警合并成一条
      digestKey: `forecast_alert:${evt.scope_type}:${evt.scope_id}`,
      title: evt.title,
      body: `${evt.message}${scopeSuffix}`,
      link: '/forecast',
      data: { alert_id: evt.id, indicator: evt.indicator, scope_type: evt.scope_type, scope_id: evt.scope_id },
      collapseId: `fc_${evt.rule_code}_${evt.scope_type}_${evt.scope_id}_${evt.indicator}`,
      muteKey: `forecast:${evt.rule_code}:${evt.scope_type}:${evt.scope_id}:${evt.indicator}`,
      popo: {
        content: [
          `${icon} ${evt.title}`,
          '——————————————',
          evt.message,
          suggestion ? `💡 建议：${suggestion}` : '',
          appUrl ? `▶ 查看与确认：${appUrl}/forecast` : '▶ 登录系统预测页查看与确认',
        ].filter(Boolean).join('\n'),
      },
      email: {
        subject: `【增长系统·预测告警】${evt.title}`,
        html: require('./emailService').renderBasicEmail({
          title: evt.title,
          level,
          paragraphs: [evt.message, suggestion ? `💡 建议：${suggestion}` : ''].filter(Boolean),
          ctaUrl: appUrl ? `${appUrl}/forecast` : undefined,
          ctaText: '查看预测与确认告警',
        }),
      },
    });
  } catch (e) {
    console.error('[预测告警] 分发失败(已忽略):', e.message);
  }
}

/**
 * 评估某日（默认今天）的快照。快照需已生成（由 cron 先跑 takeDailySnapshots）。
 * 返回本次新建的事件数组。
 */
async function evaluateForDate(date) {
  const day = date || todayString();
  const compareDate = addDaysStr(day, -7);
  const rules = await ForecastAlertRule.findAll({ where: { enabled: true }, raw: true });
  if (!rules.length) return [];
  const snaps = await ForecastSnapshot.findAll({ where: { snapshot_date: day }, raw: true });
  if (!snaps.length) return [];

  const { Department } = require('../models');
  const depts = await Department.findAll({ attributes: ['id', 'name'], raw: true }).catch(() => []);
  const deptNameMap = new Map(depts.map((d) => [d.id, d.name]));

  // 同一 metric 按 level 从高到低排：高级别命中后同行跳过低级别（避免 <=40 与 <=60 双报）
  const byMetric = new Map();
  for (const r of rules) {
    if (!byMetric.has(r.metric)) byMetric.set(r.metric, []);
    byMetric.get(r.metric).push(r);
  }
  for (const list of byMetric.values()) {
    list.sort((a, b) => (LEVEL_RANK[b.level] ?? 0) - (LEVEL_RANK[a.level] ?? 0));
  }

  const events = [];
  // 本轮"条件仍成立"的 (scope, indicator, metric) 键：含被冷却期拦下、未新建事件的那些。
  // 自动关闭只能按条件是否仍成立判定；若只统计本轮新建事件，持续告急在 7 天冷却期内会被误关成"已恢复"。
  const firingKeys = new Set();
  // 本轮「无法评估」的 (scope|indicator|metric)：既不算命中，也不允许被当成已恢复
  const unevaluableKeys = new Set();
  for (const snap of snaps) {
    const isInverse = INVERSE_INDICATORS.includes(snap.indicator);
    // 7 日前同位快照（惰性加载，一个行最多查一次）
    let prev; let prevLoaded = false;
    const loadPrev = async () => {
      if (!prevLoaded) {
        // 模型版本换了：基准改用新版本首份快照；切换当天没有同版本基准 → 趋势类不评估
        const base = await findTrendBase({
          scope_type: snap.scope_type, scope_id: snap.scope_id, indicator: snap.indicator,
          compareDate, day, model_version: snap.model_version,
        });
        prev = base.prev;
        prevLoaded = true;
      }
      return prev;
    };
    const downReason = downgradeReason(snap, day);

    for (const [metric, metricRules] of byMetric) {
      // 反向指标：prob_year 已方向感知可用;下修/缺口扩大方向相反,跳过
      if (isInverse && TREND_METRICS.includes(metric)) continue;
      const needsPrev = TREND_COMPARE_METRICS.includes(metric) || metric === 'data_revision';
      const m = computeMetric(metric, snap, needsPrev ? await loadPrev() : null);
      if (!m) {
        // 「算不出来」不等于「条件消失了」。computeMetric 返回空的典型原因是
        // 跨 model_version 护栏（模型一 bump，趋势类 metric 连续 7 天全 null）
        // 或缺少对比快照——此时旧告警的状态无从判断，必须排除在自动关闭之外，
        // 否则每次模型迭代都会把一批还在告急的事件打成「已恢复」。
        unevaluableKeys.add(`${snap.scope_type}|${snap.scope_id}|${snap.indicator}|${metric}`);
        continue;
      }

      for (const rule of metricRules) {
        // scope 过滤：all 通吃；company/dept/cps 只作用于对应 scope_type
        if (rule.scope_type !== 'all' && rule.scope_type !== snap.scope_type) continue;
        if (!shouldTrigger(m.value, rule.operator, rule.threshold_value)) continue;
        firingKeys.add(`${snap.scope_type}|${snap.scope_id}|${snap.indicator}|${metric}`);

        try {
          // 冷却期去重（任意状态都算已告过）
          const since = new Date(Date.now() - Math.max(1, rule.cooldown_days || 7) * 86400000);
          const exists = await ForecastAlertEvent.findOne({
            where: {
              rule_code: rule.code, scope_type: snap.scope_type, scope_id: snap.scope_id,
              indicator: snap.indicator, created_at: { [Op.gte]: since },
            },
            attributes: ['id'], raw: true,
          });
          if (exists) break; // 冷却中：同 metric 的更低级别规则也不用再看

          const text = ruleMessage(rule, snap, m, deptNameMap);
          if (downReason) text.message = `${text.message}（${downReason}，告警已降级）`;
          const polished = await aiSuggestion(rule, snap, m, text.suggestion);
          const evt = await ForecastAlertEvent.create({
            rule_id: rule.id,
            rule_code: rule.code,
            level: downReason ? (LEVEL_DOWN[rule.level] || rule.level) : rule.level,
            snapshot_date: day,
            scope_type: snap.scope_type,
            scope_id: snap.scope_id,
            indicator: snap.indicator,
            metric,
            metric_value: Number(m.value.toFixed(4)),
            threshold_value: rule.threshold_value,
            title: `[${rule.name}] ${scopeLabel(snap, deptNameMap)} · ${snap.indicator}`,
            message: text.message,
            suggestion: polished || text.suggestion,
            status: 'open',
          });
          events.push(evt);
          // 不在这里逐条 notify：同一个指标会同时命中 company 与 dept 两个 scope，
          // 逐条发等于每个管理员为同一件事收两条（实测 27 事件 → 86 条通知）。
          // 改为循环结束后按「规则+指标」合并一次发（见下方 dispatchGroupedAlerts）。
        } catch (e) {
          console.error(`[预测告警] rule ${rule.code} on ${snap.indicator} 失败:`, e.message);
        }
        break; // 同 metric 高级别已命中，跳过低级别
      }
    }
  }
  if (events.length) {
    console.log(`[预测告警] ${day} 新建 ${events.length} 条告警`);
    await dispatchGroupedAlerts(events).catch((e) => console.error('[预测告警] 分组通知未捕获:', e?.message));
  }

  // 自动关闭：本轮已不再命中规则的旧告警予以 resolve。
  // 此前告警只增不减（实测全表 12 条全是 open、最早的两周前还挂着），
  // 导致同一问题在周报里反复堆叠、越积越多。
  try {
    // 只有"本轮真的评估过"的 scope 才有资格关它的旧告警：某个 scope 当日快照生成失败时，
    // 条件是否消失无从判断，宁可多挂一天也不能打出"已恢复"。
    const evaluatedScopes = new Set(snaps.map((s) => `${s.scope_type}|${s.scope_id}`));
    const stale = await ForecastAlertEvent.findAll({
      where: { status: 'open', snapshot_date: { [Op.lt]: day } },
      raw: true,
    });
    const toResolve = stale.filter((a) => {
      const key = `${a.scope_type}|${a.scope_id}|${a.indicator}|${a.metric}`;
      return evaluatedScopes.has(`${a.scope_type}|${a.scope_id}`)
        && !firingKeys.has(key)
        && !unevaluableKeys.has(key);   // 本轮这个 metric 压根算不出来，不能判它恢复
    });
    if (toResolve.length) {
      // 表里没有 resolved_at 列，updated_at 即关闭时间（模型 timestamps 自动维护）
      await ForecastAlertEvent.update(
        { status: 'resolved' },
        { where: { id: { [Op.in]: toResolve.map((a) => a.id) } } }
      );
      console.log(`[预测告警] ${day} 自动关闭 ${toResolve.length} 条已恢复/过期告警`);
    }
  } catch (e) {
    console.error('[预测告警] 自动关闭失败(不影响新建):', e.message);
  }
  return events;
}

module.exports = {
  ensureDefaultRules,
  evaluateForDate,
  DEFAULT_RULES,
  INVERSE_INDICATORS,
  _internal: { computeMetric, ruleMessage, resolveRecipients, dispatchGroupedAlerts, addDaysStr, detectDataRevision, TREND_COMPARE_METRICS, downgradeReason, hasHolidayBetween, QUARTER_ALERT_MIN_PROGRESS },
};
