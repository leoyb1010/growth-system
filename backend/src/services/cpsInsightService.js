/**
 * CPS 活系统一期 · AI 每日分析员（2026-11-06）
 * ------------------------------------------------------------------
 * 每天 09:00 的 runDailyCpsJob 第四段调用 runDailyInsights(date)：
 *   ① 取数（只读）：队列模型 / 日流速 / 哨兵 / 红线 / 近 30 天渠道与产品聚合 / 近 7 天情报 / 未关闭事项
 *   ② 规则候选：把能直接从模型算出来的问题与机会先列好，影响金额全部来自 cpsImpactCalculator
 *   ③ LLM 综合：选重点、写人话、给第一步；金额只能通过编号引用候选或情景，模型不写金额
 *   ④ 校验：zod 结构 → 逐条枚举/编号核对 → 数字落地（numberGrounding），对不上的条目整条丢弃
 *   ⑤ 落库：cps_insights（按指纹去重，同一件事刷新「已持续 N 天」）+ cps_daily_briefs（每日一条）
 *   ⑥ LLM 不可用/超时/全丢：降级为规则版简报（哨兵文本 + 计算器结果），简报上标明「AI 未生成」
 *
 * 写入边界：只写 cps_insights / cps_daily_briefs，以及 cps_actions.review_reminded_at（到期提醒去重）。
 * 业务表一律只读。删除本文件不影响任何既有能力（cron 里的第四段是独立 try/catch，require 失败也被兜住）。
 */
const crypto = require('crypto');
const { Op, fn, col } = require('sequelize');
const {
  CpsDailyMetric, CpsChannel, CpsProduct, CpsPayChannel, CpsIntelFeed, CpsComplaint,
  CpsInsight, CpsDailyBrief, CpsAction,
} = require('../models');
const calc = require('./cpsImpactCalculator');
const { factNumbers, groundNumber, contextNumbers, groundText } = require('../ai/utils/numberGrounding');
const { schemaFor } = require('../ai/utils/aiZodSchemas');

const TYPES = ['problem', 'opportunity', 'question'];
const PRIORITIES = ['P0', 'P1', 'P2'];
const PRIORITY_RANK = { P0: 0, P1: 1, P2: 2 };
const MAX_FREE_ITEMS = 4;               // LLM 在候选之外最多补几条
const CONTEXT_CHAR_BUDGET = 18000;      // ≈ 12k token 以内（中文 JSON 约 1.3–1.6 字符/token）
const BYPASS = 'cps_insights：内部每日经营分析（全局口径，仅内部角色可见）';
const LLM_TIMEOUT_MS = Math.max(10000, Number(process.env.CPS_INSIGHTS_LLM_TIMEOUT_MS || 120000));
const TASK_TYPE = 'cps_daily_analyst';

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const r1 = (v) => Math.round(Number(v) * 10) / 10;
const r2 = (v) => Math.round(Number(v) * 100) / 100;
const wan = (v) => (isNum(v) ? r1(Number(v) / 10000) : null);
const fmtWan = (v) => (isNum(v) ? `${wan(v).toLocaleString('zh-CN')} 万` : '—');
const fmtSignedWan = (v) => (isNum(v) ? `${Number(v) >= 0 ? '+' : '−'}${Math.abs(wan(v)).toLocaleString('zh-CN')} 万` : '—');

