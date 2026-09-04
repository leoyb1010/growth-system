const schedulerEngine = require('node-cron');
const { ScheduledRun } = require('../models');
const { todayString } = require('../utils/businessDate');
const inFlight = new Map();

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
  return schedulerEngine.schedule(pattern, () => runOnce(pattern, callback)
    .catch(err => console.error(`[定时任务 ${pattern}] 执行失败:`, err.message)), options);
}
module.exports = { schedule, runOnce };
