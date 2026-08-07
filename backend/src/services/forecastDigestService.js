/**
 * 经营预测周报（每周一上午）：把预测状态主动送到管理层面前。
 * 内容：公司级各指标 全年/本季 P50 与达成概率、较上周变化、开放告警、CPS 流速。
 * 通道：站内 + 邮件（走 NotificationPreference.digest_enabled）+ 飞书（管理员 webhook）。
 * 数据范围：内容为公司级口径，仅发管理员/超管，不发部门用户（数据隔离）。
 */
const { Op } = require('sequelize');
const { ForecastSnapshot, ForecastAlertEvent } = require('../models');
const notificationService = require('./notificationService');
const emailService = require('./emailService');
const { findSnapshotAtOrBefore, CPS_INDICATOR } = require('./forecastSnapshotService');
const { todayString } = require('../utils/businessDate');

function num(v) { return v == null ? null : Number(v); }
function fmtAmount(v, unit) {
  const n = Number(v) || 0;
  const s = Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1)}万` : `${Math.round(n)}`;
  return unit ? `${s}${unit}` : s;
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

  const companySnaps = await ForecastSnapshot.findAll({
    where: { snapshot_date: day, scope_type: 'company' },
    order: [['p50_year', 'DESC']],
    raw: true,
  });
  const cpsSnap = await ForecastSnapshot.findOne({
    where: { snapshot_date: day, scope_type: 'cps', indicator: CPS_INDICATOR },
    raw: true,
  });
  const openAlerts = await ForecastAlertEvent.findAll({
    where: { status: 'open' },
    order: [['level', 'ASC'], ['created_at', 'DESC']],
    limit: 10,
    raw: true,
  });

  const indicators = [];
  for (const s of companySnaps) {
    const prev = await findSnapshotAtOrBefore({
      scope_type: 'company', scope_id: 0, indicator: s.indicator, date: compareDate,
    });
    const p50 = num(s.p50_year); const old = num(prev?.p50_year);
    indicators.push({
      indicator: s.indicator,
      unit: s.unit || '',
      p50_year: p50,
      prob_year: num(s.prob_year),
      gap_year: num(s.gap_year),
      p50_quarter: num(s.p50_quarter),
      prob_quarter: num(s.prob_quarter),
      wow_pct: p50 != null && old > 0 ? Number((((p50 - old) / old) * 100).toFixed(2)) : null,
      confidence: s.confidence,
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

function digestLines(d) {
  const lines = [];
  for (const i of d.indicators) {
    const wow = i.wow_pct == null ? '' : `，较上周${i.wow_pct >= 0 ? '+' : ''}${i.wow_pct}%`;
    const prob = i.prob_year == null ? '' : `，全年达成概率 ${Math.round(i.prob_year)}%`;
    const gap = i.gap_year == null ? '' : (i.gap_year > 0 ? `，预计缺口 ${fmtAmount(i.gap_year, i.unit)}` : `，预计富余 ${fmtAmount(-i.gap_year, i.unit)}`);
    lines.push(`${i.indicator}：全年预测 ${fmtAmount(i.p50_year, i.unit)}${prob}${gap}${wow}`);
  }
  if (d.cps) {
    lines.push(`CPS：续费净日均 ${fmtAmount(d.cps.renewal_daily, '元')}，新签净日均 ${fmtAmount(d.cps.newsign_daily, '元')}（数据截至 ${d.cps.as_of || '?'}）`);
  }
  return lines;
}

function renderEmailHtml(d) {
  const lines = digestLines(d);
  const alertItems = d.open_alerts.map((a) => ({
    label: a.level === 'critical' ? '🔴 告急' : '🟡 预警',
    value: `${a.title}（${a.snapshot_date || ''}）`,
  }));
  return emailService.renderBasicEmail({
    title: `经营预测周报 · ${d.date}`,
    level: d.open_alerts.some((a) => a.level === 'critical') ? 'critical' : (d.open_alerts.length ? 'warning' : 'info'),
    paragraphs: lines,
    items: alertItems,
    footerNote: '每周一自动发送。可在系统「通知偏好」中退订邮件周报。',
  });
}

/** 发送周报：站内+邮件走通知中枢（digest_enabled 控制），飞书走管理员 webhook */
async function sendWeeklyDigest(date) {
  try {
    const d = await buildDigest(date);
    if (!d.indicators.length && !d.cps) {
      console.log('[预测周报] 当日无快照数据，跳过发送');
      return { skipped: true };
    }
    const lines = digestLines(d);
    const body = lines.slice(0, 4).join('；');

    const res = await notificationService.notifyRoles(['admin', 'super_admin'], {
      type: 'digest',
      level: 'info',
      title: `经营预测周报 ${d.date}`,
      body,
      link: '/forecast',
      data: { digest_date: d.date },
      collapseId: `fc_digest_${d.date}`,
      email: { subject: `【增长系统】经营预测周报 ${d.date}`, html: renderEmailHtml(d) },
    });

    // IM 广播（best-effort）：notifyAdmin 内部走 POPO(主) + 飞书(兜底)，均未配置时只记日志
    const { notifyAdmin } = require('./adminAlertService');
    const feishuText = [...lines, d.open_alerts.length ? `开放告警 ${d.open_alerts.length} 条` : '无开放告警'].join('\n');
    await notifyAdmin(`forecast_digest_${d.date}`, `经营预测周报 ${d.date}`, feishuText).catch(() => {});

    console.log(`[预测周报] ${d.date} 已发送: 站内${res.inapp} 邮件${res.emailed} 推送${res.pushed}`);
    return { ok: true, ...res };
  } catch (err) {
    console.error('[预测周报] 发送失败:', err.message);
    return { ok: false, error: err.message };
  }
}

module.exports = { buildDigest, sendWeeklyDigest, _internal: { digestLines, renderEmailHtml } };