function dateMinus(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const normTitle = (s) => String(s || '').replace(/[\s\d.,，。:：%％()（）【】\-—]+/g, '').slice(0, 24);

/* ============================== ① 取数（只读） ============================== */

const SUM_KEYS = ['new_sign_count', 'renewal_count', 'new_terminate_count', 'new_refund_count', 'renewal_refund_count', 'actual_amount', 'spend_amount'];

async function sumBy(dim, from, to) {
  const rows = await CpsDailyMetric.findAll({
    where: { stat_date: { [Op.between]: [from, to] } },
    attributes: [dim, ...SUM_KEYS.map((k) => [fn('COALESCE', fn('SUM', col(k)), 0), k])],
    group: [dim],
    raw: true,
    systemBypass: BYPASS,
  });
  return rows.map((r) => ({ ...r, [dim]: Number(r[dim]), ...Object.fromEntries(SUM_KEYS.map((k) => [k, num(r[k])])) }));
}

async function dayTotals(from, to) {
  const rows = await CpsDailyMetric.findAll({
    where: { stat_date: { [Op.between]: [from, to] } },
    attributes: ['stat_date', ...SUM_KEYS.map((k) => [fn('COALESCE', fn('SUM', col(k)), 0), k])],
    group: ['stat_date'],
    raw: true,
    systemBypass: BYPASS,
  });
  return new Map(rows.map((r) => [String(r.stat_date).slice(0, 10), Object.fromEntries(SUM_KEYS.map((k) => [k, num(r[k])]))]));
}

/** 数据覆盖率：四类关键数据（支付通道 / 消耗 / 客诉 / 队列曲线）。0% 必须显示 0%，不能安静地不显示。 */
async function dataCoverage(date, cohort) {
  const from = dateMinus(date, 29);
  const [rows, spendRows, complaints] = await Promise.all([
    CpsDailyMetric.count({ where: { stat_date: { [Op.between]: [from, date] } }, systemBypass: BYPASS }),
    CpsDailyMetric.count({ where: { stat_date: { [Op.between]: [from, date] }, spend_amount: { [Op.ne]: null } }, systemBypass: BYPASS }),
    CpsComplaint.count({ where: { stat_date: { [Op.between]: [from, date] } } }),
  ]);
  const p = (cohort && cohort.params) || {};
  const pct = (a, b) => (b > 0 ? r1((a / b) * 100) : 0);
  return [
    { key: 'pay_channel', name: '支付通道归属', coverage_pct: isNum(p.pay_channel_coverage_pct) ? Number(p.pay_channel_coverage_pct) : null, detail: `${num(p.pay_channel_tagged_rows)}/${num(p.pay_channel_total_rows)} 行`, effect: '无法按通道拆风险，通道风控类事故无法提前识别' },
    { key: 'spend', name: '投放消耗', coverage_pct: pct(spendRows, rows), detail: `${spendRows}/${rows} 行（近 30 天）`, effect: '算不了获客成本、回本周期与渠道还能不能放量' },
    { key: 'complaints', name: '客诉台账', coverage_pct: complaints > 0 ? 100 : 0, detail: `${complaints} 行（近 30 天）`, effect: '红线倒计时空转' },
    { key: 'cohort_curve', name: '续费队列真实曲线', coverage_pct: num(p.cohort_table_rows) > 0 ? 100 : 0, detail: `${num(p.cohort_table_rows)} 行`, effect: '队列预测只能用几何近似 r^k' },
  ];
}

/**
 * 取齐分析员的全部输入。每一项各自兜底：取不到记进 notes，值为 null，不拿默认值冒充。
 * @param {string} date 数据日（cron 跑昨天）
 * @param {{ sentinelPromise?: Promise }} opts 与哨兵推送段共用同一次哨兵计算
 */
async function gatherInputs(date, opts = {}) {
  const notes = [];
  const safe = async (label, fnc) => {
    try { return await fnc(); } catch (e) { notes.push(`${label}：${e.message}`); return null; }
  };
  const cohortService = require('./cpsCohortForecastService');
  const forecastService = require('./cpsForecastService');
  const sentinelService = require('./cpsSentinelService');

  const [cohort, daily, sentinel, ch30, pr30, days, channels, products, payChannels, intel, actions] = await Promise.all([
    // allow_defaults:false —— 参数取不到就让它是 null，计算器会如实报「缺参数」
    safe('队列模型', () => cohortService.getCohortForecast({ as_of: date, horizon_months: 6, allow_defaults: false, include_by_channel: false })),
    safe('日流速模型', () => forecastService.getForecast({ as_of: date })),
    safe('哨兵', () => (opts.sentinelPromise || sentinelService.runSentinel(date, null))),
    safe('近 30 天渠道聚合', () => sumBy('channel_id', dateMinus(date, 29), date)),
    safe('近 30 天产品聚合', () => sumBy('product_id', dateMinus(date, 29), date)),
    safe('近 8 天日汇总', () => dayTotals(dateMinus(date, 7), date)),
    safe('渠道字典', () => CpsChannel.findAll({ attributes: ['id', 'name', 'status'], raw: true })),
    safe('产品字典', () => CpsProduct.findAll({ attributes: ['id', 'name'], raw: true })),
    safe('支付通道', () => CpsPayChannel.findAll({ attributes: ['id', 'name', 'our_share_rate', 'status'], raw: true })),
    safe('近 7 天情报', () => CpsIntelFeed.findAll({
      where: { [Op.or]: [{ happened_at: { [Op.between]: [dateMinus(date, 6), date] } }, { created_at: { [Op.gte]: new Date(`${dateMinus(date, 6)}T00:00:00Z`) } }] },
      order: [['happened_at', 'DESC']], limit: 15, raw: true,
    })),
    safe('未关闭事项', () => CpsAction.findAll({ where: { status: { [Op.in]: ['open', 'doing'] } }, order: [['id', 'DESC']], limit: 30, raw: true })),
  ]);
  const coverage = await safe('数据覆盖率', () => dataCoverage(date, cohort));
  return { date, cohort, daily, sentinel, ch30, pr30, days, channels, products, payChannels, intel, actions, coverage, notes };
}

/* ============================== KPI 条 ============================== */

function buildKpis(inputs) {
  const { date, days, daily } = inputs;
  if (!days) return null;
  const today = days.get(date) || null;
  const prev = [];
  for (let i = 1; i <= 7; i++) { const d = days.get(dateMinus(date, i)); if (d) prev.push(d); }
  const avg = (k) => (prev.length ? prev.reduce((s, d) => s + d[k], 0) / prev.length : null);
  const vsAvg = (k) => {
    const a = avg(k);
    return today && a ? r1(((today[k] - a) / a) * 100) : null;
  };
  const q = daily && !daily.insufficient_data ? (daily.horizons || []).find((h) => h.key === 'current_quarter') : null;
  return {
    date,
    has_today: !!today,
    actual_amount: today ? r2(today.actual_amount) : null,
    actual_amount_vs_7d_pct: vsAvg('actual_amount'),
    new_sign: today ? today.new_sign_count : null,
    new_sign_prev7_avg: avg('new_sign_count') == null ? null : r1(avg('new_sign_count')),   // 前 7 天（不含当日）日均，与 vs_7d 同一分母
    new_sign_vs_7d_pct: vsAvg('new_sign_count'),
    renewal: today ? today.renewal_count : null,
    terminate: today ? today.new_terminate_count : null,
    terminate_per_new_pct: today && today.new_sign_count > 0 ? r1((today.new_terminate_count / today.new_sign_count) * 100) : null,
    quarter: q ? {
      label: q.label,
      p50: q.baseline.p50, p25: q.baseline.p25, p75: q.baseline.p75,
      actual_to_date: q.actual_to_date,
      realized_pct: q.baseline.p50 > 0 ? r1((q.actual_to_date / q.baseline.p50) * 100) : null,
      confidence: q.confidence,
    } : null,
  };
}

/* ============================== ② 规则候选 ============================== */

function nameMaps(inputs) {
  return {
    ch: new Map((inputs.channels || []).map((c) => [Number(c.id), c.name])),
    pr: new Map((inputs.products || []).map((p) => [Number(p.id), p.name])),
    pay: new Map((inputs.payChannels || []).map((p) => [Number(p.id), p.name])),
  };
}

/** 单一支付通道配置了留成比例才算「测量值」；多个通道比例不一致时不挑一个冒充全局，退回默认值并注明 */
function measuredShareRate(payChannels) {
  const rates = [...new Set((payChannels || []).map((p) => p.our_share_rate).filter(isNum).map(Number))];
  return rates.length === 1 ? rates[0] : null;
}

/**
 * 规则候选：能直接从模型与哨兵得出的问题/机会。影响金额只来自计算器。
 * 返回 { candidates, scenarios }，scenarios 是给 LLM 引用的情景结果（S 编号）。
 */
function buildCandidates(inputs, baseline) {
  const { sentinel, cohort, ch30, coverage } = inputs;
  const names = nameMaps(inputs);
  const candidates = [];
  const scenarios = [];
  const target = baseline.rows.length ? baseline.rows[baseline.rows.length - 1].month : null;

  const addScenario = (label, scenario) => {
    let res;
    try { res = calc.runScenario(baseline, scenario); } catch (e) { return null; }
    if (!res.ok || !res.target) return null;
    const s = { ref: `S${scenarios.length + 1}`, label, scenario, target_month: res.target.month, base: res.target.base, value: res.target.scenario, delta: res.target.delta, basis: res.basis };
    scenarios.push(s);
    return s;
  };
  const add = (c) => { candidates.push({ ...c, ref: `C${candidates.length + 1}` }); };
  const impactOf = (s, sentence) => (s ? { amount: s.delta, month: s.target_month, basis: `${sentence}；${s.basis}` } : null);

  // —— 基线本身（给 LLM 一个锚点，也给作战室的情景小工具做默认值）——
  if (target) {
    const last = baseline.rows[baseline.rows.length - 1];
    scenarios.push({ ref: 'S0', label: '现状延续（模型基线）', scenario: { type: 'baseline' }, target_month: target, base: last.base_total, value: last.base_total, delta: 0, basis: `队列模型 P50（P25–P75 ${fmtWan(last.base_p25)}–${fmtWan(last.base_p75)}）` });
  }

  // —— 哨兵：持续偏离 / 突发异动（已按根因折叠）——
  // 再按「范围」归并：同一个产品的退款与解约一起涨是一件事（放量质量），不该在作战室里占两条；
  // 多个产品的新签同时归零往往是渠道断供的果，合成一条「N 个产品」，不逐个刷屏。
  const folded = sentinel ? require('./cpsSentinelService').splitReport(sentinel, null).folded : [];
  const byScope = new Map();
  const productNewSignDown = [];
  for (const a of folded.slice(0, 12)) {
    const isNewSign = a.metric === 'new_sign_count' || a.metric === 'new_sign_amount';
    const scopeId = a.channel_id ? { channel_id: a.channel_id } : a.product_id ? { product_id: a.product_id } : {};
    const scopeKey = a.channel_id ? `ch:${a.channel_id}` : a.product_id ? `pr:${a.product_id}` : 'all';
    if (a.kind === 'concentration') {
      add({
        key: `conc:${scopeKey}`, type: 'problem', priority: 'P1', ...scopeId,
        title: `${a.scope}份额 7 日内变化 ${a.shift_pp} 个百分点`,
        evidence: `近 ${a.window_days} 日有效金额份额 ${a.value}%，此前 28 日 ${a.baseline}%。`,
        impact: null, impact_note: '格局变化，不直接映射到收入情景',
        suggested_action: '核对是该渠道自身在变，还是别家在塌（看同期各渠道新签）',
      });
      continue;
    }
    // 哨兵折叠时金额那条当主、笔数并进 _peers；情景要的是「单/日」，所以取笔数那条
    const countRow = a.metric === 'new_sign_count' ? a : (a._peers || []).find((x) => x.metric === 'new_sign_count' && x.kind === a.kind);
    if (a.kind === 'persistent' && isNewSign && countRow && countRow.direction === 'down' && !a.product_id) {
      // 新签持续塌：可以量化 —— 恢复到常态（哨兵的长基线）后目标月能回补多少
      const s = addScenario(`${a.scope}恢复常态（${countRow.baseline} 单/日）`, { type: 'channel_restore', current_daily: countRow.value, normal_daily: countRow.baseline });
      // P0 看量级：回补 ≥ 50 万/月或 ≥ 基线 5% 才算「今天就要处理」，小渠道归零是 P1
      const big = s && (Math.abs(s.delta) >= 500000 || (s.base > 0 && Math.abs(s.delta) / s.base >= 0.05));
      add({
        key: `persist:new_sign:${scopeKey}`, type: 'problem', priority: s && !big ? 'P1' : 'P0', ...scopeId,
        title: `${a.scope}新签持续低于常态 ${countRow.persist_days} 天`,
        evidence: `新签自 ${countRow.since} 起持续低于常态（常态 ${countRow.baseline} 单/日 → 现 ${countRow.value}）。`,
        impact: impactOf(s, s ? `若恢复到常态，${s.target_month} 月实收 ${fmtSignedWan(s.delta)}（维持现状即每月少这么多）` : ''),
        impact_note: s ? null : '缺队列参数，无法量化',
        suggested_action: a.channel_id ? `联系${a.scope}确认新签中断原因与恢复时间表` : '逐渠道排查新签中断的原因',
      });
      continue;
    }
    if (!a.is_bad) continue;
    if (a.product_id && isNewSign && a.kind === 'persistent' && a.direction === 'down') { productNewSignDown.push(a); continue; }
    if (!byScope.has(scopeKey)) byScope.set(scopeKey, { scopeKey, scopeId, scope: a.scope, list: [] });
    byScope.get(scopeKey).list.push(a);
  }
  const sign = (v) => `${Number(v) > 0 ? '+' : ''}${v}`;
  const rankOf = (a) => {
    const pct = isNum(a.pct_change) ? Math.abs(Number(a.pct_change)) : 0;
    return a.kind === 'persistent' && pct >= 300 ? 0 : (a.kind === 'persistent' || pct >= 100 ? 1 : 2);
  };
  for (const g of byScope.values()) {
    const list = g.list.slice(0, 3);
    const persistent = list.find((x) => x.kind === 'persistent');
    const up = list.every((x) => x.direction === 'up');
    const quality = list.some((x) => /refund|terminate|complaint/.test(x.metric));
    add({
      key: `anomaly:${g.scopeKey}`, type: 'problem', priority: `P${Math.min(...list.map(rankOf))}`, ...g.scopeId,
      title: `${g.scope}${list.map((x) => x.metric_label).join('、')}异常${up ? '上升' : list.every((x) => x.direction === 'down') ? '下降' : '波动'}${persistent ? `（已持续 ${persistent.persist_days} 天）` : ''}`,
      evidence: list.map((x) => (x.kind === 'persistent'
        ? `自 ${x.since} 起${x.metric_label}现 ${x.value}（常态 ${x.baseline}，${sign(x.pct_change)}%）`
        : `${x.metric_label} ${x.value}（近 28 日中位 ${x.baseline}，${sign(x.pct_change)}%）`)).join('；') + '。',
      impact: null,
      impact_note: quality ? '质量指标，不直接映射到收入情景，未量化' : '突发波动，未做情景量化',
      suggested_action: quality ? '拉该范围的退款/解约明细（按渠道），核实放量质量' : '核实数据是否完整回传，再看是否需要找渠道',
    });
  }
  if (productNewSignDown.length) {
    const top = [...productNewSignDown].sort((x, y) => num(y.baseline) - num(x.baseline)).slice(0, 3);
    add({
      key: 'persist:new_sign:products', type: 'problem', priority: 'P1',
      title: `${productNewSignDown.length} 个产品新签持续低于常态`,
      evidence: `${top.map((x) => `${x.scope}自 ${x.since} 起${x.metric_label}现 ${x.value}（常态 ${x.baseline}）`).join('；')}${productNewSignDown.length > 3 ? ' 等' : ''}。`,
      impact: null, impact_note: '多为渠道断供的果，量化见对应渠道的恢复情景',
      suggested_action: '对照渠道断供名单，确认是渠道停量还是产品下线',
    });
  }

  // —— 断供 ——
  for (const s of (sentinel && sentinel.stale_channels) || []) {
    add({
      key: `stale:ch:${s.channel_id}`, type: 'problem', priority: 'P1', channel_id: s.channel_id,
      title: `${s.channel} ${s.days} 天没有回传`, evidence: `最后回传日 ${s.last_date}。`,
      impact: null, impact_note: '断供期间的真实量未知', suggested_action: `联系${s.channel}确认是停量还是停传`,
    });
  }

  // —— 红线 ——
  for (const c of ((sentinel && sentinel.redline && sentinel.redline.channels) || [])) {
    if (c.status !== 'over' && c.status !== 'near') continue;
    add({
      key: `redline:pay:${c.pay_channel_id}`, type: 'problem', priority: c.status === 'over' ? 'P0' : 'P1', pay_channel_id: c.pay_channel_id,
      title: `${c.pay_channel}客诉率${c.status === 'over' ? '已触红线' : '临近红线'}`,
      evidence: `滚动客诉率 ${c.rolling_rate_bp}‱，红线 ${c.redline_bp}‱。`,
      impact: null, impact_note: '红线后果取决于通道处置，未量化', suggested_action: '按通道触线处置方案准备对冲，并找出主要客诉来源',
    });
  }

  // —— 队列断档 ——
  const gap = cohort && cohort.cohort_gap;
  if (gap && gap.impacts && gap.impacts.length) {
    const first = gap.impacts[0];
    add({
      key: `cohort_gap:${gap.anchor_month}`, type: 'problem', priority: gap.level === 'critical' ? 'P0' : 'P1',
      title: `${gap.anchor_month} 新签断档（−${gap.drop_pct}%），续费缺口滞后显形`,
      evidence: `本月排退后新签 ${gap.current_cohort}，前 3 月均值 ${gap.baseline_cohort}。`,
      impact: { amount: -Math.abs(first.lost_gmv), month: first.month, basis: `队列断档反事实：${first.month} 续费比不断档少 ${fmtWan(first.lost_gmv)}（月留存 ${gap.retention}、续费 ARPU ${gap.arpu_ren}）` },
      suggested_action: '本月还能签回多少，比本月收了多少更要紧：先排出可恢复的渠道与产品',
    });
  }

  // —— 新签集中度（近 30 天新签份额，与哨兵的「份额漂移」互补：这里看绝对集中）——
  const totalNew = (ch30 || []).reduce((s, r) => s + r.new_sign_count, 0);
  if (totalNew > 0) {
    const sorted = [...ch30].sort((a, b) => b.new_sign_count - a.new_sign_count);
    const top = sorted[0];
    const share = r1((top.new_sign_count / totalNew) * 100);
    if (share >= 70) {
      add({
        key: `concentration_abs:ch:${top.channel_id}`, type: 'problem', priority: 'P1', channel_id: top.channel_id,
        title: `近 30 天新签 ${share}% 押在${names.ch.get(top.channel_id) || `渠道#${top.channel_id}`}`,
        evidence: `近 30 天新签 ${totalNew}：${sorted.slice(0, 4).map((r) => `${names.ch.get(r.channel_id) || `渠道#${r.channel_id}`} ${r.new_sign_count}`).join(' / ')}。`,
        impact: null, impact_note: '单一渠道一旦遇到通道风控，新签会再次归零（可在情景小工具里看冲击）',
        suggested_action: '给第二梯队渠道补齐支付通道与消耗数据，评估能否加量对冲',
      });
    }
  }

  // —— 新签动能：近 7 日 vs 模型补齐用的近 14 日 ——
  const p = (cohort && cohort.params) || {};
  if (isNum(p.newsign_daily_tail7) && isNum(p.newsign_daily_tail14) && Number(p.newsign_daily_tail14) > 0) {
    const t7 = Number(p.newsign_daily_tail7);
    const t14 = Number(p.newsign_daily_tail14);
    const ratio = t7 / t14;
    if (ratio >= 1.15 || ratio <= 0.85) {
      const up = ratio >= 1.15;
      const s = addScenario(`日均新签维持近 7 日水平 ${r1(t7)}`, { type: 'total_daily', daily: r1(t7) });
      add({
        key: `momentum:${up ? 'up' : 'down'}`, type: up ? 'opportunity' : 'problem', priority: 'P1',
        title: up ? '把近 7 日的放量稳住' : '新签动能走弱',
        evidence: `近 7 日新签日均 ${r1(t7)}，近 14 日 ${r1(t14)}。`,
        impact: impactOf(s, s ? `若维持近 7 日水平，${s.target_month} 月实收 ${fmtWan(s.value)}（基线 ${fmtWan(s.base)}）` : ''),
        impact_note: s ? null : '缺队列参数，无法量化',
        suggested_action: up ? '先核实放量产品的退款与解约，质量过关再锁定量' : '排查是哪个渠道/产品在掉，必要时提前沟通恢复计划',
      });
    }
  }

  // —— 通道风控压力测试（固定情景，量级来自 2026-08 实测 −93%）——
  if (target) addScenario('通道风控重演（新签 ×0.07）', { type: 'global_factor', factor: 0.07 });

  // —— 单位经济 ——
  const ue = calc.unitEconomics({ keep: p.keep, retention: p.retention, arpu_new: p.arpu_new, arpu_ren: p.arpu_ren, after_sale_rate: p.after_sale_rate }, { our_share_rate: measuredShareRate(inputs.payChannels) });
  if (ue.ok) {
    add({
      key: 'unit_economics', type: 'opportunity', priority: 'P2',
      title: '单位经济：每个新签的生命周期价值',
      // 分成比例与双方单客值属成本底牌（canSeeCpsSensitive），不进洞察正文与 LLM 上下文；作战室的单位经济卡按权限另给
      // 口径：LTV 是我方与渠道共享的总收入，渠道能花的获客成本 = LTV × 渠道分成比例，不是 LTV 本身
      evidence: `每个新签生命周期毛额约 ¥${ue.ltv_gross}${ue.ltv_net != null ? `，扣售后约 ¥${ue.ltv_net}` : '（售后率缺失，净值未算）'}；续费期数约 ${ue.renewal_periods} 期。这是双方共享的总收入，渠道可承受的获客成本 = LTV × 渠道分成比例。`,
      impact: null, impact_note: '单客价值，不是月度增量；不等于任何一方的出价上限',
      suggested_action: '录入投放消耗后，按「LTV × 渠道分成比例」逐渠道核对获客成本是否还有空间，不要把 LTV 直接当出价上限',
      locked_text: true,
    });
  }

  // —— 数据缺口 ——
  const zero = (coverage || []).filter((c) => c.coverage_pct === 0);
  if (zero.length) {
    add({
      key: 'data_gaps', type: 'problem', priority: 'P1',
      title: `${zero.length} 类关键数据 0% 覆盖`,
      evidence: zero.map((c) => `${c.name} ${c.detail}`).join(' · ') + '。',
      impact: null, impact_note: zero.map((c) => c.effect).join('；'),
      suggested_action: '先补支付通道归属（渠道日报必填），再导入对账单补消耗与队列曲线',
    });
  }

  // —— 情报：生效倒计时 + 近 7 天高影响情报 ——
  for (const it of ((sentinel && sentinel.upcoming_intel) || [])) {
    add({
      key: `intel_countdown:${it.id}`, type: 'question', priority: it.impact_level === 'high' ? 'P1' : 'P2',
      channel_id: it.channel_id || null, pay_channel_id: it.pay_channel_id || null,
      title: `情报「${String(it.title).slice(0, 40)}」${it.days_left} 天后生效`,
      evidence: `${it.type_label}，生效日 ${it.effective_date}。`,
      impact: null, impact_note: '情报→情景映射在二期上线，目前请手动在情景小工具里估冲击',
      suggested_action: '确认是否需要提前换通道、改配比或备量',
    });
  }
  for (const it of (inputs.intel || []).filter((x) => x.impact_level === 'high').slice(0, 3)) {
    add({
      key: `intel_recent:${it.id}`, type: 'question', priority: 'P2',
      channel_id: it.channel_id || null, pay_channel_id: it.pay_channel_id || null,
      title: `核实高影响情报：${String(it.title).slice(0, 40)}`,
      evidence: `录入于 ${String(it.happened_at).slice(0, 10)}。`,
      impact: null, impact_note: '情报只作材料，未自动生成情景',
      suggested_action: '找信息源确认真实性与量级，必要时转成事项',
    });
  }

  return { candidates, scenarios, unit_economics: ue };
}

/* ============================== ③ LLM 上下文（≤ 12k token） ============================== */

function compactAnomaly(a) {
  return { scope: a.scope, metric: a.metric_label, kind: a.kind || 'spike', value: a.value, baseline: a.baseline, pct_change: a.pct_change, persist_days: a.persist_days, since: a.since, direction: a.direction };
}

function buildLlmContext(inputs, kpis, built) {
  const { cohort, daily, sentinel, ch30, pr30, intel, actions, coverage } = inputs;
  const names = nameMaps(inputs);
  const p = (cohort && cohort.params) || {};
  const totalNew30 = (ch30 || []).reduce((s, r) => s + r.new_sign_count, 0);
  const ctx = {
    date: inputs.date,
    kpi: kpis,
    cohort_model: cohort && !cohort.insufficient_data ? {
      params: { keep: p.keep, retention: p.retention, arpu_new: p.arpu_new, arpu_ren: p.arpu_ren, after_sale_rate: p.after_sale_rate, source: p.source, defaults_applied: p.defaults_applied, retention_source: p.retention_source, lifetime_months: p.lifetime_months },
      newsign_daily_tail7: p.newsign_daily_tail7, newsign_daily_tail14: p.newsign_daily_tail14,
      monthly: (cohort.monthly || []).filter((m) => !m.is_actual).map((m) => ({ month: m.month, p25: m.p25, p50: m.total_gmv, p75: m.p75, p50_wan: wan(m.total_gmv), new_sign: m.new_sign_count, renewal_units: m.renewal_count })),
      recent_actual: (cohort.monthly || []).filter((m) => m.is_actual).slice(-3).map((m) => ({ month: m.month, total: m.total_gmv, total_wan: wan(m.total_gmv) })),
    } : { missing: cohort ? cohort.reason || '数据不足' : '取数失败' },
    daily_model: daily && !daily.insufficient_data ? (daily.horizons || []).map((h) => ({ label: h.label, p25: h.baseline.p25, p50: h.baseline.p50, p75: h.baseline.p75, p50_wan: wan(h.baseline.p50), actual_to_date: h.actual_to_date, confidence: h.confidence })) : null,
    sentinel: sentinel ? {
      anomalies: require('./cpsSentinelService').splitReport(sentinel, null).folded.slice(0, 10).map(compactAnomaly),
      stale_channels: sentinel.stale_channels, no_data: sentinel.no_data,
      redline: sentinel.redline ? sentinel.redline.summary || null : null,
    } : null,
    channels_30d: (ch30 || []).sort((a, b) => b.actual_amount - a.actual_amount).slice(0, 10).map((r) => ({
      channel_id: r.channel_id, name: names.ch.get(r.channel_id) || `渠道#${r.channel_id}`, new_sign: r.new_sign_count, renewal: r.renewal_count,
      terminate: r.new_terminate_count, actual_wan: wan(r.actual_amount), new_share_pct: totalNew30 > 0 ? r1((r.new_sign_count / totalNew30) * 100) : null,
    })),
    products_30d: (pr30 || []).sort((a, b) => b.actual_amount - a.actual_amount).slice(0, 12).map((r) => ({
      product_id: r.product_id, name: names.pr.get(r.product_id) || `产品#${r.product_id}`, new_sign: r.new_sign_count, renewal: r.renewal_count,
      terminate: r.new_terminate_count, refund: r.new_refund_count, actual_wan: wan(r.actual_amount),
    })),
    intel_7d: (intel || []).slice(0, 10).map((x) => ({ id: x.id, type: x.intel_type, title: x.title, impact: x.impact_level, happened_at: x.happened_at, effective_date: x.effective_date, content: String(x.content || '').slice(0, 160) })),
    open_actions: (actions || []).slice(0, 15).map((x) => ({ id: x.id, title: x.title, status: x.status, owner: x.owner_name, review_date: x.review_date, expected_impact_wan: wan(x.expected_impact) })),
    unit_economics: built.unit_economics && built.unit_economics.ok
      ? { ltv_gross: built.unit_economics.ltv_gross, ltv_net: built.unit_economics.ltv_net, renewal_periods: built.unit_economics.renewal_periods, after_sale_source: built.unit_economics.after_sale_source }
      : null,
    data_gaps: (coverage || []).map((c) => ({ name: c.name, coverage_pct: c.coverage_pct, effect: c.effect })),
    scenarios: built.scenarios.map((s) => ({ ref: s.ref, label: s.label, target_month: s.target_month, base: s.base, value: s.value, delta: s.delta, value_wan: wan(s.value), delta_wan: wan(s.delta) })),
    candidates: built.candidates.map((c) => ({ ref: c.ref, type: c.type, priority: c.priority, title: c.title, evidence: c.evidence, impact_wan: c.impact ? wan(c.impact.amount) : null, impact_month: c.impact ? c.impact.month : null, channel_id: c.channel_id || null, product_id: c.product_id || null, pay_channel_id: c.pay_channel_id || null })),
    input_notes: inputs.notes,
  };
  return budgetContext(ctx);
}

/** 超预算时按「信息价值低 → 高」依次收缩，绝不截断候选与情景（金额全靠它们引用） */
function budgetContext(ctx, budget = CONTEXT_CHAR_BUDGET) {
  const size = () => JSON.stringify(ctx).length;
  const shrink = [
    () => { ctx.intel_7d = (ctx.intel_7d || []).map((x) => ({ ...x, content: String(x.content || '').slice(0, 60) })); },
    () => { ctx.products_30d = (ctx.products_30d || []).slice(0, 6); },
    () => { ctx.open_actions = (ctx.open_actions || []).slice(0, 6); },
    () => { if (ctx.sentinel) ctx.sentinel.anomalies = (ctx.sentinel.anomalies || []).slice(0, 5); },
    () => { ctx.intel_7d = (ctx.intel_7d || []).slice(0, 4); },
    () => { ctx.channels_30d = (ctx.channels_30d || []).slice(0, 5); },
    () => { if (ctx.cohort_model && ctx.cohort_model.monthly) ctx.cohort_model.monthly = ctx.cohort_model.monthly.map(({ month, p50, p50_wan }) => ({ month, p50, p50_wan })); },
  ];
  for (const step of shrink) { if (size() <= budget) break; step(); }
  ctx._chars = size();
  return ctx;
}

/* ============================== ④ 校验 ============================== */

const TEXT_FIELDS = ['title', 'evidence', 'suggested_action'];
// LTV 与「出价 / 获客成本上限 / 保护线」同句出现 = 把双方共享的总收入当成一方可花的成本
const LTV_AS_CAP_RE = /(LTV|生命周期)[^。；;\n]{0,30}(出价|获客成本上限|成本上限|保护线)|(出价|获客成本上限|成本上限|保护线)[^。；;\n]{0,30}(LTV|生命周期)/i;
const nullableId = (v, allowed) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && allowed.has(n) ? n : null;
};

