const schedulerEngine = require('node-cron');
const { ScheduledRun } = require('../models');
const { todayString, getBusinessTimeZone } = require('../utils/businessDate');
const inFlight = new Map();

// 去重键粒度（2026-09-23 v1.101.0）：
// 一天只触发一次的表达式（分、时都是单个整数）按「表达式:业务日」去重即可；
// 一天触发多次的（如日报补发 '10 12,15 * * 1-5'）必须再按触发时段区分 ——
// 否则 12:10 跑完记 done，15:10 那轮就在 runOnce 里被当成重复吞掉，
// 第九轮审计设计的「两次补发」实际只剩一次，POPO 冷启动故障拖过 12:10 当天就静默不发。
function firesOncePerDay(pattern) {
  const fields = String(pattern || '').trim().split(/\s+/);
  const [minute, hour] = fields.length === 6 ? fields.slice(1) : fields;
  const secondOk = fields.length !== 6 || /^\d+$/.test(fields[0]);
  return secondOk && /^\d+$/.test(minute || '') && /^\d+$/.test(hour || '');
}

function slotOf(date = new Date(), timeZone = getBusinessTimeZone()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const by = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${by.hour}:${by.minute}`;
}

function runName(pattern, date = new Date(), timeZone) {
  return firesOncePerDay(pattern) ? pattern : `${pattern}@${slotOf(date, timeZone || getBusinessTimeZone())}`;
}

// 当前任务均每日最多一轮。补跑时按当前业务日合并，避免唤醒后把多日任务同时外发。
async function runOnce(name, callback) {
  const key = `${name}:${todayString()}`;
  if (inFlight.has(key)) return inFlight.get(key);
  const promise = (async () => {
    try { await ScheduledRun.create({ key, status: 'running' }); }
    catch (err) {
      if (err.name !== 'SequelizeUniqueConstraintError') throw err;
      const previous = await ScheduledRun.findByPk(key);
      const age = Date.now() - new Date(previous.updated_at).getTime();
      if (previous.status === 'done' || age < (previous.status === 'failed' ? 5 : 30) * 60000) return { skipped: true };
      const [claimed] = await ScheduledRun.update({ status: 'running' }, { where: { key, status: previous.status, updated_at: previous.updated_at } });
      if (!claimed) return { skipped: true };
    }
    try {
      const result = await callback();
      await ScheduledRun.update({ status: 'done' }, { where: { key } });
      return result;
    } catch (err) {
      await ScheduledRun.update({ status: 'failed' }, { where: { key } });
      throw err;
    }
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, promise);
  return promise;
}
function schedule(pattern, callback, options) {
  return schedulerEngine.schedule(pattern, () => runOnce(runName(pattern, new Date(), options && options.timezone), callback)
    .catch(err => console.error(`[定时任务 ${pattern}] 执行失败:`, err.message)), options);
}
module.exports = { schedule, runOnce, __private: { firesOncePerDay, slotOf, runName } };
