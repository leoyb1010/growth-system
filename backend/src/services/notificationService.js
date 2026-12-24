/**
 * 通知中枢：统一"给谁、发什么、走哪些通道"。
 * ------------------------------------------------------------------
 *  - 站内 Notification 行是必达落点（除非用户 min_level 过滤）；
 *  - 邮件 / APNs 按 NotificationPreference 扇出，全部 best-effort；
 *  - 飞书 webhook 仅用于管理员级广播（复用 adminAlertService，本服务不直接持有 webhook）；
 *  - 同 throttleKey 节流（默认 30 分钟；2026-10 起落库到 notification_deliveries，重启不清零）。
 *  - 2026-10 通知改造（§5.1）：每条站内通知写 reason（为什么是我）；critical 绕过静音与偏好、
 *    不合并、立即发；同一收件人 + digestKey 在窗口内（NOTIFY_DIGEST_WINDOW_MIN，默认 30 分钟）
 *    合并成一条（digest_count 累加），外发在窗口内只发首条。
 *
 * event: {
 *   type: 'forecast_alert' | 'cps_alert' | 'digest' | 'work_reminder' | 'system',
 *   level: 'info' | 'warning' | 'critical',
 *   title, body, link, data,            // data 会 JSON 序列化进 data_json / 推送 payload
 *   email: { subject, html } | null,    // 不传则按 title/body 生成极简邮件
 *   popo: { content } | null,           // 通道专属排版文本;不传则回退 【title】\nbody
 *   collapseId,                         // APNs 折叠
 *   throttleKey,                        // 传了才节流
 *   muteKey,                            // 告警稳定身份；用户静音期内不投递，并写进 data.mute_keys 供反馈使用
 *   deliveryClass,                      // 'system_critical' | 'business_critical'（仅 critical 级生效）
 *   reason,                             // 可选：REASONS 之一，或 { [userId]: reason }；不传按类型与业务关系推断
 *   critical,                           // 可选 boolean：true = 不可静音（绕过 Mute / 偏好）、不合并、立即发
 *   digestKey,                          // 可选：同一收件人 + 同键在窗口内合并（critical 不合并）
 * }
 */
const { Op } = require('sequelize');
const { User, Notification, NotificationPreference } = require('../models');
const pushService = require('./pushService');
const emailService = require('./emailService');
const popoService = require('./popoService');

const THROTTLE_MS = 30 * 60 * 1000;
// 节流戳落库（notification_deliveries，category=throttle:notify）：重启不清零；数据库不可用时退回进程内
const throttle = require('./notificationThrottle').createThrottle('notify');
// 摘要窗口的外发记账：同一收件人 × digestKey 在窗口内只外发一次（category=throttle:digest）
const digestOutbound = require('./notificationThrottle').createThrottle('digest');

const LEVEL_RANK = { info: 0, warning: 1, critical: 2 };

// 「为什么是我」：负责人 / 协作人 / 部门负责人 / 阈值 / 到期 / 汇总 / 系统 / 提及
const REASONS = ['owner', 'collaborator', 'manager', 'threshold', 'deadline', 'digest', 'system', 'mention'];

// 站内通知 canonical 类型注册表（供通知中心分流与按类批量已读共用）
const NOTIFICATION_TYPES = Object.freeze(['work_reminder', 'forecast_alert', 'cps_alert', 'digest', 'weekly_insight', 'system']);

function digestWindowMs() {
  const min = Number(process.env.NOTIFY_DIGEST_WINDOW_MIN);
  return (Number.isFinite(min) && min > 0 ? min : 30) * 60 * 1000;
}

function levelPass(eventLevel, minLevel) {
  return (LEVEL_RANK[eventLevel] ?? 0) >= (LEVEL_RANK[minLevel] ?? 0);
}

/** 窗口内第二次及以后返回 true（被节流）。异步：节流戳在数据库里，跨进程/重启有效。 */
async function throttled(key) {
  if (!key) return false;
  return !(await throttle.claim(key, THROTTLE_MS));
}

/** critical：显式传入为准；未传时只有「系统级关键 + critical 级」才算（与外发策略 critical_system 同口径） */
function resolveCritical(event) {
  if (typeof event.critical === 'boolean') return event.critical;
  return event.deliveryClass === 'system_critical' && event.level === 'critical';
}

