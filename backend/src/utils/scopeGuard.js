/**
 * 数据范围全局守卫（2026-10 M2，先只记日志）
 * ------------------------------------------------------------------
 * 给有数据范围的模型挂 beforeFind / beforeCount：查询的 where 上没有 scopeWhere 打的范围标记、
 * 也没有显式 `systemBypass: '<理由>'` 时，记一次「裸查询」——进程内计数（按模型 + 调用栈首帧聚合）+ 节流日志。
 *
 * 模式（env SCOPE_GUARD_MODE）：
 *   off     不检查；
 *   warn    默认。只计数与记日志，**绝不抛错、不改变查询**；
 *   enforce 裸查询直接抛错（实现了但默认不开；观察 ≥2 周零命中后单独一个版本再切）。
 *
 * 性能：每次查询只做常数时间检查（两三次属性读取）；调用栈只在每个模型第 1 次及之后每 SAMPLE_EVERY 次采样一次，
 * 所以「按首帧聚合」的数字是采样数，模型总数是精确数。
 *
 * 标记怎么来：utils/scopeWhere 的 scopedWhere / markScoped（applyDataScope 注入的 req.dataScope.where 已带标记）。
 * 系统内部查询（cron、日报、预测、导出、AI 上下文）要显式写 `systemBypass: '理由'`，逐步把计数压到零。
 * 只看顶层 where 与顶层 Op.and 数组里的前几项；include 里的 where 不看（守卫是观测工具，不是第二套权限）。
 */
const { Op } = require('sequelize');
const { SCOPE_MARK } = require('./scopeWhere');

const MODES = new Set(['off', 'warn', 'enforce']);
const SAMPLE_EVERY = 50;
const LOG_THROTTLE_MS = 10 * 60 * 1000;
const MAX_FRAMES_PER_MODEL = 50;

let modeOverride = null;
const state = { since: new Date().toISOString(), total: 0, bypassed: 0, models: new Map() };
const lastLoggedAt = new Map();
const installed = new WeakSet();

function mode() {
  const m = modeOverride || String(process.env.SCOPE_GUARD_MODE || 'warn').trim().toLowerCase();
  return MODES.has(m) ? m : 'warn';
}

function hasScopeMark(where) {
  if (!where || typeof where !== 'object') return false;
  if (where[SCOPE_MARK] === true) return true;
  const and = where[Op.and];
  if (Array.isArray(and)) {
    for (let i = 0; i < and.length && i < 4; i++) {
      if (and[i] && typeof and[i] === 'object' && and[i][SCOPE_MARK] === true) return true;
    }
  }
  return false;
}

function hasBypass(options) {
  const reason = options && options.systemBypass;
  return typeof reason === 'string' && reason.trim().length >= 2;
}

/** 调用栈里第一个业务帧（跳过 node_modules、node 内部与本文件），形如 src/controllers/x.js:12 */
function firstAppFrame(stack) {
  const lines = String(stack || '').split('\n').slice(1);
  for (const line of lines) {
    if (line.includes('node_modules') || line.includes('node:') || line.includes('scopeGuard.js')) continue;
    const m = line.match(/\(?((?:\/|[A-Za-z]:\\)[^():]+):(\d+):\d+\)?\s*$/);
    if (!m) continue;
    const file = m[1].replace(/\\/g, '/');
    const idx = file.lastIndexOf('/src/');
    return `${idx >= 0 ? file.slice(idx + 1) : file.split('/').slice(-2).join('/')}:${m[2]}`;
  }
  return 'unknown';
}

function record(modelName, hook) {
  state.total += 1;
  let entry = state.models.get(modelName);
  if (!entry) { entry = { count: 0, frames: new Map() }; state.models.set(modelName, entry); }
  entry.count += 1;
  if (entry.count !== 1 && entry.count % SAMPLE_EVERY !== 0) return null;
  const frame = firstAppFrame(new Error().stack);
  if (entry.frames.has(frame) || entry.frames.size < MAX_FRAMES_PER_MODEL) entry.frames.set(frame, (entry.frames.get(frame) || 0) + 1);
  const key = `${modelName}|${frame}`;
  const now = Date.now();
  if (process.env.NODE_ENV !== 'test' && now - (lastLoggedAt.get(key) || 0) >= LOG_THROTTLE_MS) {
    lastLoggedAt.set(key, now);
    console.warn(`[范围守卫] ${modelName}.${hook} 未经数据范围（无 scopeWhere 标记、无 systemBypass）：${frame}（该模型累计 ${entry.count} 次）`);
  }
  return frame;
}

function check(modelName, hook, options) {
  const m = mode();
  if (m === 'off') return;
  if (hasBypass(options)) { state.bypassed += 1; return; }
  if (hasScopeMark(options && options.where)) return;
  record(modelName, hook);
  if (m === 'enforce') {
    const err = new Error(`数据范围守卫：${modelName} 的查询未经 scopeWhere 收窄，也没有声明 systemBypass`);
    err.code = 'SCOPE_GUARD';
    err.scopeError = true;
    throw err;
  }
}

/** 给模型挂守卫钩子；重复调用幂等。models: { Name: Model } */
function install(models) {
  for (const [name, model] of Object.entries(models || {})) {
    if (!model || typeof model.addHook !== 'function' || installed.has(model)) continue;
    installed.add(model);
    model.addHook('beforeFind', 'scopeGuard', (options) => check(name, 'find', options));
    model.addHook('beforeCount', 'scopeGuard', (options) => check(name, 'count', options));
  }
}

function snapshot() {
  return {
    mode: mode(),
    since: state.since,
    total: state.total,
    bypassed: state.bypassed,
    sample_every: SAMPLE_EVERY,
    models: [...state.models.entries()]
      .map(([model, e]) => ({
        model,
        count: e.count,
        frames: [...e.frames.entries()].map(([frame, sampled]) => ({ frame, sampled })).sort((a, b) => b.sampled - a.sampled),
      }))
      .sort((a, b) => b.count - a.count),
  };
}

function reset() {
  state.since = new Date().toISOString();
  state.total = 0;
  state.bypassed = 0;
  state.models.clear();
  lastLoggedAt.clear();
}

module.exports = {
  install, snapshot, mode, hasScopeMark,
  _internal: { check, firstAppFrame, reset, setMode: (m) => { modeOverride = m; }, SAMPLE_EVERY },
};
