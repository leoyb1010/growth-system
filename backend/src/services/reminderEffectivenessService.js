const { markScoped } = require('../utils/scopeWhere');
/**
 * 提醒效果度量（2026-10 主动能力 P0-6）
 * ------------------------------------------------------------------
 * 「发得到」之后要回答「发得准不准」：按提醒类型统计 送达 / 已读 / 反馈 / 采纳。
 *   通知类（notifications.type）：已读 = read_at 非空；反馈 = feedback 非空；采纳 = 反馈「有用」
 *   AI 个人提醒（ai_user_digest_items）：已读 = is_read；无反馈入口；采纳 = 已读
 *   项目体检（project_health_checks）：反馈 = feedback 非空；采纳 = 至少一条建议转成行动项
 *   商机（project_opportunities）：已读 = 状态离开 new；反馈 = 采纳或忽略；采纳 = adopted
 *   周度洞察（weekly_insights）：反馈 = 管理员已处理（分发/驳回）；采纳 = 已分发
 * 率都按「送达」做分母，送达为 0 时率为 null（界面显示「—」，不显示 0%）。
 */
const { Op } = require('sequelize');
const {
  Notification, AiUserDigestItem, ProjectHealthCheck, ProjectOpportunity, WeeklyInsight, ActionItem,
} = require('../models');

const LABELS = {
  work_reminder: '工作日报',
  forecast_alert: '预测告警',
  cps_alert: 'CPS 预警',
  digest: '周报摘要',
  weekly_insight_notice: '洞察分发',
  system: '系统通知',
  personal_digest: 'AI 个人提醒',
  health_check: '项目体检',
  opportunity: '商机',
  weekly_insight: '周度洞察',
};

const rate = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

function row(type, sent, read, feedback, adopted) {
  return {
    type, label: LABELS[type] || type,
    sent, read, feedback, adopted,
    read_rate: rate(read, sent), feedback_rate: rate(feedback, sent), adoption_rate: rate(adopted, sent),
  };
}

/**
 * @param {{since: Date, until?: Date, userIds?: number[]|null}} opts
 *   userIds 不为空时只统计这些收件人（经理看本部门用；管理员不传 = 全量）
 */
async function stats({ since, until = new Date(Date.now() + 1000), userIds = null } = {}) {
  const window = { [Op.gte]: since, [Op.lt]: until };
  const who = Array.isArray(userIds) ? { user_id: { [Op.in]: userIds.concat([-1]) } } : {};
  const out = [];

  const notes = await Notification.findAll({ where: { created_at: window, ...who }, attributes: ['type', 'read_at', 'feedback'], raw: true });
  const byType = new Map();
  for (const n of notes) {
    const t = byType.get(n.type) || { sent: 0, read: 0, feedback: 0, useful: 0 };
    t.sent += 1;
    if (n.read_at) t.read += 1;
    if (n.feedback) t.feedback += 1;
    if (n.feedback === 'useful') t.useful += 1;
    byType.set(n.type, t);
  }
  for (const [type, t] of byType) out.push(row(type === 'weekly_insight' ? 'weekly_insight_notice' : type, t.sent, t.read, t.feedback, t.useful));

  const items = await AiUserDigestItem.findAll({ where: { created_at: window, ...who }, attributes: ['is_read'], raw: true });
  if (items.length) {
    const read = items.filter((i) => i.is_read === true || i.is_read === 1).length;
    out.push(row('personal_digest', items.length, read, 0, read));
  }

  if (!Array.isArray(userIds)) {
    const checks = await ProjectHealthCheck.findAll({ where: { created_at: window }, attributes: ['id', 'feedback'], raw: true });
    if (checks.length) {
      const acted = await ActionItem.findAll({
        // 仅全量统计路径，限制在本次体检窗口命中的记录。
        where: markScoped({ source_type: 'health_check', source_id: { [Op.in]: checks.map((c) => c.id) } }),
        attributes: ['source_id'], raw: true,
      });
      const actedIds = new Set(acted.map((a) => a.source_id));
      out.push(row('health_check', checks.length, checks.filter((c) => c.feedback).length, checks.filter((c) => c.feedback).length, actedIds.size));
    }

    const opps = await ProjectOpportunity.findAll({ where: { found_at: window }, attributes: ['status'], raw: true });
    if (opps.length) {
      out.push(row('opportunity', opps.length,
        opps.filter((o) => o.status !== 'new').length,
        opps.filter((o) => o.status === 'adopted' || o.status === 'ignored').length,
        opps.filter((o) => o.status === 'adopted').length));
    }

    const insights = await WeeklyInsight.findAll({ where: { created_at: window }, attributes: ['status'], raw: true });
    if (insights.length) {
      const handled = insights.filter((i) => i.status !== 'pending').length;
      out.push(row('weekly_insight', insights.length, handled, handled, insights.filter((i) => i.status === 'distributed').length));
    }
  }

  const order = Object.keys(LABELS);
  out.sort((a, b) => (order.indexOf(a.type) === -1 ? 99 : order.indexOf(a.type)) - (order.indexOf(b.type) === -1 ? 99 : order.indexOf(b.type)));
  return out;
}