/**
 * 推断单个收件人的 reason（未显式传入时）。只读业务归属（businessOwnerService 的口径），不改路由。
 * ctx 做懒加载缓存：同一次 notify 里项目 / 部门负责人只查一次。任何查询失败都退回按类型的默认值。
 */
async function inferReason(event, r, ctx) {
  const data = event.data || {};
  const uid = r.user_id;
  try {
    if (Array.isArray(data.mentioned_user_ids) && data.mentioned_user_ids.map(Number).includes(uid)) return 'mention';
    if (event.type === 'digest') return 'digest';
    if (event.type === 'system' || event.deliveryClass === 'system_critical') return 'system';
    const pid = Number(data.project_id);
    if (Number.isInteger(pid) && pid > 0) {
      const project = await ctx.project(pid);
      if (project) {
        if (Number(project.owner_user_id) === uid) return 'owner';
        const { parseMemberIds } = require('../utils/projectMembers');
        if (parseMemberIds(project.member_user_ids).map(Number).includes(uid)) return 'collaborator';
        if (await ctx.managesDept(r, project.dept_id)) return 'manager';
      }
    }
    if (data.kind === 'deadline' || data.due_date) return 'deadline';
    if (event.type === 'forecast_alert' || event.type === 'cps_alert') return 'threshold';
    if (event.type === 'work_reminder') {
      if (r.target) return 'owner';
      if (await ctx.managesDept(r, r.dept_id)) return 'manager';
      return 'owner';
    }
    if (event.type === 'weekly_insight') return 'owner';
  } catch (e) {
    console.error('[通知] reason 推断失败，按类型兜底:', e.message);
  }
  if (event.type === 'forecast_alert' || event.type === 'cps_alert') return 'threshold';
  if (event.type === 'work_reminder' || event.type === 'weekly_insight') return 'owner';
  return 'system';
}

function reasonContext() {
  const projects = new Map();
  let managed = null;
  return {
    async project(id) {
      if (!projects.has(id)) {
        const { Project } = require('../models');
        projects.set(id, await Project.findByPk(id, { attributes: ['id', 'owner_user_id', 'member_user_ids', 'dept_id'], raw: true }).catch(() => null));
      }
      return projects.get(id);
    },
    /** 收件人是不是该部门的负责人：显式配置（departments.manager_user_id）或本部门经理角色 */
    async managesDept(r, deptId) {
      const { DEPT_MANAGER_ROLES, managedDeptMap } = require('./businessOwnerService');
      if (!managed) managed = await managedDeptMap().catch(() => new Map());
      const did = Number(deptId);
      if (managed.has(r.user_id) && (!did || Number(managed.get(r.user_id)) === did)) return true;
      return DEPT_MANAGER_ROLES.includes(r.role) && !!did && Number(r.dept_id) === did;
    },
  };
}

async function resolveReasons(event, targets) {
  const explicit = event.reason;
  const ctx = reasonContext();
  const out = new Map();
  for (const r of targets) {
    let reason = typeof explicit === 'string' ? explicit
      : (explicit && typeof explicit === 'object' ? explicit[r.user_id] : null);
    // eslint-disable-next-line no-await-in-loop
    if (!REASONS.includes(reason)) reason = await inferReason(event, r, ctx);
    out.set(r.user_id, reason);
  }
  return out;
}

// 同一收件人 × digestKey 的合并串行化（进程内）：两条同时到达时不会各建一行
const digestLocks = new Map();
function withDigestLock(lockKey, fn) {
  const prev = digestLocks.get(lockKey) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  digestLocks.set(lockKey, tail);
  tail.then(() => { if (digestLocks.get(lockKey) === tail) digestLocks.delete(lockKey); });
  return run;
}

const MAX_DIGEST_ITEMS = 20;

/**
 * 窗口内已有同键、未归档、未处于「稍后」的通知 → 合并进去（返回 true）；否则返回 false 由调用方新建。
 * 窗口从该行创建时刻起算（固定窗口），合并后重新置为未读，标题 / 正文 / 链接换成最新一条，
 * 历次标题留在 data_json.digest_items（最新在前，最多 20 条），静音键取并集。
 */
