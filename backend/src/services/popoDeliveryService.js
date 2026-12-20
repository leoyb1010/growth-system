const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { isWorkday } = require('../utils/cnHolidays');
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
// 关键业务告警每人每个工作日的外发上限；超出部分留在站内，由次日工作日报汇总。
const BUSINESS_DAILY_CAP = Number(process.env.POPO_BUSINESS_DAILY_CAP) > 0 ? Number(process.env.POPO_BUSINESS_DAILY_CAP) : 3;
function businessClock(now) {
  const date = new Date(now.getTime() + 8 * 3600000);
  const day = date.toISOString().slice(0, 10);
  return { day, weekday: date.getUTCDay(), hour: date.getUTCHours(), workday: isWorkday(day) };
}
const inWorkingHours = (clock) => clock.workday && clock.hour >= 9 && clock.hour < 18;
function canDeliver(receiver, policy = {}, now = new Date()) {
  if (process.env.AUDIT_MODE === '1') return false;
  // 仅允许对已校验的原会话逐条回复，不消耗主动提醒配额，仍经过审计开关和送达账本。
  if (policy.kind === 'interactive_reply') {
    return !!receiver && !!policy.key && typeof policy.target === 'string' && policy.target.toLowerCase() === receiver.toLowerCase();
  }
  const admin = String(process.env.POPO_ADMIN_RECEIVER || '').trim().toLowerCase();
  // POPO_ADMIN_RECEIVER 可以是管理员邮箱，也可以是群 sessionId（见 popoService），两者都放行。
  if (policy.kind === 'critical_system') return !!admin && receiver.toLowerCase() === admin;
  if (policy.kind === 'critical_business') return !!policy.target && !policy.external && inWorkingHours(businessClock(now));
  if (policy.kind !== 'daily_summary' || !(policy.target || policy.optedIn)) return false;
  if (policy.external && !policy.channelAuthorized) return false;
  return inWorkingHours(businessClock(now));
}

async function businessCapReached(receiverHash, now) {
  const { NotificationDelivery } = require('../models');
  const { Op } = require('sequelize');
  const dayStart = new Date(Date.parse(`${businessClock(now).day}T00:00:00+08:00`));
  const sent = await NotificationDelivery.count({
    where: { receiver_hash: receiverHash, category: 'critical_business', status: { [Op.ne]: 'failed' }, created_at: { [Op.gte]: dayStart } },
  });
  return sent >= BUSINESS_DAILY_CAP;
}

// 故障告警用独立文件账本：数据库故障时仍能通知唯一运维收件人。
async function deliverCritical(key, record, transport) {
  const dir = process.env.POPO_LEDGER_DIR || path.resolve(__dirname, '../../backups/popo-deliveries');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${key}.json`);
  try { fs.writeFileSync(file, JSON.stringify(record), { flag: 'wx', mode: 0o600 }); }
  catch (err) { if (err.code === 'EEXIST') return { skipped: true, reason: 'deduplicated' }; throw err; }
  try {
    const result = await transport();
    fs.writeFileSync(file, JSON.stringify({ ...record, status: 'sent', message_id: result.messageId || null }));
    return result;
  } catch (err) {
    // 超时可能已经送达，保留不确定状态，不自动重试同一事件。新节流窗口可再次报告持续故障。
    fs.writeFileSync(file, JSON.stringify({ ...record, status: err.popoCode ? 'failed' : 'unknown', error_code: String(err.popoCode || err.code || 'transport_error') }));
    throw err;
  }
}
async function deliver({ receiver, policy = {}, transport, now = new Date() }) {
  receiver = String(receiver || '').trim().toLowerCase();
  if (!canDeliver(receiver, policy, now)) return { skipped: true, reason: 'notification_policy' };
  const clock = businessClock(now);
  // 关键业务按「同一告警键 × 自然日」去重：同一件事当天只外发一次，不受 30 分钟窗口影响。
  const period = policy.kind === 'interactive_reply' ? policy.key
    : policy.kind === 'daily_summary' ? clock.day
    : policy.kind === 'critical_business' ? `${clock.day}:${policy.key || 'business'}`
      : `${Math.floor(now.getTime() / 1800000)}:${policy.key || 'system'}`;
  const receiverHash = hash(receiver);
  const key = hash(`${policy.kind}:${receiverHash}:${period}`);
  const record = { key, receiver_hash: receiverHash, category: policy.kind, status: 'pending' };
  if (policy.kind === 'critical_system') return deliverCritical(key, record, transport);
  if (policy.kind === 'critical_business' && await businessCapReached(receiverHash, now)) return { skipped: true, reason: 'daily_cap' };
  const { NotificationDelivery } = require('../models');
  let row;
  try { row = await NotificationDelivery.create(record); }
  catch (err) {
    if (err.name !== 'SequelizeUniqueConstraintError') throw err;
    // 同键已有行：sent / pending / unknown 一律去重（unknown 是超时，可能已送达，不重发）；
    // 只有 failed（POPO 明确回了错误码，肯定没送到）允许重试；这里不改变调度侧重试策略。
    const existing = await NotificationDelivery.findOne({ where: { key } });
    if (!existing || existing.status !== 'failed') return { skipped: true, reason: 'deduplicated' };
    // 两个调用可以同时 SELECT 到 failed；必须由数据库原子领取，不能凭旧快照外发。
    const [claimed] = await NotificationDelivery.update(
      { status: 'pending', error_code: null },
      { where: { key, status: 'failed' } },
    );
    if (claimed !== 1) return { skipped: true, reason: 'deduplicated' };
    row = existing;
  }
  try {
    const result = await transport();
    await NotificationDelivery.update(
      { status: 'sent', message_id: result.messageId || null, error_code: null },
      { where: { key, status: 'pending' } },
    );
    return result;
  } catch (err) {
    await NotificationDelivery.update(
      { status: err.popoCode ? 'failed' : 'unknown', error_code: String(err.popoCode || err.code || 'transport_error') },
      { where: { key, status: 'pending' } },
    );
    throw err;
  }
}
/** 该收件人今天的日报外发是否「明确失败」（有 failed 账本行）。用于工作日报补发判定。 */
async function hasFailedDailySummary(receiver, now = new Date()) {
  receiver = String(receiver || '').trim().toLowerCase();
  if (!receiver) return false;
  const clock = businessClock(now);
  const key = hash(`daily_summary:${hash(receiver)}:${clock.day}`);
  const { NotificationDelivery } = require('../models');
  const row = await NotificationDelivery.findOne({ where: { key }, attributes: ['status'], raw: true });
  return !!row && row.status === 'failed';
}
module.exports = { canDeliver, deliver, businessClock, hasFailedDailySummary, BUSINESS_DAILY_CAP };