/**
 * 逐条校验 LLM 条目。不合格的整条丢弃（不是删句子）——条目要进台账，半截证据比没有更糟。
 * @returns {{ items, dropped: Array<{reason, title}> }}
 */
function validateItems(rawItems, { contextText, candidatesByRef, scenariosByRef, ids }) {
  const ctxNums = contextNumbers(contextText);
  const items = [];
  const dropped = [];
  const usedCandidates = new Set();
  let free = 0;
  for (const raw of Array.isArray(rawItems) ? rawItems : []) {
    const title = String((raw && raw.title) || '').trim();
    const drop = (reason) => dropped.push({ reason, title: title.slice(0, 60) });
    if (!raw || typeof raw !== 'object') { drop('不是对象'); continue; }
    if (!TYPES.includes(raw.type)) { drop(`type 不合法：${raw.type}`); continue; }
    if (!PRIORITIES.includes(raw.priority)) { drop(`priority 不合法：${raw.priority}`); continue; }
    if (title.length < 2) { drop('标题为空'); continue; }
    const candRef = raw.candidate_ref ? String(raw.candidate_ref).trim() : null;
    const impRef = raw.impact_ref ? String(raw.impact_ref).trim() : null;
    if (candRef && !candidatesByRef.has(candRef)) { drop(`candidate_ref 不存在：${candRef}`); continue; }
    if (impRef && !scenariosByRef.has(impRef)) { drop(`impact_ref 不存在：${impRef}`); continue; }
    if (candRef && usedCandidates.has(candRef)) { drop(`重复引用 ${candRef}`); continue; }
    const bad = [];
    for (const f of TEXT_FIELDS) {
      for (const n of factNumbers(raw[f] || '')) if (!groundNumber(n, ctxNums)) bad.push(n.raw);
    }
    if (bad.length) { drop(`数字对不上：${[...new Set(bad)].slice(0, 4).join('、')}`); continue; }
    const locked = !!(candRef && candidatesByRef.get(candRef).locked_text);
    if (!locked && LTV_AS_CAP_RE.test(TEXT_FIELDS.map((f) => raw[f] || '').join(' '))) { drop('把 LTV 当作出价/获客成本上限（口径错误）'); continue; }
    if (!candRef) {
      if (free >= MAX_FREE_ITEMS) { drop('超出补充条目上限'); continue; }
      free += 1;
    } else usedCandidates.add(candRef);

    const cand = candRef ? candidatesByRef.get(candRef) : null;
    // 金额：候选的 > 引用情景的 > 无。模型自己写在 JSON 里的任何金额字段一律忽略。
    let impact = cand && cand.impact ? cand.impact : null;
    if (!impact && impRef) {
      const s = scenariosByRef.get(impRef);
      if (s && s.ref !== 'S0') impact = { amount: s.delta, month: s.target_month, basis: `情景「${s.label}」：${s.target_month} 月实收 ${fmtWan(s.value)}，较基线 ${fmtSignedWan(s.delta)}；${s.basis}` };
    }
    items.push({
      type: raw.type,
      priority: raw.priority,
      // locked_text 的候选（单位经济）口径敏感：沿用规则文案，不让模型改写成「LTV 即出价上限」
      title: cand && cand.locked_text ? cand.title : title.slice(0, 255),
      evidence: cand && cand.locked_text ? cand.evidence : (raw.evidence ? String(raw.evidence).slice(0, 2000) : (cand ? cand.evidence : null)),
      suggested_action: cand && cand.locked_text ? cand.suggested_action : (raw.suggested_action ? String(raw.suggested_action).slice(0, 1000) : (cand ? cand.suggested_action : null)),
      channel_id: cand ? cand.channel_id || null : nullableId(raw.channel_id, ids.ch),
      product_id: cand ? cand.product_id || null : nullableId(raw.product_id, ids.pr),
      pay_channel_id: cand ? cand.pay_channel_id || null : nullableId(raw.pay_channel_id, ids.pay),
      impact,
      impact_note: cand ? cand.impact_note || null : null,
      key: cand ? cand.key : null,
      source: 'ai',
      refs: { candidate: candRef, scenario: impRef },
    });
  }
  return { items, dropped };
}