async function mergeIntoDigest(userId, event, level, dataObj, fingerprint) {
  const now = new Date();
  const row = await Notification.findOne({
    where: {
      user_id: userId,
      access_fingerprint: fingerprint,
      digest_key: event.digestKey,
      archived_at: null,
      created_at: { [Op.gte]: new Date(now.getTime() - digestWindowMs()) },
      [Op.or]: [{ snoozed_until: null }, { snoozed_until: { [Op.lte]: now } }],
    },
    order: [['id', 'DESC']],
  });
  if (!row) return false;
  let prev = {};
  try { prev = JSON.parse(row.data_json || '{}') || {}; } catch (e) { prev = {}; }
  const items = Array.isArray(prev.digest_items) ? prev.digest_items
    : [{ title: row.title, at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at }];
  const merged = { ...prev, ...(dataObj || {}) };
  merged.digest_items = [{ title: String(event.title || '').slice(0, 255), at: now.toISOString() }, ...items].slice(0, MAX_DIGEST_ITEMS);
  const keys = [...new Set([...(prev.mute_keys || []), ...((dataObj && dataObj.mute_keys) || [])])];
  if (keys.length) merged.mute_keys = keys;
  const keepLevel = (LEVEL_RANK[row.level] ?? 0) > (LEVEL_RANK[level] ?? 0) ? row.level : level;
  await row.update({
    title: String(event.title || '').slice(0, 255),
    body: event.body || null,
    link: event.link || row.link,
    level: keepLevel,
    data_json: JSON.stringify(merged),
    digest_count: (Number(row.digest_count) || 1) + 1,
    read_at: null,
  });
  return true;
}

/** 该地址今天（业务时区）已发出的非日报邮件是否达到关键业务每日上限 */
async function emailCapReached(to) {
  try {
    const { EmailLog } = require('../models');
    const { todayString } = require('../utils/businessDate');
    const { BUSINESS_DAILY_CAP } = require('./popoDeliveryService');
    const n = await EmailLog.count({
      where: {
        to_address: to, status: 'sent',
        // email_logs.template 存的是「提供方:模板」（如 claw:work_reminder）
        [Op.and]: [{ template: { [Op.notLike]: '%work_reminder' } }, { template: { [Op.notLike]: '%digest' } }],
        created_at: { [Op.gte]: new Date(Date.parse(`${todayString()}T00:00:00+08:00`)) },
      },
    });
    return n >= BUSINESS_DAILY_CAP;
  } catch (e) {
    return false;
  }
}

/** 返回今天（工作日）还没收到工作日报的收件人 id；非工作日不会有日报，不拦。 */
async function workReminderPendingToday(recipients) {
  const { todayString } = require('../utils/businessDate');
  const { isWorkday } = require('../utils/cnHolidays');
  const today = todayString();
  if (!recipients.length || !isWorkday(today)) return new Set();
  const sent = await Notification.findAll({
    where: {
      user_id: { [Op.in]: recipients.map((r) => r.user_id) },
      type: 'work_reminder',
      created_at: { [Op.gte]: new Date(Date.parse(`${today}T00:00:00+08:00`)) },
    },
    attributes: ['user_id'], raw: true,
  });
  const done = new Set(sent.map((s) => s.user_id));
  return new Set(recipients.map((r) => r.user_id).filter((id) => !done.has(id)));
}