/** 周报脚注：周报所覆盖那一周（周一 00:00 ~ 下周一 00:00，业务时区） */
async function weeklyFootnote({ weekStartStr, weekEndStr }) {
  const since = new Date(`${weekStartStr}T00:00:00+08:00`);
  const until = new Date(Date.parse(`${weekEndStr}T00:00:00+08:00`) + 86400000);
  const rows = await stats({ since, until });
  if (!rows.length) return null;
  const total = rows.filter((r) => LABELS[r.type] && !['personal_digest', 'health_check', 'opportunity', 'weekly_insight'].includes(r.type))
    .reduce((acc, r) => ({ sent: acc.sent + r.sent, read: acc.read + r.read, feedback: acc.feedback + r.feedback }), { sent: 0, read: 0, feedback: 0 });
  return {
    window: { from: weekStartStr, to: weekEndStr },
    rows,
    note: `本周通知 ${total.sent} 条，已读 ${total.read}，反馈 ${total.feedback}`,
  };
}

// ==================== 通知成效即指标（2026-10 通知改造 §5.1） ====================
// 每类站内通知近 N 天的发送 / 已读率 / 反馈分布，以及「连续 4 周已读率 < 15%」的类型清单。
// 名单只是建议（合并或停发由负责人决定），这里绝不自动停发任何类型。
const LOW_READ_PCT = 15;
const LOW_READ_WEEKS = 4;
const WEEK_MS = 7 * 86400000;

/**
 * @param {{days?: number, now?: Date}} opts
 * @returns {{days, threshold_pct, weeks, rows: Array, suggestions: Array}}
 *   rows[i] = { type, label, sent, events, read, read_rate, feedback: {useful,false_alarm,snooze}, feedback_total,
 *               weekly: [{from,to,sent,read,read_rate}]（旧→新，共 4 周）, suggest: 'merge_or_stop' | null }
 *   sent=站内条数（合并摘要算一条），events=合并前事件数（digest_count 之和）
 */
async function notificationEffectiveness({ days = 30, now = new Date() } = {}) {
  const end = now.getTime();
  const since = new Date(end - Math.max(days * 86400000, LOW_READ_WEEKS * WEEK_MS));
  const notes = await Notification.findAll({
    where: { created_at: { [Op.gte]: since, [Op.lte]: new Date(end) } },
    attributes: ['type', 'read_at', 'feedback', 'created_at', 'digest_count'], raw: true,
  });
  const windowStart = end - days * 86400000;
  const byType = new Map();
  const get = (type) => {
    if (!byType.has(type)) {
      byType.set(type, {
        sent: 0, events: 0, read: 0, feedback: { useful: 0, false_alarm: 0, snooze: 0 }, feedback_total: 0,
        weekly: Array.from({ length: LOW_READ_WEEKS }, () => ({ sent: 0, read: 0 })),
      });
    }
    return byType.get(type);
  };
  for (const n of notes) {
    const t = get(n.type);
    const at = new Date(n.created_at).getTime();
    if (at >= windowStart) {
      t.sent += 1;
      t.events += Number(n.digest_count) > 0 ? Number(n.digest_count) : 1;
      if (n.read_at) t.read += 1;
      if (n.feedback) {
        t.feedback_total += 1;
        if (t.feedback[n.feedback] !== undefined) t.feedback[n.feedback] += 1;
      }
    }
    // 第 0 格 = 最早一周，第 3 格 = 最近一周
    const back = Math.floor((end - at) / WEEK_MS);
    if (back >= 0 && back < LOW_READ_WEEKS) {
      const w = t.weekly[LOW_READ_WEEKS - 1 - back];
      w.sent += 1;
      if (n.read_at) w.read += 1;
    }
  }
  const rows = [];
  for (const [type, t] of byType) {
    if (!t.sent && !t.weekly.some((w) => w.sent)) continue;
    const weekly = t.weekly.map((w, i) => {
      const to = end - (LOW_READ_WEEKS - 1 - i) * WEEK_MS;
      return { from: new Date(to - WEEK_MS).toISOString(), to: new Date(to).toISOString(), sent: w.sent, read: w.read, read_rate: rate(w.read, w.sent) };
    });
    // 「连续 4 周」：4 周每周都有发送且已读率都低于阈值；某周没发就不算连续
    const low = weekly.every((w) => w.sent > 0 && w.read_rate < LOW_READ_PCT);
    rows.push({
      type, label: LABELS[type] || type,
      sent: t.sent, events: t.events, read: t.read, read_rate: rate(t.read, t.sent),
      feedback: t.feedback, feedback_total: t.feedback_total,
      weekly, suggest: low ? 'merge_or_stop' : null,
    });
  }
  const order = Object.keys(LABELS);
  rows.sort((a, b) => (order.indexOf(a.type) === -1 ? 99 : order.indexOf(a.type)) - (order.indexOf(b.type) === -1 ? 99 : order.indexOf(b.type)));
  return {
    days, threshold_pct: LOW_READ_PCT, weeks: LOW_READ_WEEKS,
    rows,
    suggestions: rows.filter((r) => r.suggest).map((r) => ({ type: r.type, label: r.label, suggest: r.suggest, note: `连续 ${LOW_READ_WEEKS} 周已读率低于 ${LOW_READ_PCT}%` })),
  };
}

module.exports = { stats, weeklyFootnote, notificationEffectiveness, LABELS, LOW_READ_PCT, LOW_READ_WEEKS, _internal: { rate, row } };
