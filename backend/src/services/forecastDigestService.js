/**
 * 经营预测周报（每周一上午）：把预测状态主动送到管理层面前。
 * 内容：公司级各指标 全年/本季 P50 与达成概率、较上周变化、开放告警、CPS 流速。
 * 通道：站内 + 邮件（走 NotificationPreference.digest_enabled）+ 飞书（管理员 webhook）。
 * 数据范围：内容为公司级口径，仅发管理员/超管，不发部门用户（数据隔离）。
 */
const { Op } = require('sequelize');
const { ForecastSnapshot, ForecastAlertEvent, Notification } = require('../models');
const pushTargetService = require('./pushTargetService');
const notificationService = require('./notificationService');
const emailService = require('./emailService');
const { findTrendBase, CPS_INDICATOR } = require('./forecastSnapshotService');
const { todayString } = require('../utils/businessDate');

const { INDICATOR_DIRECTIONS } = require('./dashboardForecastService');

/**
 * 主版面指标（业务方 2026-08-17 指定）：管理者只关心部门大盘，其余指标各自负责人跟进。
 * 顺序即展示顺序，不再按预测数值大小排序——那会把「万元/万单/个/百分比」混在一起比大小，排序毫无意义。
 */
const CORE_INDICATORS = ['GMV', '净利润', 'CPS GMV'];
const CORE_LABEL = { GMV: '部门 GMV', '净利润': '部门利润', 'CPS GMV': 'CPS GMV' };

// 比率型指标（客诉率等）：不做万元换算、不说「超目标/缺口」，那套说法只适用于金额/数量
const RATIO_UNITS = ['百分比', '%'];
function isRatio(unit) { return RATIO_UNITS.includes(String(unit || '')); }
function isInverse(indicator) { return INDICATOR_DIRECTIONS[indicator] === 'lower_better'; }