// 取用户偏好（无行=全默认开）+ 有效邮箱（偏好.email 优先，回退 users.email）
async function loadRecipients(userIds, event = {}) {
  const ids = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).map(Number).filter(Boolean))];
  if (!ids.length) return [];
  const users = await User.findAll({
    where: { id: { [Op.in]: ids }, status: 'active' },
    attributes: [...require('../utils/recipientEligibility').USER_ATTRS, 'email'],
    raw: true,
  });
  const prefs = await NotificationPreference.findAll({
    where: { user_id: { [Op.in]: users.map((u) => u.id) } },
    raw: true,
  });
  const prefMap = new Map(prefs.map((p) => [p.user_id, p]));
  const forecast = event.type === 'forecast_alert' ? event.data?.scope_type : null;
  const deptId = forecast === 'dept' ? Number(event.data.scope_id) : event.managedDeptId;
  const manager = deptId && await require('./businessOwnerService').configuredDeptManagerId(deptId);
  const { accessFingerprint, managedFingerprint } = require('../utils/accessFingerprint');
  return users.map((u) => {
    const p = prefMap.get(u.id) || {};
    const a = require('../middleware/auth').buildAccess(u);
    const nativeDept = a.permissions.includes('dashboard.read') &&
      (a.dataScopeType === 'all' || (a.dataScopeType === 'department' && Number(u.dept_id) === deptId));
    const delegated = !!event.managedDeptId || (forecast === 'dept' && !nativeDept);
    if (delegated && (!manager || manager !== u.id)) return null;
    if (forecast === 'company' && !require('../utils/recipientEligibility').canReadCompanyDigest(u)) return null;
    if (forecast === 'cps' && (a.cpsDataScopeType !== 'all' || !a.permissions.includes('cps.read'))) return null;
    const fp = accessFingerprint(u);
    return {
      user_id: u.id,
      access_fingerprint: fp,
      inboxFingerprint: delegated ? managedFingerprint(fp, deptId) : fp,
      username: u.username,
      role: u.role,
      dept_id: u.dept_id,
      target: u.username === (process.env.GROWTH_PUSH_TARGET_USERNAME || 'yuanbo'),
      external: ['cps_channel_user', 'cps_channel_viewer'].includes(u.role) || ['channel_user', 'channel_viewer'].includes(u.cps_role),
      daily_summary_opt_in: p.daily_summary_opt_in === true || p.daily_summary_opt_in === 1,
      email: String(p.email || '').trim() || String(u.email || '').trim(),
      email_enabled: p.email_enabled !== false && p.email_enabled !== 0,
      popo_enabled: p.popo_enabled !== false && p.popo_enabled !== 0,
      push_enabled: p.push_enabled !== false && p.push_enabled !== 0,
      digest_enabled: p.digest_enabled !== false && p.digest_enabled !== 0,
      min_level: p.min_level || 'info',
    };
  }).filter(Boolean);
}

/**
 * 主入口：给一组用户分发一个事件。
 * 返回 { inapp, emailed, pushed, throttled }，全程不抛出。
 */
