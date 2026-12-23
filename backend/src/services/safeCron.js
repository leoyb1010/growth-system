const schedulerEngine = require('node-cron');
const { ScheduledRun } = require('../models');
const { todayString, getBusinessTimeZone } = require('../utils/businessDate');
const heartbeat = require('../utils/heartbeat');
const inFlight = new Map();
const retryTimers = new Map();
const registry = new Map();

// ---------------------------------------------------------------------------
// 运行状态（scheduled_runs.status）
//   running → done                         正常
//   running → failed → (5/10/20 分钟后自动重试，同一 run key) → done | dead
//   dead：重试用尽（共 1 + 3 次），当天不再执行，并推一次管理员告警（adminAlertService 节流）。
// 兼容（2026-10-17 §5.5）：
//   · failed 行 5 分钟后仍可被任何调用方（启动补偿等）重抢 —— 与旧语义一致；
//     重抢与自动重试都走「status + updated_at 条件更新」，同一时刻只有一个能拿到，不会重复执行。
//   · running 行 30 分钟未结束视为进程中途死掉，可被重抢（attempts 照样累加，满额即 dead）。
//   · options.retry === false 的调用方保持旧行为：失败只记 failed，不自动重试、不进 dead。
// 自动重试的计时器在进程内（unref），进程重启即丢；重启后由各任务的启动补偿按同一 key 接手。
// ---------------------------------------------------------------------------
const RUNNING_STALE_MS = 30 * 60000;
const FAILED_RECLAIM_MS = 5 * 60000;
const DEFAULT_RETRY_DELAYS_MS = [5, 10, 20].map((m) => m * 60000);
let retryDelaysMs = DEFAULT_RETRY_DELAYS_MS.slice();
const MAX_ERROR_LEN = 1000;

// 每个表达式对应的任务（心跳 slug + 体检页显示名）。表达式在生产里一对一；找不到时按表达式生成 slug。
const JOB_INFO = {
  '30 3 * * *': { slug: 'daily-cleanup', label: '每日清理与异地副本' },
  '0 18 * * 5': { slug: 'weekly-report-draft', label: '周报草稿' },
  '0 9 * * *': { slug: 'cps-daily', label: 'CPS 预警与哨兵' },
  '30 18 * * *': { slug: 'forecast-daily', label: '预测快照与告警评估' },
  '0 9 * * 1': { slug: 'forecast-weekly-digest', label: '经营预测周报' },
  '30 8 * * 1': { slug: 'project-health-batch', label: '项目体检批量' },
  '20 9 * * 1': { slug: 'opportunity-patrol', label: '商机巡查' },
  '0 10 * * 1': { slug: 'proactive-remind', label: '主动分析闭环提醒' },
  '45 18 * * 5': { slug: 'weekly-insight', label: '周度经营洞察' },
  '40 9 * * *': { slug: 'work-reminder', label: '工作日报' },
  '10 12,15 * * *': { slug: 'work-reminder-retry', label: '工作日报补发' },
};

function baseName(name) {
  return String(name || '').split('@')[0];
}

function jobInfo(name) {
  const base = baseName(name);
  if (JOB_INFO[base]) return JOB_INFO[base];
  const slug = `cron-${base.toLowerCase().replace(/\*/g, 'x').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}`.slice(0, 60);
  return { slug, label: base };
}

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

function errorText(err) {
  const msg = (err && (err.message || String(err))) || '未知错误';
  return String(msg).slice(0, MAX_ERROR_LEN);
}

function maxAttempts(options) {
  return options && options.retry === false ? Infinity : 1 + retryDelaysMs.length;
}

function alertDead(name, key, attempts, lastError) {
  const info = jobInfo(name);
  try {
    require('./adminAlertService')
      .notifyAdmin(`scheduled_run_dead:${info.slug}`, `定时任务重试用尽：${info.label}`,
        `${key} 已连续失败 ${attempts} 次，今天不再自动执行。\n最后错误：${lastError || '—'}\n请到体检页或 GET /api/system/scheduled-runs 查看。`)
      .catch((e) => console.error('[定时任务] 死信告警未送达:', e.message));
  } catch (e) {
    console.error('[定时任务] 死信告警未送达:', e.message);
  }
}

function scheduleRetry(key, name, callback, options, attempts) {
  if (options && options.retry === false) return;
  const delay = retryDelaysMs[attempts - 1];
  if (delay === undefined) return;
  clearTimeout(retryTimers.get(key));
  const timer = setTimeout(() => {
    retryTimers.delete(key);
    runKey(key, name, callback, { ...options, __retryOf: attempts })
      .catch((err) => console.error(`[定时任务 ${name}] 第 ${attempts + 1} 次执行失败:`, err.message));
  }, delay);
  if (typeof timer.unref === 'function') timer.unref();
  retryTimers.set(key, timer);
}