/** 简报字段：逐句落地，整段都对不上就置空（由规则版补位），绝不留「（未核实）」进早报 */
function groundBrief(brief, contextText) {
  const ctxNums = contextNumbers(contextText);
  const out = {};
  let removed = 0;
  for (const k of ['headline', 'summary', 'today_focus', 'blind_spots']) {
    const v = brief && brief[k] ? String(brief[k]).trim() : '';
    if (!v) { out[k] = null; continue; }
    if (LTV_AS_CAP_RE.test(v)) { out[k] = null; removed += 1; continue; }
    const g = groundText(v, ctxNums);
    removed += g.removed + g.flagged;
    out[k] = g.flagged ? null : g.text;
  }
  return { brief: out, removed };
}

/* ============================== 合并 / 指纹 ============================== */

function scopeKeyOf(it) {
  return it.channel_id ? `ch:${it.channel_id}` : it.product_id ? `pr:${it.product_id}` : it.pay_channel_id ? `pay:${it.pay_channel_id}` : 'all';
}

function fingerprintOf(it) {
  // 候选有稳定 key（规则维度），LLM 补充条目按「类型 + 范围 + 标题主干」—— 去掉数字，让「持续 12 天/13 天」算同一件事
  const topic = it.key || `free:${scopeKeyOf(it)}:${normTitle(it.title)}`;
  return { fingerprint: sha(`${it.type}|${topic}`).slice(0, 64), topic_key: topic.slice(0, 120) };
}

