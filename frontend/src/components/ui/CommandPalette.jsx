import React, { useEffect, useMemo, useRef, useState } from 'react';

import { api } from '../../hooks/useAuth';
import LedgerIcon from './LedgerIcon';
import useReducedMotion from '../../hooks/useReducedMotion';
import { orderCommands, pushRecent, readRecent } from '../../utils/commandPalette';

/**
 * ⌘K 命令面板（视觉升级二期）
 * ------------------------------------------------------------------
 * 替代原来的「全局搜索」Modal（那个还带着 blue/green/orange/purple 预设色标签）。
 * 顶部悬浮的 L3 玻璃面板：输入即搜；没输入时列出页面命令；↑↓ 选择、Enter 执行、Esc 关闭。
 * 命令来源：导航项（跳页）+ 若干动作；搜索走 /search 接口（项目 / 指标 / 月度 / 成果）。
 * 玻璃只出现在这里和副驾驶这类浮层——数据卡永远不用玻璃。
 *
 * 2026-09-23 v1.101.0：
 *   · 退场：关闭时向上收起 120ms（旧实现直接 return null，瞬间消失）；
 *   · 搜索竞态：只认最新一次请求的结果（旧实现慢的旧请求后到会覆盖新输入的结果）；
 *   · 键盘与读屏：Tab 不再跳出面板；输入框是 combobox，当前项用 aria-activedescendant 报给读屏；
 *     方向键选到可视区外时列表跟着滚；关闭后焦点回到打开前的位置。
 * 2026-10：拼音首字母 / 全拼别名（utils/commandPalette 手工别名表，jyyc → 经营预测）；
 *   最近用过的命令置顶（localStorage，读写都包 try，存储被禁时退回原顺序）。
 */