async function runKey(key, name, callback, options = {}) {
  if (inFlight.has(key)) return inFlight.get(key);
  const promise = (async () => {
    const startedAt = new Date();
    let attempts = 1;
    try {
      await ScheduledRun.create({ key, status: 'running', attempts: 1, started_at: startedAt });
    } catch (err) {
      if (err.name !== 'SequelizeUniqueConstraintError') throw err;
      const previous = await ScheduledRun.findByPk(key);
      if (!previous) return { skipped: true };
      const status = previous.status;
      if (status === 'done' || status === 'dead') return { skipped: true, status };
      const prevAttempts = Number(previous.attempts) || 0;
      const age = Date.now() - new Date(previous.updated_at).getTime();
      // 自动重试只认「我上次失败后没人动过」的那一行（attempts 未变），否则按普通重抢规则等够时间
      const retryClaim = status === 'failed' && options.__retryOf !== undefined && prevAttempts === options.__retryOf;
      if (!retryClaim && age < (status === 'failed' ? FAILED_RECLAIM_MS : RUNNING_STALE_MS)) return { skipped: true, status };
      const guard = { key, status, updated_at: previous.updated_at };
      if (prevAttempts >= maxAttempts(options)) {
        const lastError = previous.last_error || (status === 'running' ? '上次执行未结束（进程中途退出）' : null);
        const [marked] = await ScheduledRun.update({ status: 'dead', last_error: lastError }, { where: guard });
        if (marked) alertDead(name, key, prevAttempts, lastError);
        return { skipped: true, status: 'dead' };
      }
      const [claimed] = await ScheduledRun.update({
        status: 'running', attempts: prevAttempts + 1, started_at: startedAt, finished_at: null, duration_ms: null,
      }, { where: guard });
      if (!claimed) return { skipped: true };
      attempts = prevAttempts + 1;
    }
    const { slug } = jobInfo(name);
    heartbeat.start(slug);
    try {
      const result = await callback();
      const finishedAt = new Date();
      await ScheduledRun.update({ status: 'done', finished_at: finishedAt, duration_ms: finishedAt - startedAt }, { where: { key } });
      heartbeat.success(slug);
      return result;
    } catch (err) {
      const finishedAt = new Date();
      const lastError = errorText(err);
      const exhausted = attempts >= maxAttempts(options);
      await ScheduledRun.update({
        status: exhausted ? 'dead' : 'failed', finished_at: finishedAt, duration_ms: finishedAt - startedAt, last_error: lastError,
      }, { where: { key } }).catch((e) => console.error(`[定时任务 ${name}] 记录失败状态出错:`, e.message));
      heartbeat.fail(slug);
      if (exhausted && Number.isFinite(maxAttempts(options))) alertDead(name, key, attempts, lastError);
      else scheduleRetry(key, name, callback, options, attempts);
      throw err;
    }
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, promise);
  return promise;
}

/**
 * 按「名字:业务日」去重执行一次。启动补偿必须用与定时任务**同一个名字**调用（见 runName），
 * 这样补偿与定时点共用一把锁：当天已 done 的不再跑、正在跑的不并发、失败的走同一套重试/死信。
 *   cron.runOnce('30 3 * * *', runDailyCleanup)            // 一天一次的表达式，名字就是表达式本身
 *   cron.runOnce(cron.runName('10 12,15 * * *'), fn)        // 一天多次的表达式，名字带触发时段
 * 返回 callback 的结果；被去重跳过时返回 { skipped: true, status }。callback 抛错会原样抛出。
 * options.retry === false：失败不自动重试（保持旧语义）。
 */
async function runOnce(name, callback, options = {}) {
  return runKey(`${name}:${todayString()}`, name, callback, options);
}

function schedule(pattern, callback, options) {
  const info = jobInfo(pattern);
  registry.set(pattern, { pattern, timezone: (options && options.timezone) || getBusinessTimeZone(), ...info });
  const runOptions = options && options.retry === false ? { retry: false } : {};
  return schedulerEngine.schedule(pattern, () => runOnce(runName(pattern, new Date(), options && options.timezone), callback, runOptions)
    .catch(err => console.error(`[定时任务 ${pattern}] 执行失败:`, err.message)), options);
}

// ---------------------------------------------------------------------------
// 下次执行时间（只读展示用）：支持 5/6 段表达式的 * 、数字、a-b、列表、/n 步长。
// 时区偏移取起点时刻的值并视为窗口内不变（Asia/Shanghai 无夏令时）；8 天内找不到返回 null。
// ---------------------------------------------------------------------------
function parseField(field, min, max) {
  const out = new Set();
  for (const part of String(field).split(',')) {
    const [range, stepRaw] = part.split('/');
    const step = stepRaw === undefined ? 1 : Number(stepRaw);
    if (!Number.isInteger(step) || step < 1) return null;
    let lo; let hi;
    if (range === '*') { lo = min; hi = max; }
    else if (/^\d+-\d+$/.test(range)) { [lo, hi] = range.split('-').map(Number); }
    else if (/^\d+$/.test(range)) { lo = Number(range); hi = stepRaw === undefined ? lo : max; }
    else return null;
    if (lo < min || hi > max || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

function tzOffsetMs(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date);
  const by = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(Number(by.year), Number(by.month) - 1, Number(by.day), Number(by.hour), Number(by.minute), Number(by.second));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

function nextRunAt(pattern, from = new Date(), timeZone = getBusinessTimeZone()) {
  const fields = String(pattern || '').trim().split(/\s+/);
  const f = fields.length === 6 ? fields.slice(1) : fields;
  if (f.length !== 5) return null;
  const minute = parseField(f[0], 0, 59);
  const hour = parseField(f[1], 0, 23);
  const dom = parseField(f[2], 1, 31);
  const month = parseField(f[3], 1, 12);
  const dowRaw = parseField(f[4], 0, 7);
  if (!minute || !hour || !dom || !month || !dowRaw) return null;
  const dow = new Set([...dowRaw].map((d) => d % 7));
  const domAny = f[2] === '*';
  const dowAny = f[4] === '*';
  const offset = tzOffsetMs(from, timeZone);
  let t = Math.floor(from.getTime() / 60000) * 60000 + 60000;
  for (let i = 0; i < 8 * 24 * 60; i += 1, t += 60000) {
    const local = new Date(t + offset);
    if (!minute.has(local.getUTCMinutes()) || !hour.has(local.getUTCHours()) || !month.has(local.getUTCMonth() + 1)) continue;
    const domOk = dom.has(local.getUTCDate());
    const dowOk = dow.has(local.getUTCDay());
    const dayOk = domAny && dowAny ? true : domAny ? dowOk : dowAny ? domOk : (domOk || dowOk);
    if (dayOk) return new Date(t);
  }
  return null;
}

function splitKey(key) {
  const i = String(key).lastIndexOf(':');
  return i > 0 ? { name: key.slice(0, i), day: key.slice(i + 1) } : { name: key, day: null };
}

/** GET /api/system/scheduled-runs 的数据：最近 200 条 + 每个任务最近状态与下次执行时间 */
async function listScheduledRuns({ limit = 200, now = new Date() } = {}) {
  const rows = await ScheduledRun.findAll({ order: [['updated_at', 'DESC']], limit });
  const runs = rows.map((r) => {
    const { name, day } = splitKey(r.key);
    const info = jobInfo(name);
    return {
      key: r.key, name, day, slug: info.slug, label: info.label,
      status: r.status, attempts: r.attempts, last_error: r.last_error,
      started_at: r.started_at, finished_at: r.finished_at, duration_ms: r.duration_ms,
      created_at: r.created_at, updated_at: r.updated_at,
    };
  });
  const tasks = new Map();
  for (const entry of registry.values()) {
    tasks.set(entry.pattern, {
      pattern: entry.pattern, slug: entry.slug, label: entry.label, timezone: entry.timezone, registered: true,
      next_run_at: nextRunAt(entry.pattern, now, entry.timezone), last: null,
    });
  }
  for (const run of runs) {
    const pattern = baseName(run.name);
    if (!tasks.has(pattern)) {
      const info = jobInfo(pattern);
      tasks.set(pattern, { pattern, slug: info.slug, label: info.label, timezone: getBusinessTimeZone(), registered: false, next_run_at: nextRunAt(pattern, now), last: null });
    }
    const task = tasks.get(pattern);
    if (!task.last) task.last = run;
  }
  return {
    generated_at: now,
    retry_policy: { delays_minutes: retryDelaysMs.map((ms) => ms / 60000), max_attempts: 1 + retryDelaysMs.length },
    tasks: [...tasks.values()],
    runs,
  };
}

module.exports = {
  schedule, runOnce, runName, listScheduledRuns, nextRunAt,
  __private: {
    firesOncePerDay, slotOf, runName, jobInfo, parseField, splitKey,
    setRetryDelays(list) { retryDelaysMs = Array.isArray(list) ? list.slice() : DEFAULT_RETRY_DELAYS_MS.slice(); },
    pendingRetries: () => retryTimers.size,
    cancelRetries() { for (const t of retryTimers.values()) clearTimeout(t); retryTimers.clear(); },
    registry,
  },
};