function candidateToItem(c) {
  return {
    type: c.type, priority: c.priority, title: c.title, evidence: c.evidence, suggested_action: c.suggested_action,
    channel_id: c.channel_id || null, product_id: c.product_id || null, pay_channel_id: c.pay_channel_id || null,
    impact: c.impact || null, impact_note: c.impact_note || null, key: c.key, source: 'rule', refs: { candidate: c.ref, scenario: null },
  };
}

/** LLM 条目 + LLM 没引用到的规则候选（规则是确定性的，不能因为模型漏写就让 P0 消失） */
function mergeItems(aiItems, candidates) {
  const used = new Set(aiItems.map((i) => i.refs && i.refs.candidate).filter(Boolean));
  const rest = candidates.filter((c) => !used.has(c.ref)).map(candidateToItem);
  const all = [...aiItems, ...rest];
  const seen = new Set();
  const out = [];
  for (const it of all) {
    const fp = fingerprintOf(it);
    if (seen.has(fp.fingerprint)) continue;
    seen.add(fp.fingerprint);
    out.push({ ...it, ...fp });
  }
  return out.sort((a, b) => (PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority])
    || (Math.abs(num(b.impact && b.impact.amount)) - Math.abs(num(a.impact && a.impact.amount))));
}

/* ============================== 规则版简报 ============================== */