function num(v) { return v == null ? null : Number(v); }
function fmtAmount(v, unit) {
  const n = Number(v) || 0;
  // 「百分比」也是比率单位的一种写法：isRatio 只认 % 时，
  // fmtAmount(0,'百分比') 会拼出「0百分比」（生产实录 7/8「预计缺口 0百分比」）。
  if (isRatio(unit) || String(unit || '').includes('百分比')) return `${Number(n.toFixed(2))}%`;
  // 单位本身已是「万元 / 万单」时不能再压一次万（2026-09-03 审计）：
  // 全年 P50 自 8/27 起 >10000 万元，旧写法拼出「1.0万万元」，
  // 8/31 的周报正文与告警已经这么印出去过。带单位的量级压缩只对「元/单」这类基础单位成立。
  const isWanUnit = /^万/.test(String(unit || ''));
  if (isWanUnit) return `${Math.round(n).toLocaleString('en-US')}${unit}`;
  const s = Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1)}万` : `${Math.round(n)}`;
  return unit ? `${s}${unit}` : s;
}
const LEVEL_ORDER = { critical: 2, warning: 1, info: 0 };
function snapshotPeriod(snap) {
  if (!snap) return null;
  const day = String(snap.snapshot_date || '');
  const match = /^(\d{4})-(\d{2})-/.exec(day);
  if (!match) return null;
  let basis;
  try { basis = JSON.parse(snap.horizons_json || '{}').basis; } catch { /* date fallback */ }
  return `${snap.year || match[1]}:${basis?.current_quarter || `Q${Math.ceil(Number(match[2]) / 3)}`}`;
}
function addDaysStr(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 汇总周报数据（date 默认今天；快照应已生成） */
async function buildDigest(date) {
  const day = date || todayString();
  const compareDate = addDaysStr(day, -7);

  // 不按 p50 大小排序（跨单位比大小无意义），改为核心指标优先、其余保持稳定顺序
  const companySnaps = await ForecastSnapshot.findAll({
    where: { snapshot_date: day, scope_type: 'company' },
    order: [['indicator', 'ASC']],
    raw: true,
  });
  const cpsSnap = await ForecastSnapshot.findOne({
    where: { snapshot_date: day, scope_type: 'cps', indicator: CPS_INDICATOR },
    raw: true,
  });
  // 告警去重：同一指标在「公司/部门」两个口径、多次快照下会各生成一条，
  // 直接列出来就是同一件事重复四遍（实测 12 条 open 其实只有 3 个问题）。
  // 这里按指标归并，只保留最新一条，并优先取公司口径。
  const rawAlerts = await ForecastAlertEvent.findAll({
    where: { status: 'open' },
    order: [['snapshot_date', 'DESC'], ['created_at', 'DESC']],
    raw: true,
  });
  const alertByIndicator = new Map();
  for (const a of rawAlerts) {
    const prev = alertByIndicator.get(a.indicator);
    if (!prev) { alertByIndicator.set(a.indicator, a); continue; }
    // 同指标：日期新的优先；同日期时公司口径优先
    const newer = String(a.snapshot_date) > String(prev.snapshot_date);
    const betterScope = String(a.snapshot_date) === String(prev.snapshot_date)
      && a.scope_type === 'company' && prev.scope_type !== 'company';
    if (newer || betterScope) alertByIndicator.set(a.indicator, a);
  }
  const openAlerts = Array.from(alertByIndicator.values())
    .sort((x, y) => (LEVEL_ORDER[y.level] ?? 0) - (LEVEL_ORDER[x.level] ?? 0));

  const indicators = [];
  for (const s of companySnaps) {
    // 基准：7 日前同版本快照；模型版本换过 → 新版本首份快照（窗口缩短，正文写明起点）
    const base = await findTrendBase({
      scope_type: 'company', scope_id: 0, indicator: s.indicator, compareDate, day, model_version: s.model_version,
    });
    const prev = base.prev;
    const p50 = num(s.p50_year); const old = num(prev?.p50_year);
    // 口径护栏（同 forecastAlertService.computeMetric）：跨 model_version 的 p50 环比比的是口径不是业绩，
    // v2→v3 把学习会员移出公司 GMV 聚合就会算出数百万的假跌。版本不一致时不给数字，只标"不可比"。
    // 「不一致」按可比世代判（2026-09-04）：v5–v8 同口径只改公式，仍可比；严格相等会让
    // bump 后第一个周一（9/7）整版「不可比」，管理层那周拿不到任何环比。
    // 2026-10：严格同版本（与告警一致）。bump 后第一周不再整版「不可比」，因为基准已改用新版本首份快照。
    const versionMismatch = !!(prev && prev.model_version && s.model_version
      && prev.model_version !== s.model_version);
    const periodMismatch = !!(prev && snapshotPeriod(s) && snapshotPeriod(prev) && snapshotPeriod(s) !== snapshotPeriod(prev));
    // 数据修订护栏（2026-09-03 审计 S-4）：两份快照之间「已完成季度实际」或「本季目标」
    // 变了，说明变的是历史数据本身，不是预测。8/26 那次把 Q1/Q2 实际从 12/9.6 改成
    // 125/840，全年 P50 跳 +20.4%，其中 19.7 个点纯属修订——周报却会印成
    // 「较上周 +19.2%」当业务改善。复用告警侧同一个检测器，判据只有一处。
    const revision = !versionMismatch && prev
      ? require('./forecastAlertService')._internal.detectDataRevision(s, prev)
      : null;
    const basis = (() => { try { return JSON.parse(s.horizons_json || '{}').basis || {}; } catch (e) { return {}; } })();
    const insufficient = !!basis.insufficient_data;
    indicators.push({
      indicator: s.indicator,
      unit: s.unit || '',
      insufficient_data: insufficient,   // 零实际：prob/gap 列存的是占位值，周报不能拿它下结论
      p50_year: p50,
      prob_year: num(s.prob_year),
      gap_year: num(s.gap_year),
      p50_quarter: num(s.p50_quarter),
      prob_quarter: num(s.prob_quarter),
      wow_pct: !versionMismatch && !periodMismatch && !revision && p50 != null && old > 0 ? Number((((p50 - old) / old) * 100).toFixed(2)) : null,
      wow_incomparable: versionMismatch || periodMismatch,
      wow_period_changed: periodMismatch,
      wow_revised: !!revision,
      confidence: s.confidence,
      // v10：全年已锁定（累计实际已过目标）→ 写「已达成」，不写「达成概率 100%」
      year_locked: basis.year_state === 'locked',
      quarter_state: basis.quarter_state || null,
      wow_from: base.rebased && prev ? String(prev.snapshot_date).slice(0, 10) : null,
    });
  }

  let cps = null;
  if (cpsSnap) {
    const parsed = (() => { try { return JSON.parse(cpsSnap.horizons_json || '{}'); } catch (e) { return {}; } })();
    cps = {
      as_of: parsed.as_of || null,
      renewal_daily: num(parsed.model?.renewal_daily),
      newsign_daily: num(parsed.model?.newsign_daily),
      p50_year: num(cpsSnap.p50_year),
      confidence: cpsSnap.confidence,
    };
  }

  return { date: day, indicators, cps, open_alerts: openAlerts };
}

/** 「较上周」；模型版本换过时基准是新版本首份快照，写明起点 */
function wowLabel(i) {
  return i.wow_from ? `较 ${i.wow_from.slice(5)}（模型更新日）` : '较上周';
}

/** 单条指标的完整表述（用于主版面三条） */
function coreLine(i) {
  const label = CORE_LABEL[i.indicator] || i.indicator;
  const prob = i.year_locked ? '，全年已达成' : i.insufficient_data ? '，本季尚无实际录入' : (i.prob_year == null ? '' : `，达成概率 ${Math.round(i.prob_year)}%`);
  let gap = '';
  if (i.gap_year != null && !isRatio(i.unit)) {
    gap = i.gap_year > 0 ? `，预计缺口 ${fmtAmount(i.gap_year, i.unit)}` : `，预计超目标 ${fmtAmount(-i.gap_year, i.unit)}`;
  }
  // 环比只在有意义的幅度上提示；反向指标的「下降」是好事，不加恶化色彩
  let wow = '';
  if (i.wow_incomparable) {
    wow = i.wow_period_changed ? '，比较周期已切换、环比不可比' : '，较上周口径变更、不可比';
  } else if (i.wow_revised) {
    wow = '，期间修订过历史数据、环比不可比';
  } else if (i.wow_pct != null && Math.abs(i.wow_pct) >= 1) {
    wow = `，${wowLabel(i)} ${i.wow_pct >= 0 ? '+' : ''}${i.wow_pct}%`;
  }
  return `${label}：全年 P50 推算 ${fmtAmount(i.p50_year, i.unit)}${prob}${gap}${wow}（非对账数字）`;
}

/** 把指标分成「主版面三条」与「其余（小字）」 */
function splitIndicators(d) {
  const byName = new Map(d.indicators.map((i) => [i.indicator, i]));
  const core = CORE_INDICATORS.map((k) => byName.get(k)).filter(Boolean);
  const rest = d.indicators.filter((i) => !CORE_INDICATORS.includes(i.indicator));
  return { core, rest };
}

/**
 * 其余指标压成一行小字：只点名「明显有风险」的（达成概率偏低或本周大幅下修），
 * 其余仅给个数量。管理者不需要逐条看各自负责人的指标。
 */
const REST_PROB_FLOOR = 60;      // 达成概率低于此值才点名
const REST_DROP_PCT = 10;        // 本周下修超过此幅度才点名
function restSummary(rest) {
  if (!rest.length) return null;
  const notable = rest.filter((i) => {
    if (i.insufficient_data || i.year_locked) return false;   // 占位值 / 已达成 不点名
    const lowProb = i.prob_year != null && i.prob_year < REST_PROB_FLOOR;
    const bigDrop = i.wow_pct != null && !isInverse(i.indicator) && i.wow_pct <= -REST_DROP_PCT;
    return lowProb || bigDrop;
  });
  if (!notable.length) return `其余 ${rest.length} 项指标本周无异常。`;
  const names = notable.map((i) => {
    const bits = [];
    if (i.prob_year != null && i.prob_year < REST_PROB_FLOOR) bits.push(`达成概率 ${Math.round(i.prob_year)}%`);
    if (i.wow_pct != null && i.wow_pct <= -REST_DROP_PCT) bits.push(`较上周 ${i.wow_pct}%`);
    return `${i.indicator}（${bits.join('、')}）`;
  });
  return `其余 ${rest.length} 项指标中需留意：${names.join('；')}。由各指标负责人跟进。`;
}

/** 主版面正文（三条核心 + CPS 流速） */
function digestLines(d) {
  const { core } = splitIndicators(d);
  const lines = core.map(coreLine);
  if (d.cps) {
    lines.push(`CPS 流速：续费净日均 ${fmtAmount(d.cps.renewal_daily, '元')}，新签净日均 ${fmtAmount(d.cps.newsign_daily, '元')}（数据截至 ${d.cps.as_of || '?'}）`);
  }
  return lines;
}

/** 告警拆成「核心指标（要看）」与「其余（只报数量）」 */
function splitAlerts(d) {
  const primary = d.open_alerts.filter((a) => CORE_INDICATORS.includes(a.indicator));
  const secondary = d.open_alerts.filter((a) => !CORE_INDICATORS.includes(a.indicator));
  return { primary, secondary };
}

function renderEmailHtml(d) {
  const lines = digestLines(d);
  const { rest } = splitIndicators(d);
  const { primary, secondary } = splitAlerts(d);

  // 主版面只放核心指标的告警；其余告警压成一行小字，不占版面
  const alertItems = primary.map((a) => ({
    label: a.level === 'critical' ? '🔴 告急' : '🟡 预警',
    value: `${a.title}（${a.snapshot_date || ''}）`,
  }));

  const notes = [];
  const rs = restSummary(rest);
  if (rs) notes.push(rs);
  if (secondary.length) {
    notes.push(`另有 ${secondary.length} 项非核心指标处于告警状态（${secondary.map((a) => a.indicator).join('、')}），详见系统内预测页。`);
  }

  return emailService.renderBasicEmail({
    title: `经营预测周报 · ${d.date}`,
    // 级别只看核心指标：非核心指标告急不再把整封邮件标红
    level: primary.some((a) => a.level === 'critical') ? 'critical' : (primary.length ? 'warning' : 'info'),
    paragraphs: ['口径：全部预测为推算、非对账数字。', ...lines],
    items: alertItems,
    footerNote: [...notes, '每周一自动发送。可在系统「通知偏好」中退订邮件周报。'].join(' '),
  });
}

/**
 * POPO 专用排版：POPO 机器人只支持纯文本（msgType='text'），没有富文本能力，
 * 因此用分段与缩进做层次，而不是把邮件那串行原样换行拼接（此前就是那样，读起来是一坨）。
 */
function renderImText(d) {
  const { core, rest } = splitIndicators(d);
  const { primary, secondary } = splitAlerts(d);
  const out = [];

  out.push(`经营预测周报 ${d.date}（推算、非对账数字）`);
  out.push('');
  out.push('▍核心指标');
  core.forEach((i) => {
    const label = CORE_LABEL[i.indicator] || i.indicator;
    const prob = i.year_locked ? '已达成' : i.prob_year == null ? '—' : `${Math.round(i.prob_year)}%`;
    out.push(`· ${label}`);
    let detail = `    全年 P50 推算 ${fmtAmount(i.p50_year, i.unit)}　${i.year_locked ? '全年' : '达成概率'} ${prob}`;
    if (i.gap_year != null && !isRatio(i.unit)) {
      detail += i.gap_year > 0 ? `　缺口 ${fmtAmount(i.gap_year, i.unit)}` : `　超目标 ${fmtAmount(-i.gap_year, i.unit)}`;
    }
    out.push(detail);
    if (i.wow_incomparable) {
      out.push(i.wow_period_changed ? '    较上周：比较周期已切换，不可比' : '    较上周：口径变更，不可比');
    } else if (i.wow_pct != null && Math.abs(i.wow_pct) >= 1) {
      out.push(`    ${wowLabel(i)} ${i.wow_pct >= 0 ? '+' : ''}${i.wow_pct}%`);
    }
  });

  if (d.cps) {
    out.push('');
    out.push('▍CPS 流速');
    out.push(`    续费净日均 ${fmtAmount(d.cps.renewal_daily, '元')}　新签净日均 ${fmtAmount(d.cps.newsign_daily, '元')}`);
    out.push(`    数据截至 ${d.cps.as_of || '?'}`);
  }

  if (primary.length) {
    out.push('');
    out.push('▍需要关注');
    primary.forEach((a) => {
      out.push(`${a.level === 'critical' ? '[告急]' : '[预警]'} ${a.title}（${a.snapshot_date || ''}）`);
    });
  }

  const tail = [];
  const rs = restSummary(rest);
  if (rs) tail.push(rs);
  if (secondary.length) tail.push(`另有 ${secondary.length} 项非核心指标告警，详见系统内预测页。`);
  if (tail.length) {
    out.push('');
    out.push('—— ' + tail.join(' '));
  }
  return out.join('\n');
}

/**
 * 这一期周报是否已经发过：按 (type='digest', data_json.digest_date) 查（2026-09-04 M9）。
 * data_json 是 TEXT，按序列化后的键值片段匹配；digest_date 形如 YYYY-MM-DD，不含 LIKE 通配符。
 */
async function findSentDigest(digestDate) {
  return Notification.findOne({
    where: { type: 'digest', data_json: { [Op.like]: `%"digest_date":"${digestDate}"%` } },
    attributes: ['id', 'created_at'],
    raw: true,
  });
}

/**
 * 发送周报：站内+邮件走通知中枢（digest_enabled 控制），飞书走管理员 webhook。
 * @param {string} date
 * @param {object} [opts]
 * @param {boolean} [opts.force] 同一期已发过也强制重发（默认幂等：send-now 连按两次只发一封）
 */
async function sendWeeklyDigest(date, opts = {}) {
  try {
    const d = await buildDigest(date);
    if (!d.indicators.length && !d.cps) {
      console.log('[预测周报] 当日无快照数据，跳过发送');
      return { skipped: true };
    }
    // 幂等（2026-09-04 M9）：send-now 连点两次、cron 与手动撞车，此前各发一封。
    // 只判「这一期发没发过」，不动收件人逻辑；force=true 才允许重发。
    if (opts.force !== true) {
      const sent = await findSentDigest(d.date);
      if (sent) {
        console.log(`[预测周报] ${d.date} 已于 ${sent.created_at} 发送过，跳过（传 force 可重发）`);
        return { skipped: true, reason: 'already_sent', digest_date: d.date };
      }
    }
    const lines = digestLines(d);
    const body = lines.join('；');   // 主版面已收敛为核心三条 + CPS，不再截断

    // 周报只落站内 + 邮件（订阅者）；不再单独 POPO/推送——周一的工作日报会带一段周报摘要，
    // 保证每人每天外发仍是「一封邮件 + 一条 POPO」。
    //
    // 业务通知仅保留唯一目标的站内版本，外发统一并入工作日摘要。
    // resolveFallbackUserIds 是兼容入口，现在也只会返回同一个目标账号。
    const owner = await require('./businessOwnerService').companyOwner();
    if (!owner) return { skipped: true, reason: 'target_out_of_scope' };
    const reachable = await pushTargetService.resolveFallbackUserIds();
    const userIds = [owner.id];
    const res = await notificationService.notify(userIds, {
      expectedAccess: require('../utils/accessFingerprint').accessFingerprint(owner),
      type: 'digest',
      channels: ['inapp', 'email'].filter(ch => ch === 'inapp' || reachable.includes(owner.id)),
      level: 'info',
      title: `经营预测周报 ${d.date}`,
      body,
      link: '/forecast',
      data: { digest_date: d.date },
      collapseId: `fc_digest_${d.date}`,
      email: { subject: `【增长系统】经营预测周报 ${d.date}`, html: renderEmailHtml(d) },
    });

    console.log(`[预测周报] ${d.date} 已发送: 收件 ${userIds.length} 人 · 站内${res.inapp} 邮件${res.emailed} 推送${res.pushed}`);
    return { ok: true, ...res };
  } catch (err) {
    console.error('[预测周报] 发送失败:', err.message);
    return { ok: false, error: err.message };
  }
}

module.exports = {
  buildDigest, sendWeeklyDigest, findSentDigest,
  _internal: { digestLines, renderEmailHtml, renderImText, splitIndicators, splitAlerts, restSummary, coreLine, CORE_INDICATORS },
};
