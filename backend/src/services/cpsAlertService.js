const { Op } = require('sequelize');
const { CpsDailyMetric, CpsChannel, CpsProduct, CpsAlertRule, CpsAlertEvent, User } = require('../models');
const cpsCalc = require('./cpsCalcService');
const pushService = require('./pushService');
const notificationService = require('./notificationService');
const { todayString } = require('../utils/businessDate');

// ==================== 预警推送收件人（2026-09-02 审计 S-2 重写） ====================
// 收件人分两组，正文也分两份，绝不混发：
//  A. 内部组（管理员 + CPS 管理/运营）→ 完整正文（含 metric、实测值、阈值）
//  B. 渠道组（绑定了该渠道的账号）      → 脱敏正文（不含阈值/金额）
//
// 旧实现两处都错：
//  1) `cps_role IN ('cps_admin','cps_ops')` 是错词表。cps_role 这一列的取值是
//     'admin' / 'ops' / 'channel_user'（见 middleware/auth.js 的 CPS_ROLE_PERMS 与前端 UserPage
//     的下拉项，生产库实测也是 'admin'），库里根本没有 'cps_admin' 这种值 → 条件恒不命中；
//     而把 CPS 角色写在主角色列 role 上的账号（role='cps_admin'/'cps_ops'）又完全不在条件里。
//     两者叠加的结果是：CPS 运营从来没收到过任何预警推送。
//  2) 第三个 OR 分支只按 cps_channel_id 匹配，把只读观察者(cps_channel_viewer)也拉了进来，
//     而正文里带着 `阈值${operator}${threshold}` —— 阈值是内部报警口径，API 出口早已在
//     cpsController.stripAlertInternalForChannel 剥掉（审计 AC-N4），APNs 这条出口漏了。
// 2026-10 业务负责人路由：内部组只留 CPS 业务负责人（CPS 管理/运营）+ 公司级负责人（推送目标账号，
// 见 notifyAlert）。单纯 role=admin 不再算 CPS 负责人——30 天实测 admin(1) 0 已读。
const INTERNAL_ROLES = ['cps_admin', 'cps_ops'];
const INTERNAL_CPS_ROLES = ['admin', 'ops'];
// 渠道侧收件人里要排除的角色：只读观察者是给外部渠道看签约量的账号，
// 内部运营告警（尤其是带口径的那种）不该进它的手机。
const CHANNEL_EXCLUDED_ROLES = ['cps_channel_viewer'];

/**
 * 预警收件人按权限上下文复核（不按原始角色列）：
 *   · 内部组：CPS 内部经营角色（主角色 cps_admin / cps_ops，或叠加 cps_role=admin / ops）且 CPS 范围不是单渠道；
 *     公司级负责人也在内部组——但它若被叠加成单渠道范围，同样按渠道口径收。
 *   · 渠道组：绑定该渠道、不是只读观察者、产品白名单精确包含本产品（白名单损坏不给）。
 * @returns {Promise<{ internalIds: number[], channelIds: number[] }>}
 */
async function resolveAlertRecipients(evt, expectedByUser = new Map()) {
  const { buildAccess } = require('../middleware/auth');
  const { parseCpsProductIds } = require('../utils/cpsProductIds');
  const rows = await User.findAll({
    where: { status: 'active' },
    attributes: require('../utils/recipientEligibility').USER_ATTRS,
    raw: true,
  });
  const companyOwners = new Set(await require('./businessOwnerService').companyOwnerIds().catch(() => []));
  const internalIds = [];
  const channelIds = [];
  for (const u of rows) {
    const a = buildAccess(u);
    expectedByUser.set(u.id, require('../utils/accessFingerprint').fingerprintOfAccess(a));
    if (a.cpsDataScopeType === 'cps_channel') {
      if (a.cpsCountOnly || a.cpsProductScopeInvalid) continue; // 只读观察者不收运营预警
      if (!evt.channel_id || Number(u.cps_channel_id) !== Number(evt.channel_id)) continue;
      const { ids } = parseCpsProductIds(u.cps_product_ids);
      if (ids.length && !(evt.product_id && ids.includes(Number(evt.product_id)))) continue;
      channelIds.push(u.id);
      continue;
    }
    if (a.cpsDataScopeType !== 'all' || !a.permissions.includes('cps.read')) continue;
    if (INTERNAL_ROLES.includes(u.role) || INTERNAL_CPS_ROLES.includes(u.cps_role || '') || companyOwners.has(u.id)) internalIds.push(u.id);
  }
  return { internalIds: [...new Set(internalIds)], channelIds: [...new Set(channelIds)] };
}