function ruleBrief(inputs, items, built, reason) {
  const p0 = items.filter((i) => i.priority === 'P0');
  const s0 = built.scenarios.find((s) => s.ref === 'S0');
  const lines = [];
  // 原因放在简报标签的悬停提示里（ai_error），正文只留一句，不把报错原文堆进简报
  lines.push('AI 未生成，以下为规则版（哨兵 + 计算器结果）。');
  if (s0) lines.push(`模型基线：${s0.target_month} 月实收 ${fmtWan(s0.value)}（${s0.basis}）。`);
  for (const it of items.filter((i) => i.impact && isNum(i.impact.amount)).slice(0, 3)) {
    lines.push(`· ${it.title}：${it.impact.basis.split('；')[0]}。`);
  }
  // 数据缺口由 blind_spots 单独成段，正文不再重复
  const zero = (inputs.coverage || []).filter((c) => c.coverage_pct === 0);
  // 哨兵逐条明细不再整段塞进简报（作战室会变成文字墙）：它有自己的页签，早报里也已有完整哨兵正文
  if (inputs.sentinel && (inputs.sentinel.anomalies || []).some((a) => a.is_bad)) {
    lines.push(`异动明细 ${(inputs.sentinel.anomalies || []).filter((a) => a.is_bad).length} 条，见「投流研究 · 异动哨兵」。`);
  }
  return {
    headline: p0.length ? `${p0.length} 项 P0：${p0[0].title}`.slice(0, 120) : '今日无 P0 问题',
    summary: lines.join('\n'),
    today_focus: p0.slice(0, 2).map((i) => i.title).join('；') || null,
    blind_spots: zero.length ? `${zero.map((c) => `${c.name}（${c.effect}）`).join('；')}` : null,
  };
}

