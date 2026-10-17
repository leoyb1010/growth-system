/**
 * 通知节流落库（2026-10 通知改造 §5.1，迁移 026b）
 * ------------------------------------------------------------------
 * 以前 notificationService / adminAlertService 各有一张进程内 Map：pm2 一重启就清零，
 * 「刚报过的故障」重启后立刻再报一遍——而重启往往正是故障发生的时刻。
 *
 * 现在节流戳落在 notification_deliveries（category=throttle:<scope>，window_until=窗口截止）：
 *  - 行主键 = sha256(throttle:<scope>:<key>)，每个节流键只占一行，反复复用，不随时间增长；
 *  - 领取用一条带条件的 UPDATE（window_until <= now 才能改）或 INSERT（唯一主键兜并发），
 *    两个并发调用只有一个能拿到发送权；
 *  - 进程内 Map 仍保留做一级缓存，并在数据库不可用时兜底（数据库挂了恰恰要能告警：失败开放，
 *    行为退化成改造前的进程内节流，绝不因为记账失败把告警吞掉）。
 */
const crypto = require('crypto');
const { Op } = require('sequelize');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
// 数据库忙/锁死时不能把告警卡住：记账超过这个时长就按「数据库不可用」处理
const DB_TIMEOUT_MS = Number(process.env.NOTIFY_THROTTLE_DB_TIMEOUT_MS) > 0 ? Number(process.env.NOTIFY_THROTTLE_DB_TIMEOUT_MS) : 3000;
function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`节流记账超时 ${ms}ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function createThrottle(scope) {
  const memo = new Map(); // rowKey → 窗口截止（ms）
  const category = `throttle:${scope}`.slice(0, 32);
  const receiverHash = sha(category);
  const model = () => require('../models').NotificationDelivery;

  function remember(rowKey, until) {
    memo.set(rowKey, until);
    if (memo.size > 500) {
      const now = Date.now();
      for (const [k, t] of memo) { if (t <= now) memo.delete(k); }
    }
  }

  /**
   * 尝试领取发送权。返回 true = 本次可以发（并已占住 windowMs 窗口）；false = 窗口内，跳过。
   */
  async function claim(key, windowMs, now = Date.now(), meta = {}) {
    if (!key) return true;
    const rowKey = sha(`${category}:${key}`);
    if ((memo.get(rowKey) || 0) > now) return false;
    const until = new Date(now + windowMs);
    try {
      return await withTimeout(claimInDb(rowKey, until, now, meta), DB_TIMEOUT_MS);
    } catch (err) {
      // 数据库不可用：退回进程内节流（失败开放）
      console.error(`[节流] ${category} 落库失败，退回进程内节流:`, err.message);
      remember(rowKey, until.getTime());
      return true;
    }
  }

  async function claimInDb(rowKey, until, now, meta) {
    const M = model();
    const [n] = await M.update(
      { window_until: until, status: 'pending', error_code: null },
      { where: { key: rowKey, [Op.or]: [{ window_until: null }, { window_until: { [Op.lte]: new Date(now) } }] } },
    );
    if (n === 1) { remember(rowKey, until.getTime()); return true; }
    const existing = await M.findOne({ where: { key: rowKey }, attributes: ['window_until'], raw: true });
    if (existing) {
      // 条件 UPDATE 没改到 = 窗口仍有效（或刚被另一个调用领走）：都算节流中
      const t = existing.window_until ? new Date(existing.window_until).getTime() : 0;
      if (t > now) remember(rowKey, t);
      return false;
    }
    try {
      await M.create({
        key: rowKey, receiver_hash: receiverHash, category, status: 'pending', window_until: until,
        digest_key: meta && meta.digest_key ? String(meta.digest_key).slice(0, 80) : null,
      });
      remember(rowKey, until.getTime());
      return true;
    } catch (err) {
      if (err && err.name === 'SequelizeUniqueConstraintError') return false;
      throw err;
    }
  }

  /** 把窗口改成 now + ms（例：外发失败后 5 分钟可重试），并记下状态。 */
  async function setWindow(key, ms, status = 'failed', now = Date.now()) {
    if (!key) return;
    const rowKey = sha(`${category}:${key}`);
    const until = new Date(now + ms);
    remember(rowKey, until.getTime());
    try {
      await withTimeout(model().update({ window_until: until, status }, { where: { key: rowKey } }), DB_TIMEOUT_MS);
    } catch (err) {
      console.error(`[节流] ${category} 回写失败(已忽略):`, err.message);
    }
  }

  async function markSent(key) {
    if (!key) return;
    try {
      await withTimeout(model().update({ status: 'sent' }, { where: { key: sha(`${category}:${key}`) } }), DB_TIMEOUT_MS);
    } catch (e) { /* 记账失败不影响发送 */ }
  }

  return { claim, setWindow, markSent, _memo: memo, _rowKey: (key) => sha(`${category}:${key}`) };
}

module.exports = { createThrottle };
