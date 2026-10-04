/**
 * 告警记忆：同一件事不反复提醒。
 *  - 指纹：一条异动的稳定身份（范围 + 指标族 + 类型 + 方向），与当天数值无关；
 *  - 已提醒：近 RESURFACE_DAYS 个工作日内以「新增」身份提醒过的指纹，期间只计入「持续中」，
 *    过了窗口仍未恢复则再以新增身份提醒一次，避免长期问题被彻底静音；
 *  - 静音：用户在通知上点了「稍后提醒」或「误报」，对应指纹在期限内同样只计入「持续中」。
 */
const { Op } = require('sequelize');
const moment = require('moment');
const { formatDateInTimeZone } = require('../utils/businessDate');
const { isWorkday, previousWorkday } = require('../utils/cnHolidays');

const businessDayStart = (day) => new Date(Date.parse(`${day}T00:00:00+08:00`));

const RESURFACE_DAYS = 7;
const MUTE_DAYS = { snooze: 3, false_alarm: 14 };
const FAMILY = {
  new_sign_count: 'new_sign', new_sign_amount: 'new_sign',
  renewal_count: 'renewal', renewal_amount: 'renewal',
  new_refund_count: 'new_refund', new_refund_amount: 'new_refund',
};

function sentinelFingerprint(a) {
  return `sentinel:${a.scope}|${FAMILY[a.metric] || a.metric}|${a.kind || 'spike'}|${a.direction}`;
}
const staleFingerprint = (s) => `sentinel:stale|${s.channel_id ?? s.channel}`;
const blankFingerprint = (b) => `sentinel:blank|${b.metric}`;

function parseData(row) {
  try { return JSON.parse(row.data_json || '{}') || {}; } catch { return {}; }
}

async function activeMuteKeys(userId, now = new Date()) {
  if (!userId) return new Set();
  const { NotificationMute } = require('../models');
  const rows = await NotificationMute.findAll({
    where: { user_id: userId, until: { [Op.gt]: now } }, attributes: ['mute_key'], raw: true,
  }).catch(() => []);
  return new Set(rows.map((r) => r.mute_key));
}

/**
 * 今天之前、近 RESURFACE_DAYS 个工作日里以「新增」身份提醒过的哨兵指纹，并上当前静音。
 * 按工作日计窗：长假之后，节前刚提醒过的问题不会因为放了几天假就整批重新冒出来。
 * 只认工作日落下的通知：周末与节假日的站内通知没有随日报送达，节后第一份日报仍要把它们当新增。
 */
async function knownSentinelFingerprints(userId, now = new Date()) {
  const known = await activeMuteKeys(userId, now);
  if (!userId) return known;
  const { Notification } = require('../models');
  const today = formatDateInTimeZone(now);
  let windowStart = today;
  for (let i = 0; i < RESURFACE_DAYS; i++) windowStart = previousWorkday(windowStart);
  const rows = await Notification.findAll({
    where: {
      user_id: userId,
      type: 'cps_alert',
      created_at: { [Op.gte]: businessDayStart(windowStart), [Op.lt]: businessDayStart(today) },
      data_json: { [Op.like]: '%"new_fingerprints"%' },
    },
    attributes: ['data_json', 'created_at'],
  }).catch(() => []);
  for (const row of rows) {
    const day = formatDateInTimeZone(row.created_at);
    if (!day || !isWorkday(day)) continue;
    for (const fp of parseData(row).new_fingerprints || []) known.add(fp);
  }
  return known;
}

/** 把一组条目按指纹分成「新增」与「持续中」。 */
function splitByMemory(items, fingerprintOf, known) {
  const fresh = []; const ongoing = [];
  for (const item of items) (known && known.has(fingerprintOf(item)) ? ongoing : fresh).push(item);
  return { fresh, ongoing };
}

async function muteKeys(userId, keys, reason, now = new Date()) {
  const days = MUTE_DAYS[reason];
  const uniq = [...new Set((keys || []).filter((k) => typeof k === 'string' && k && k.length <= 160))];
  if (!days || !uniq.length) return null;
  const { NotificationMute } = require('../models');
  const until = moment(now).add(days, 'days').toDate();
  for (const key of uniq) {
    // eslint-disable-next-line no-await-in-loop
    const [row, created] = await NotificationMute.findOrCreate({
      where: { user_id: userId, mute_key: key }, defaults: { until, reason },
    });
    // eslint-disable-next-line no-await-in-loop
    if (!created) await row.update({ until, reason });
  }
  return until;
}

module.exports = {
  RESURFACE_DAYS, MUTE_DAYS,
  sentinelFingerprint, staleFingerprint, blankFingerprint,
  activeMuteKeys, knownSentinelFingerprints, splitByMemory, muteKeys,
};