function briefBody(b) {
  return [b.summary, b.today_focus ? `最该今天处理的：${b.today_focus}` : null, b.blind_spots ? `系统看不见的：${b.blind_spots}` : null]
    .filter(Boolean).join('\n');
}

/** POPO 早报附在哨兵推送后面的那一段（合并成一条，沿用哨兵的 collapseId） */
function formatPopoAppendix(brief, items) {
  const p0 = items.filter((i) => i.priority === 'P0' && i.status !== 'dismissed').slice(0, 5);
  const lines = ['', '—— 今日简报 ——'];
  if (brief.mode === 'rule') lines.push('（AI 未生成，规则版）');
  if (brief.headline) lines.push(brief.headline);
  if (brief.mode === 'ai' && brief.summary) lines.push(brief.summary);
  if (p0.length) {
    lines.push('', 'P0 事项：');
    for (const it of p0) {
      const amt = isNum(it.impact_amount) ? `（${fmtSignedWan(it.impact_amount)}${it.impact_month ? `，${it.impact_month}` : ''}）` : '';
      lines.push(`· ${it.title}${amt}`);
    }
  }
  lines.push('详见作战室：/cps?tab=warroom');
  return lines.join('\n');
}

/* ============================== ⑤ 落库 ============================== */

async function upsertInsights(date, items) {
  const saved = [];
  let created = 0;
  let refreshed = 0;
  for (const it of items) {
    const payload = {
      insight_type: it.type, priority: it.priority, title: it.title.slice(0, 255),
      evidence: it.evidence || null, suggested_action: it.suggested_action || null,
      impact_amount: it.impact && isNum(it.impact.amount) ? r2(it.impact.amount) : null,
      impact_basis: it.impact ? it.impact.basis : (it.impact_note ? `未量化：${it.impact_note}` : null),
      impact_month: it.impact ? it.impact.month || null : null,
      channel_id: it.channel_id || null, product_id: it.product_id || null, pay_channel_id: it.pay_channel_id || null,
      topic_key: it.topic_key, source: it.source, refs_json: JSON.stringify(it.refs || {}),
    };
    // eslint-disable-next-line no-await-in-loop
    const existing = await CpsInsight.findOne({ where: { fingerprint: it.fingerprint } });
    if (existing) {
      const newer = String(existing.last_seen_date) < date;
      const patch = { ...payload, last_seen_date: newer ? date : existing.last_seen_date };
      if (newer) patch.seen_days = num(existing.seen_days) + 1;
      // 已解决的又出现了 = 没解决，重新打开；被人工忽略的保持忽略（只刷新最近出现日）
      if (existing.status === 'resolved') patch.status = 'open';
      // eslint-disable-next-line no-await-in-loop
      await existing.update(patch);
      refreshed += 1;
      saved.push(existing.toJSON());
    } else {
      // eslint-disable-next-line no-await-in-loop
      const row = await CpsInsight.create({ ...payload, fingerprint: it.fingerprint, insight_date: date, last_seen_date: date, seen_days: 1, status: 'open' });
      created += 1;
      saved.push(row.toJSON());
    }
  }
  return { saved, created, refreshed };
}