// 渠道侧正文：只说「你的渠道哪个指标触发了预警，去系统看详情」。
// 不带阈值（内部报警口径）、不带任何数值（部分规则的 metric 是金额）。
function channelSafeNotification(evt) {
  return {
    title: 'CPS 预警提醒',
    body: `你的渠道「${evt.metric || '指标'}」触发预警，请登录系统查看详情`,
    data: { type: 'cps_alert', alert_id: evt.id, channel_id: evt.channel_id, level: evt.level },
    collapseId: `cps_alert_${evt.rule_code}_${evt.channel_id || 'all'}`,
  };
}

function internalNotification(evt) {
  return {
    title: evt.title || 'CPS 预警',
    body: evt.message || '出现新的 CPS 预警',
    data: { type: 'cps_alert', alert_id: evt.id, channel_id: evt.channel_id, level: evt.level },
    collapseId: `cps_alert_${evt.rule_code}_${evt.channel_id || 'all'}`,
  };
}

async function notifyAlert(evt) {
  try {
    const expectedByUser = new Map();
    const { internalIds, channelIds } = await resolveAlertRecipients(evt, expectedByUser);

    // 两组分别发送：一条消息塞两种正文做不到按人脱敏，只会退化成「按最宽的人群发最全的内容」
    //
    // 通道（2026-09-03 审计 S3）：此前只调 pushService.sendToUsers = **仅 APNs**，
    // 而生产既无 APNs 凭证也无任何设备令牌（device_tokens 0 行）——
    // 这条告警链路即使有规则也一条都发不出去。改走 notificationService，
    // 站内必达 + POPO 外发；APNs 由 notify 内部按设备存在与否自行处理。
    const toEvent = (n) => ({
      expectedByUser,
      type: 'cps_alert',
      channels: ['inapp', 'popo', 'push'],
      level: evt.level === 'critical' ? 'critical' : 'warning',
      deliveryClass: 'business_critical',
      muteKey: alertKey(evt),
      reason: 'threshold',
      // 客诉类告急规则不可静音、不合并；其余同渠道 30 分钟内合并成一条
      critical: evt.level === 'critical' && /complaint/i.test(String(evt.metric || '')),
      digestKey: `cps_alert:${evt.channel_id ?? 'all'}`,
      title: n.title,
      body: n.body,
      link: '/cps?tab=alerts',
      data: n.data,
      collapseId: n.collapseId,
    });
    if (internalIds.length) await notificationService.notify(internalIds, toEvent(internalNotification(evt)));
    if (channelIds.length) await notificationService.notify(channelIds, toEvent(channelSafeNotification(evt)));
  } catch (e) {
    console.error('notifyAlert 失败(已忽略):', e.message);
  }
}

function shouldTrigger(value, operator, threshold) {
  const v = Number(value), t = Number(threshold);
  switch (operator) { case '>': return v > t; case '>=': return v >= t; case '<': return v < t; case '<=': return v <= t; case '==': return v === t; default: return v >= t; }
}

const alertKey = (evt) => `cps_alert:${evt.rule_code}:${evt.channel_id ?? 'all'}:${evt.product_id ?? 'all'}`;
const LEVEL_RANK = { info: 0, warning: 1, critical: 2 };
const AUTO_CLOSE_STATUSES = ['open', 'ack'];

async function raiseAlert(payload) {
  // 查重：同规则+同日期+同渠道+同产品，任意状态都算已存在（不管open/ack/closed）
  const exists = await CpsAlertEvent.findOne({ where: {
    rule_code: payload.rule_code,
    stat_date: payload.stat_date || null,
    channel_id: payload.channel_id ?? null,
    product_id: payload.product_id ?? null,
  } });
  if (exists) return exists;
  // 同一规则 × 渠道 × 产品仍未关闭 = 同一件事在持续：新日期照常记一条，旧事件收口，
  // 只有级别升高时才再通知一次；否则连续越线 N 天就会收到 N 条一模一样的提醒。
  const previous = await CpsAlertEvent.findAll({ where: {
    rule_code: payload.rule_code,
    channel_id: payload.channel_id ?? null,
    product_id: payload.product_id ?? null,
    status: { [Op.in]: AUTO_CLOSE_STATUSES },
    ...(payload.stat_date ? { stat_date: { [Op.lt]: payload.stat_date } } : {}),
  } });
  const evt = await CpsAlertEvent.create({ rule_id: payload.rule_id, rule_code: payload.rule_code, level: payload.level || 'warning', stat_date: payload.stat_date, channel_id: payload.channel_id, product_id: payload.product_id, metric: payload.metric, metric_value: Number(payload.metric_value) || 0, threshold_value: Number(payload.threshold_value) || 0, title: payload.title, message: payload.message, suggestion: payload.suggestion || '', status: 'open' });
  const prevRank = previous.reduce((max, p) => Math.max(max, LEVEL_RANK[p.level] ?? 0), -1);
  if (previous.length) {
    await CpsAlertEvent.update({ status: 'closed', closed_at: new Date() }, { where: { id: { [Op.in]: previous.map((p) => p.id) } } });
  }
  if (previous.length && (LEVEL_RANK[evt.level] ?? 0) <= prevRank) return evt;
  // 仅新问题或升级时推送，best-effort、不阻塞、绝不影响告警写库
  notifyAlert(evt).catch((e) => console.error('notifyAlert 未捕获(已忽略):', e?.message));
  return evt;
}

