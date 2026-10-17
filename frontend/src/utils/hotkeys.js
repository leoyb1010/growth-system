import { useEffect, useRef } from 'react';

/**
 * 快捷键作用域栈（2026-10 · 借 react-hotkeys-hook 的 scope 思想，自写不引依赖）
 * ------------------------------------------------------------------
 * 以前 keydown 散在 Layout、今日更新抽屉、周报画布三处，各自判断「现在该不该响应」：
 * 弹层开着时按 ⌥W 照样开关盯盘栏，按 ⌘\ 照样收侧栏 —— 页面级快捷键穿透到了弹层底下。
 *
 * 规则：
 *   · 每个快捷键挂在一个作用域上（默认 'page'）；栈顶作用域的快捷键才响应。
 *   · 抽屉 / 帮助面板这类自己有快捷键的浮层打开时 pushScope('xxx')，关掉时弹出。
 *   · 任何 antd 弹层 / 抽屉 / ⌘K 面板开着（DOM 上可见）时，'page' 作用域自动停用 ——
 *     不需要每个弹层都来登记，41 个 SurfaceModal 一个不用改。
 *   · global: true 的快捷键（⌘K）不受作用域限制。
 *   · 焦点在输入框 / 可编辑区里时默认不响应（allowInInput 显式放行，如 ⌘↵ 保存）。
 * 注册表同时是「快捷键帮助」面板（? 键）的数据源：面板列出的就是此刻真正生效的那些。
 */

const stack = ['page'];
const registry = new Map();
const listeners = new Set();
let seq = 0;
let installed = false;

function emit() { for (const fn of listeners) fn(); }

/** 可见的弹层：antd Modal 关闭后 wrap 仍在 DOM 里但 display:none；Drawer 关闭后去掉 -open */
export function isLayerOpen(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return false;
  if (doc.querySelector('.cp-mask, .ant-drawer-open')) return true;
  for (const w of doc.querySelectorAll('.ant-modal-wrap')) {
    if (w.style.display !== 'none') return true;
  }
  return false;
}

export function isEditableTarget(el) {
  if (!el || !el.tagName) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || !!el.isContentEditable;
}

export function currentScope() { return stack[stack.length - 1]; }

/** 压入一个作用域，返回弹出函数（幂等，且只弹自己 —— 嵌套关闭顺序乱了也不会弹错） */
export function pushScope(name) {
  const token = `${name}#${++seq}`;
  stack.push(token);
  emit();
  let popped = false;
  return () => {
    if (popped) return;
    popped = true;
    const i = stack.lastIndexOf(token);
    if (i > 0) stack.splice(i, 1);
    emit();
  };
}

const scopeName = (token) => String(token).replace(/#\d+$/, '');

export function isHotkeyActive(h, doc) {
  if (h.global) return true;
  if (h.scope !== scopeName(currentScope())) return false;
  if (h.scope === 'page' && isLayerOpen(doc)) return false;
  return true;
}

export function dispatchKey(e) {
  if (e.defaultPrevented) return false;
  const editing = isEditableTarget(e.target);
  for (const h of [...registry.values()].reverse()) {
    if (!h.handler || !h.match) continue;
    if (editing && !h.allowInInput) continue;
    if (!isHotkeyActive(h, e.target && e.target.ownerDocument)) continue;
    if (!h.match(e)) continue;
    h.handler(e);
    return true;
  }
  return false;
}

function install() {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('keydown', dispatchKey);
}

/**
 * 注册一个快捷键，返回注销函数。
 * @param {object} h
 * @param {string} h.keys      帮助面板里显示的按键，如「⌘K」
 * @param {string} h.desc      说明
 * @param {string} [h.group]   帮助面板分组（默认「全局」）
 * @param {string} [h.scope]   作用域，默认 'page'
 * @param {boolean} [h.global] 不受作用域限制
 * @param {boolean} [h.allowInInput]
 * @param {(e: KeyboardEvent) => boolean} [h.match]  不给就只进帮助面板（例如 iframe 内部自己处理的键）
 * @param {(e: KeyboardEvent) => void} [h.handler]
 */
export function registerHotkey(h) {
  const id = `hk${++seq}`;
  registry.set(id, { scope: 'page', group: '全局', ...h, id });
  install();
  emit();
  return () => { if (registry.delete(id)) emit(); };
}

/** 帮助面板用：按分组列出此刻已注册的快捷键（同组同键去重） */
export function listHotkeys() {
  const groups = new Map();
  for (const h of registry.values()) {
    if (!h.keys) continue;
    const g = groups.get(h.group) || [];
    if (!g.some((x) => x.keys === h.keys)) g.push({ keys: h.keys, desc: h.desc, scope: h.scope, global: !!h.global });
    groups.set(h.group, g);
  }
  return [...groups.entries()].map(([group, items]) => ({ group, items }));
}

export function subscribeHotkeys(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/**
 * 组件里注册一组快捷键。handler 走 ref，调用方不必 useCallback；
 * 只有 enabled 或按键定义（keys/scope）变化才重新登记。
 */
export function useHotkeys(defs, enabled = true) {
  const ref = useRef(defs);
  ref.current = defs;
  const sig = enabled ? defs.map((d) => `${d.scope || 'page'}|${d.keys}|${d.global ? 1 : 0}`).join(',') : '';
  useEffect(() => {
    if (!enabled) return undefined;
    const offs = ref.current.map((d, i) => registerHotkey({
      ...d,
      match: d.match ? (e) => ref.current[i] && ref.current[i].match(e) : undefined,
      handler: d.handler ? (e) => ref.current[i] && ref.current[i].handler(e) : undefined,
    }));
    return () => offs.forEach((off) => off());
    // sig 概括了 defs 的结构；handler/match 走 ref 取最新
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, sig]);
}

/** 浮层打开期间压一个作用域 */
export function useHotkeyScope(name, active) {
  useEffect(() => (active ? pushScope(name) : undefined), [name, active]);
}

export const __private = {
  reset() { stack.splice(1); registry.clear(); emit(); },
  stack,
};