/** 复盘日到了的事项：写一条「到期待复盘」提醒（以 question 洞察的形式进作战室），每个事项只提醒一次 */
async function remindDueReviews(date) {
  const due = await CpsAction.findAll({
    where: { status: { [Op.in]: ['open', 'doing'] }, review_date: { [Op.lte]: date }, review_reminded_at: null },
    limit: 50,
  });
  const out = [];
  for (const a of due) {
    if (a.review_conclusion) continue;
    const it = {
      type: 'question', priority: 'P1', title: `到期待复盘：${String(a.title).slice(0, 200)}`,
      evidence: `复盘日 ${a.review_date}${a.owner_name ? `，负责人 ${a.owner_name}` : ''}${a.expected_impact != null ? `，预期影响 ${fmtSignedWan(a.expected_impact)}` : ''}。`,
      suggested_action: '对照预期写复盘结论（实际影响、是否继续）；自动复盘在三期上线',
      key: `action_review:${a.id}`, source: 'action_review', refs: { action_id: a.id },
    };
    Object.assign(it, fingerprintOf(it));
    // eslint-disable-next-line no-await-in-loop
    const r = await upsertInsights(date, [it]);
    // eslint-disable-next-line no-await-in-loop
    await a.update({ review_reminded_at: new Date() });
    out.push(r.saved[0]);
  }
  return out;
}

/* ============================== 主入口 ============================== */

function withTimeout(promise, ms, label) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, reject) => { t = setTimeout(() => reject(new Error(`${label}超时（${ms}ms）`)), ms); }),
  ]).finally(() => clearTimeout(t));
}

async function callAnalyst(ctx) {
  const llm = require('../ai/services/aiLLMProvider');
  const { DAILY_ANALYST_SYSTEM, buildDailyAnalystPrompt } = require('../ai/services/cpsAiPromptBuilder');
  if (!llm.isAvailable()) throw new Error('LLM 未配置或暂不可用');
  const userPrompt = buildDailyAnalystPrompt(ctx);
  const out = await withTimeout(llm.chatJSON({
    systemPrompt: DAILY_ANALYST_SYSTEM,
    userPrompt,
    taskType: TASK_TYPE,
    schema: schemaFor(TASK_TYPE),
    fallback: null,
    maxTokens: 3500,
    timeout: Math.min(LLM_TIMEOUT_MS, 90000),
    responseFormat: false,
    reasoningEffort: 'none',
  }), LLM_TIMEOUT_MS, 'AI 分析员');
  if (!out) throw new Error('AI 输出未通过结构校验（已修复一次仍不合格）');
  return { out, userPrompt };
}

/**
 * 跑一次每日分析并落库。
 * @param {string} date 数据日
 * @param {{ sentinelPromise?: Promise, analyst?: Function }} opts analyst 仅供测试替换 LLM
 * @returns {{ date, mode, brief, items, created, refreshed, dropped, reminders, popo_appendix, ai_error, context_chars }}
 */
async function runDailyInsights(date, opts = {}) {
  const inputs = await gatherInputs(date, opts);
  const kpis = buildKpis(inputs);
  const baseline = calc.baselineFromCohort(inputs.cohort);
  const built = buildCandidates(inputs, baseline);
  const ctx = buildLlmContext(inputs, kpis, built);
  const contextText = JSON.stringify(ctx);

  let mode = 'ai';
  let aiError = null;
  let aiItems = [];
  let dropped = [];
  let brief = null;
  try {
    const { out } = await (opts.analyst ? opts.analyst(ctx) : callAnalyst(ctx));
    const names = nameMaps(inputs);
    const v = validateItems(out.items, {
      contextText,
      candidatesByRef: new Map(built.candidates.map((c) => [c.ref, c])),
      scenariosByRef: new Map(built.scenarios.map((s) => [s.ref, s])),
      ids: { ch: new Set(names.ch.keys()), pr: new Set(names.pr.keys()), pay: new Set(names.pay.keys()) },
    });
    aiItems = v.items;
    dropped = v.dropped;
    const g = groundBrief(out.brief, contextText);
    if (!g.brief.headline) throw new Error('简报标题未通过数字核对');
    brief = g.brief;
  } catch (e) {
    mode = 'rule';
    aiError = e.message;
    aiItems = [];
  }

  const items = mergeItems(aiItems, built.candidates);
  if (mode === 'rule') brief = ruleBrief(inputs, items, built, aiError);

  const { saved, created, refreshed } = await upsertInsights(date, items);
  const reminders = await remindDueReviews(date).catch((e) => { inputs.notes.push(`复盘提醒：${e.message}`); return []; });

  const briefRow = {
    brief_date: date, mode, ai_error: aiError,
    headline: brief.headline ? String(brief.headline).slice(0, 255) : null,
    body: briefBody(brief),
    kpi_json: JSON.stringify(kpis),
    inputs_json: JSON.stringify({ notes: inputs.notes, coverage: inputs.coverage, scenarios: built.scenarios, unit_economics: built.unit_economics, context_chars: ctx._chars }),
    stats_json: JSON.stringify({ items: items.length, ai_items: aiItems.length, rule_items: items.length - aiItems.length, dropped, created, refreshed, reminders: reminders.length }),
    model_version: [inputs.cohort && inputs.cohort.model_version, inputs.daily && inputs.daily.model && inputs.daily.model.cps_model_version].filter(Boolean).join(' / ') || null,
  };
  const existing = await CpsDailyBrief.findOne({ where: { brief_date: date } });
  if (existing) await existing.update(briefRow); else await CpsDailyBrief.create(briefRow);

  const todays = saved.concat(reminders);
  return {
    date, mode, ai_error: aiError, brief: { ...brief, mode },
    items: todays, created, refreshed, dropped, reminders: reminders.length,
    popo_appendix: formatPopoAppendix({ ...brief, mode }, todays),
    context_chars: ctx._chars,
  };
}

module.exports = {
  runDailyInsights,
  gatherInputs,
  _internal: {
    buildKpis, buildCandidates, buildLlmContext, budgetContext, validateItems, groundBrief, mergeItems,
    fingerprintOf, ruleBrief, formatPopoAppendix, measuredShareRate, upsertInsights, remindDueReviews, dataCoverage,
    TASK_TYPE, MAX_FREE_ITEMS, CONTEXT_CHAR_BUDGET,
  },
};