export default function CommandPalette({ open, onClose, commands = [] }) {
  const reduce = useReducedMotion();
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [idx, setIdx] = useState(0);
  const [recent, setRecent] = useState(() => readRecent());
  // 挂载与退场：open 变假后再留 120ms 播收起动画
  const [mounted, setMounted] = useState(open);
  const [leaving, setLeaving] = useState(false);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const timerRef = useRef(0);
  const seqRef = useRef(0);
  const returnFocusRef = useRef(null);
  // 选中的是「跳页」：面板直接收掉、不播退场 —— 切页过渡会接管画面，两段动画叠在一起反而发虚
  const skipExitRef = useRef(false);

  useEffect(() => {
    if (open) {
      setRecent(readRecent());
      returnFocusRef.current = typeof document !== 'undefined' ? document.activeElement : null;
      setMounted(true); setLeaving(false);
      const t = setTimeout(() => inputRef.current?.focus(), 30);
      return () => clearTimeout(t);
    }
    setQ(''); setResults([]); setIdx(0); setLoading(false);
    seqRef.current += 1;   // 作废在途请求
    if (!mounted) return undefined;
    const back = returnFocusRef.current;
    if (back && typeof back.focus === 'function' && document.contains(back)) {
      try { back.focus({ preventScroll: true }); } catch (e) { /* 元素已不可聚焦 */ }
    }
    if (reduce || skipExitRef.current) { skipExitRef.current = false; setMounted(false); return undefined; }
    setLeaving(true);
    const t = setTimeout(() => { setMounted(false); setLeaving(false); }, 120);
    return () => clearTimeout(t);
    // mounted 只用于判断是否需要退场，不参与重跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, reduce]);

  // 输入防抖 180ms 再搜，避免每个字都打接口；只认最新一次请求的结果
  useEffect(() => {
    if (!open) return undefined;
    clearTimeout(timerRef.current);
    const v = q.trim();
    const seq = ++seqRef.current;
    if (!v) { setResults([]); setLoading(false); return undefined; }
    setLoading(true);
    timerRef.current = setTimeout(async () => {
      let next = [];
      try {
        const res = await api.get('/search', { params: { q: v } });
        next = res.code === 0 && Array.isArray(res.data) ? res.data : [];
      } catch (e) { next = []; }
      if (seq !== seqRef.current) return;
      setResults(next);
      setLoading(false);
    }, 180);
    return () => clearTimeout(timerRef.current);
  }, [q, open]);

  // 命令按输入过滤；无输入时全部命令；有输入时命令在前、搜索结果在后
  const items = useMemo(() => {
    const v = q.trim().toLowerCase();
    const cmds = orderCommands(commands, v, recent)
      .map((c) => ({ kind: 'cmd', key: `cmd:${c.key}`, cmdKey: c.key, recent: !!c.recent, label: c.label, sub: c.desc || '', run: c.run }));
    const hits = results.map((r, i) => ({ kind: 'hit', key: `hit:${r.type}:${r.id || i}`, label: r.title, sub: [r.typeLabel, r.subtitle, r.meta].filter(Boolean).join(' · '), run: () => r.url }));
    return [...cmds.slice(0, v ? 6 : 12), ...hits];
  }, [q, commands, results, recent]);

  useEffect(() => { setIdx(0); }, [items.length, q]);

  // 当前项滚入可视区（↑↓ 选到列表外时不再「看不见自己选中了谁」）
  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector(`[data-cp-index="${idx}"]`);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [idx, open]);

  const runItem = (it) => {
    if (!it) return;
    if (it.kind === 'cmd') pushRecent(it.cmdKey);
    const r = it.run && it.run();
    if (typeof r === 'string') skipExitRef.current = true;
    onClose(typeof r === 'string' ? r : null);
  };

  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(items.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Home' && !q) { e.preventDefault(); setIdx(0); }
    else if (e.key === 'End' && !q) { e.preventDefault(); setIdx(Math.max(0, items.length - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); runItem(items[idx]); }
    else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    // 面板里唯一可聚焦的是输入框：Tab 留在面板内，不跳到底下被遮住的页面
    else if (e.key === 'Tab') { e.preventDefault(); }
  };

  // ESC 只挂在 input 上时，输入框一失焦（点面板空白处就会）ESC 就关不掉面板了，
  // 面板卡在屏幕上、看起来像卡死。挂到 document 上，捕获阶段先于其他处理。
  useEffect(() => {
    if (!open) return undefined;
    const onDocKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
      else if (e.key === 'Tab') { e.preventDefault(); inputRef.current?.focus(); }
    };
    document.addEventListener('keydown', onDocKey, true);
    return () => document.removeEventListener('keydown', onDocKey, true);
  }, [open, onClose]);

  if (!mounted) return null;
  const activeId = items[idx] ? `cp-opt-${idx}` : undefined;
  return (
    <div className={leaving ? 'cp-mask cp-leaving' : 'cp-mask'}
      onMouseDown={(e) => { if (e.target === e.currentTarget && open) onClose(); }} role="presentation">
      <div className="cp l3" role="dialog" aria-modal="true" aria-label="命令面板">
        <div className="cp-input">
          <LedgerIcon name="search" />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey}
            placeholder="搜项目 / 指标 / 月度重点 / 季度成果，或输入页面名（支持拼音首字母）跳转" aria-label="搜索或命令"
            role="combobox" aria-expanded="true" aria-controls="cp-listbox" aria-autocomplete="list"
            aria-activedescendant={activeId} readOnly={leaving} />
          <kbd>Esc</kbd>
        </div>
        <div className="cp-list" role="listbox" id="cp-listbox" ref={listRef} aria-label="命令与搜索结果">
          {items.length === 0 && (
            <div className="cp-empty" role="status">{loading ? '搜索中…' : (q.trim() ? '没有匹配的结果' : '输入关键词，或从下面选一个页面')}</div>
          )}
          {items.map((it, i) => (
            <div key={it.key} id={`cp-opt-${i}`} data-cp-index={i} role="option" aria-selected={i === idx}
              className={`cp-item ${i === idx ? 'cp-item-on' : ''} cp-item-${it.kind}`}
              onMouseEnter={() => setIdx(i)} onMouseDown={(e) => { e.preventDefault(); runItem(it); }}>
              <span className="cp-kind">{it.kind === 'cmd' ? (it.recent ? '最近' : '跳转') : '结果'}</span>
              <span className="cp-label">{it.label}</span>
              {it.sub ? <span className="cp-sub">{it.sub}</span> : null}
              {i === idx && <kbd>↵</kbd>}
            </div>
          ))}
        </div>
        <div className="cp-foot"><span>↑↓ 选择</span><span>↵ 打开</span><span>⌘K 随时唤起</span><span>? 快捷键</span></div>
      </div>
    </div>
  );
}