async function notify(userIds, event) {
  const result = { inapp: 0, emailed: 0, pushed: 0, popo: 0, throttled: false };
  try {
    if (await throttled(event.throttleKey)) { result.throttled = true; return result; }

    // 通道白名单：event.channels = ['inapp','push','popo','email'] 的子集；未指定 = 全通道。
    // 用于把「实时事件」限制在站内，外发(邮件/POPO/推送)统一交给每日摘要一次性送达，
    // 避免同一个人一早收到十几条零碎推送。
    const allow = (ch) => !Array.isArray(event.channels) || event.channels.includes(ch);
    // 隔离验收兜底（2026-09-03 复审 M5）：AUDIT_MODE 下站内照落（隔离库里无害），
    // 外发三通道一律不走——不再指望每个新增的调用点都记得自己判一次。
    const audit = process.env.AUDIT_MODE === '1';
    const allowOut = (ch) => !audit && allow(ch);

    const recipients = (await loadRecipients(userIds, event)).filter(r => {
      if (event.expectedByUser) return event.expectedByUser.get(r.user_id) === r.access_fingerprint;
      return event.expectedAccess === undefined || event.expectedAccess === r.access_fingerprint;
    });
    if (!recipients.length) return result;

    const level = event.level || 'info';
    const isDigest = event.type === 'digest';
    // critical：不可静音——绕过 NotificationMute 与偏好（最低级别 / 订阅 / 通道开关），
    // 但仍受「通道是否配置」（有无邮箱、POPO 是否配置、有无设备）与外发策略约束。
    const critical = resolveCritical(event);
    // digest 走 digest_enabled 开关，不受 min_level 过滤（订阅了就整期收）
    let targets = recipients.filter((r) => critical || event.type === 'work_reminder' || (isDigest ? r.digest_enabled : levelPass(level, r.min_level)));
    if (event.muteKey && !critical) {
      const { NotificationMute } = require('../models');
      const muted = await NotificationMute.findAll({
        where: { user_id: { [Op.in]: targets.map((r) => r.user_id) }, mute_key: event.muteKey, until: { [Op.gt]: new Date() } },
        attributes: ['user_id'], raw: true,
      });
      const mutedIds = new Set(muted.map((m) => m.user_id));
      targets = targets.filter((r) => !mutedIds.has(r.user_id));
    }
    if (!targets.length) return result;
    const { canDeliver } = require('./popoDeliveryService');
    const channelAllowlist = new Set((process.env.POPO_CHANNEL_SUMMARY_USERS || '').split(',').map(s => s.trim()).filter(Boolean));
    // critical（如客诉红线越线）即使级别算出来不是 critical，也按关键业务外发
    const businessCritical = event.deliveryClass === 'business_critical' && (level === 'critical' || critical);
    const deliveryPolicy = (r) => ({
      kind: event.type === 'work_reminder' ? 'daily_summary'
        : event.deliveryClass === 'system_critical' && r.target ? 'critical_system'
          : businessCritical && r.target ? 'critical_business' : 'inapp_only',
      key: event.muteKey || event.throttleKey || event.collapseId || event.title,
      target: r.target, optedIn: r.daily_summary_opt_in,
      external: r.external, channelAuthorized: channelAllowlist.has(r.username),
    });
    // 关键业务告警在当天工作日报发出之前只落站内：日报会把它一并带上，单发等于同一件事说两遍。
    // critical（不可静音）立即发，不等日报。
    const reportPending = businessCritical && !critical ? await workReminderPendingToday(targets.filter((r) => r.target)) : new Set();
    // 所有外发通道共用订阅/时间策略；普通业务事件只落站内，下一份工作摘要集中送达。
    let externalTargets = targets.filter(r => !reportPending.has(r.user_id) && canDeliver(r.email, deliveryPolicy(r)));
    // 合并摘要只对非 critical、带 digestKey 的事件生效；externalOnly（补外发重试）不参与合并
    const digestKey = !critical && !event.externalOnly && event.digestKey ? String(event.digestKey).slice(0, 80) : null;

    // 1) 站内（必达）。externalOnly 是「站内已落、只补外发」的重试路径专用（2026-09-11 审计：
    //    工作日报 POPO 失败后当天永久静默），此时不能再落一条站内，否则每次重试都多一条。
    if (!event.externalOnly) {
      const data = event.muteKey ? { ...(event.data || {}), mute_keys: [event.muteKey] } : event.data;
      const dataJson = data ? JSON.stringify(data) : null;
      const reasons = await resolveReasons(event, targets);
      const rowFor = (r) => ({
        user_id: r.user_id,
        access_fingerprint: r.inboxFingerprint,
        type: event.type || 'system',
        level,
        title: String(event.title || '').slice(0, 255),
        body: event.body || null,
        link: event.link || null,
        data_json: dataJson,
        reason: reasons.get(r.user_id) || null,
        critical,
        digest_key: digestKey,
        digest_count: 1,
      });
      const fresh = [];
      for (const r of targets) {
        if (digestKey) {
          // eslint-disable-next-line no-await-in-loop
          const merged = await withDigestLock(`${r.user_id}:${digestKey}`, async () => {
            if (await mergeIntoDigest(r.user_id, event, level, data, r.inboxFingerprint)) return true;
            await Notification.create(rowFor(r));
            return false;
          }).catch((e) => { console.error('[通知] 摘要合并失败，按单条落库:', e.message); return null; });
          if (merged === true) { result.merged = (result.merged || 0) + 1; result.inapp += 1; continue; }
          if (merged === false) { result.inapp += 1; continue; }
        }
        fresh.push(rowFor(r));
      }
      if (fresh.length) {
        const created = await Notification.bulkCreate(fresh);
        result.inapp += created.length;
      }
    }

    // 摘要窗口内外发只发首条：同一收件人 × digestKey 已在窗口内外发过的，本次只落站内
    if (digestKey && externalTargets.length && ['push', 'popo', 'email'].some(allowOut)) {
      const ok = [];
      for (const r of externalTargets) {
        // eslint-disable-next-line no-await-in-loop
        if (await digestOutbound.claim(`${r.user_id}:${digestKey}`, digestWindowMs(), Date.now(), { digest_key: digestKey })) ok.push(r);
      }
      externalTargets = ok;
    }
    // critical 绕过本人的通道开关（偏好），但仍要求通道本身配置齐全（邮箱 / POPO / 设备）
    const chanOn = (r, flag) => critical || r[flag];

    // 2) APNs（best-effort）
    const pushIds = allowOut('push') ? externalTargets.filter((r) => chanOn(r, 'push_enabled')).map((r) => r.user_id) : [];
    if (pushIds.length) {
      const pr = await pushService.sendToUsers(pushIds, {
        title: event.title,
        body: event.body || '',
        // link 供 iOS 点推送深链跳转（与站内通知同一路由表）
        data: { type: event.type, level, ...(event.data || {}), ...(event.link ? { link: event.link } : {}) },
        collapseId: event.collapseId,
      });
      result.pushed = pr?.sent || 0;
    }

    // 3) POPO 机器人私聊（best-effort；receiver=生效邮箱=POPO 账号，同邮箱去重）。
    // 对方未添加机器人时 65611 → popoService 内部按预期失败跳过，不影响其他通道。
    const popoReceivers = allowOut('popo') ? [...new Set(externalTargets.filter((r) => chanOn(r, 'popo_enabled') && r.email).map((r) => r.email.toLowerCase()))] : [];
    if (popoReceivers.length && popoService.isConfigured()) {
      const popoText = event.popo?.content || `【${event.title}】${event.body ? `\n${event.body}` : ''}`;
      for (const to of popoReceivers) {
        // eslint-disable-next-line no-await-in-loop
        const recipient = externalTargets.find(r => r.email.toLowerCase() === to);
        const r = await popoService.sendTextSafe({ receiver: to, content: popoText, policy: deliveryPolicy(recipient) });
        if (r.ok) result.popo += 1;
      }
    }

    // 4) 邮件（best-effort；同一邮箱去重，避免共享邮箱重复收）
    const emails = allowOut('email') ? [...new Set(externalTargets.filter((r) => chanOn(r, 'email_enabled') && r.email).map((r) => r.email))] : [];
    if (emails.length) {
      const subject = event.email?.subject || `【增长系统】${event.title}`;
      const html = event.email?.html || emailService.renderBasicEmail({
        title: event.title,
        level,
        paragraphs: event.body ? [event.body] : [],
      });
      // 逐封发送（BCC 会被部分企业邮箱限流/进垃圾箱；量级小，串行即可）
      for (const to of emails) {
        // 关键业务告警的每人每日外发上限同样约束邮件（2026-10：此前只有 POPO 账本计数，邮件不受限）
        const recipient = externalTargets.find((r) => r.email === to);
        // eslint-disable-next-line no-await-in-loop
        if (recipient && deliveryPolicy(recipient).kind === 'critical_business' && await emailCapReached(to)) continue;
        // eslint-disable-next-line no-await-in-loop
        const r = await emailService.sendMail({ to, subject, html, template: event.type });
        if (r.ok) result.emailed += 1;
      }
    }
    return result;
  } catch (err) {
    console.error('notificationService.notify 失败(已忽略):', err.message);
    return result;
  }
}

/** 按角色找用户再分发（管理员/管理层广播的便捷入口） */
async function notifyRoles(roles, event) {
  try {
    const users = await User.findAll({
      where: { role: { [Op.in]: roles }, status: 'active' },
      attributes: ['id'],
      raw: true,
    });
    return notify(users.map((u) => u.id), event);
  } catch (err) {
    console.error('notificationService.notifyRoles 失败(已忽略):', err.message);
    return { inapp: 0, emailed: 0, pushed: 0, popo: 0 };
  }
}

module.exports = {
  notify, notifyRoles, REASONS, NOTIFICATION_TYPES,
  _internal: {
    levelPass, throttled, loadRecipients, workReminderPendingToday, emailCapReached,
    resolveCritical, inferReason, resolveReasons, reasonContext, mergeIntoDigest, digestWindowMs, throttle, digestOutbound,
  },
};