/** 当天有数且已不再越线的组合，把它们仍未关闭的事件自动关闭。没有数据的组合保持原状。 */
async function autoCloseRecovered(rule, date, evaluatedKeys, triggeredKeys) {
  const recovered = [...evaluatedKeys].filter((k) => !triggeredKeys.has(k));
  if (!recovered.length) return 0;
  const open = await CpsAlertEvent.findAll({ where: {
    rule_code: rule.code, status: { [Op.in]: AUTO_CLOSE_STATUSES }, stat_date: { [Op.lt]: date },
  }, attributes: ['id', 'channel_id', 'product_id'], raw: true });
  const ids = open.filter((e) => recovered.includes(`${e.channel_id ?? 'null'}:${e.product_id ?? 'null'}`)).map((e) => e.id);
  if (!ids.length) return 0;
  await CpsAlertEvent.update({ status: 'closed', closed_at: new Date() }, { where: { id: { [Op.in]: ids } } });
  return ids.length;
}

async function checkAlertsForDate(date) {
  const rules = await CpsAlertRule.findAll({ where: { enabled: true } });
  const events = [];

  for (const rule of rules) {
    try {
      const where = { stat_date: date || todayString() };
      if (rule.scope_type === 'channel' && rule.scope_json) {
        try { where.channel_id = { [Op.in]: JSON.parse(rule.scope_json) }; } catch(e) {}
      }
      const rows = await CpsDailyMetric.findAll({ where, include: [
        { model: CpsChannel, as: 'channel', attributes: ['id', 'name'] },
        { model: CpsProduct, as: 'product', attributes: ['id', 'name'] }
      ]});

      const evaluated = new Set(); const triggered = new Set();
      for (const row of rows) {
        const withRates = cpsCalc.attachRates(row.toJSON());
        const value = withRates[rule.metric];
        if (value === undefined) continue;
        const comboKey = `${row.channel_id ?? 'null'}:${row.product_id ?? 'null'}`;
        evaluated.add(comboKey);

        if (rule.min_base_value && Number(withRates.new_sign_count + withRates.renewal_count) < Number(rule.min_base_value)) continue;
        if (!shouldTrigger(value, rule.operator, rule.threshold_value)) continue;
        triggered.add(comboKey);

        const title = `[${rule.name}] ${row.channel?.name || '?'} / ${row.product?.name || '?'}`;
        const message = `${rule.metric}=${Number(value).toFixed(4)}, 阈值${rule.operator}${rule.threshold_value}`;
        const evt = await raiseAlert({ rule_id: rule.id, rule_code: rule.code, level: rule.level, stat_date: row.stat_date, channel_id: row.channel_id, product_id: row.product_id, metric: rule.metric, metric_value: value, threshold_value: rule.threshold_value, title, message, suggestion: rule.remark || '' });
        events.push(evt);
      }
      const closed = await autoCloseRecovered(rule, where.stat_date, evaluated, triggered);
      if (closed) console.log(`[CPS Alert] rule ${rule.code} 已恢复，自动关闭 ${closed} 条`);
    } catch (e) { console.error(`[CPS Alert] rule ${rule.code} error:`, e.message); }
  }
  return events;
}

module.exports = {
  checkAlertsForDate,
  raiseAlert,
  shouldTrigger,
  notifyAlert,
  __private: {
    alertKey,
    autoCloseRecovered,
    resolveAlertRecipients,
    channelSafeNotification,
    internalNotification,
    INTERNAL_ROLES,
    INTERNAL_CPS_ROLES,
    CHANNEL_EXCLUDED_ROLES,
  },
};
