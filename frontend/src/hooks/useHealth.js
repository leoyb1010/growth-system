import { useEffect, useState } from 'react';

/**
 * /health 探针 —— 全站共用一个轮询（2026-09-06 R1 系统能力优化）
 * ------------------------------------------------------------------
 * 顶栏心跳点与主控台状态条此前各开一个定时器（30s + 60s）打同一个 /health，
 * 一个页面两路探针、两套"可写/只读"判断。这里收成模块级单例：
 * 第一个订阅者挂载时开始 30s 轮询，最后一个卸载时停；所有订阅者拿同一份结果
 * （含实测往返毫秒），页面切换不重复起跑。/health 不在 /api 限流内，但也没必要打两遍。
 */
const PERIOD = 30000;
let state = { ok: true, text: '数据库可写', ms: null, checkedAt: 0, pending: true };
const subs = new Set();
let timer = 0;
let inflight = false;

function emit() { subs.forEach((fn) => fn(state)); }

const TIMEOUT = 8000;

async function ping() {
  if (inflight) return;
  inflight = true;
  const t0 = performance.now();
  // 8 秒超时（2026-09-23）：旧实现没有超时，网络挂起时这次探测永不落地、inflight 永远为真，心跳点定格
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const kill = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUT) : 0;
  try {
    const r = await fetch('/health', { credentials: 'same-origin', signal: ctrl?.signal });
    const j = await r.json().catch(() => null);
    // 可写与否看 db_writable 本身：/health 在「前端产物缺失」等降级时也回 503，
    // 按 HTTP 状态判会把一个可写的库说成只读（2026-09-23）
    const writable = j?.data ? (j.data.db_writable !== false && j.data.db_reachable !== false) : r.ok;
    state = { ok: writable, text: writable ? '数据库可写' : '数据库只读，写入不可用', ms: Math.round(performance.now() - t0), checkedAt: Date.now(), pending: false };
  } catch (e) {
    state = { ok: false, text: '服务探测失败', ms: null, checkedAt: Date.now(), pending: false };
  } finally {
    if (kill) clearTimeout(kill);
    inflight = false;
    emit();
  }
}

// 后台标签页不探测（2026-09-23）：切回前台时结果已旧就立刻补一次
function start() {
  if (timer) return;
  if (Date.now() - state.checkedAt > PERIOD) ping();
  timer = setInterval(ping, PERIOD);
}
function stop() { if (timer) { clearInterval(timer); timer = 0; } }
function onVisibility() {
  if (!subs.size) return;
  if (document.hidden) stop(); else start();
}

function subscribe(fn) {
  subs.add(fn);
  if (subs.size === 1) {
    // 上一次结果还新鲜（<30s）就先复用，不为每个新订阅者立刻再打一次
    if (typeof document === 'undefined' || !document.hidden) start();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  }
  return () => {
    subs.delete(fn);
    if (subs.size === 0) {
      stop();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    }
  };
}

export default function useHealth() {
  const [snap, setSnap] = useState(state);
  useEffect(() => subscribe(setSnap), []);
  return snap;
}
