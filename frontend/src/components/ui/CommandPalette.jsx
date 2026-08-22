import React, { useEffect, useMemo, useRef, useState } from 'react';

import { api } from '../../hooks/useAuth';
import LedgerIcon from './LedgerIcon';

/**
 * ⌘K 命令面板（视觉升级二期）
 * ------------------------------------------------------------------
 * 替代原来的「全局搜索」Modal（那个还带着 blue/green/orange/purple 预设色标签）。
 * 顶部悬浮的 L3 玻璃面板：输入即搜；没输入时列出页面命令；↑↓ 选择、Enter 执行、Esc 关闭。
 * 命令来源：导航项（跳页）+ 若干动作；搜索走 /search 接口（项目 / 指标 / 月度 / 成果）。
 * 玻璃只出现在这里和副驾驶这类浮层——数据卡永远不用玻璃。
 */
export default function CommandPalette({ open, onClose, commands = [] }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [idx, setIdx] = useState(0);
  const inputRef = useRef(null);
  const timerRef = useRef(0);

  useEffect(() => {
    if (!open) { setQ(''); setResults([]); setIdx(0); return; }
    setTimeout(() => inputRef.current?.focus(), 30);
  }, [open]);

  // 输入防抖 180ms 再搜，避免每个字都打接口
  useEffect(() => {
    if (!open) return undefined;
    clearTimeout(timerRef.current);
    const v = q.trim();
    if (!v) { setResults([]); setLoading(false); return undefined; }
    setLoading(true);
    timerRef.current = setTimeout(async () => {
      try {
        const res = await api.get('/search', { params: { q: v } });
        setResults(res.code === 0 && Array.isArray(res.data) ? res.data : []);
      } catch (e) { setResults([]); }
      setLoading(false);
    }, 180);
    return () => clearTimeout(timerRef.current);
  }, [q, open]);

  // 命令按输入过滤；无输入时全部命令；有输入时命令在前、搜索结果在后
  const items = useMemo(() => {
    const v = q.trim().toLowerCase();
    const cmds = commands
      .filter((c) => !v || `${c.label} ${c.keywords || ''}`.toLowerCase().includes(v))
      .map((c) => ({ kind: 'cmd', key: `cmd:${c.key}`, label: c.label, sub: c.desc || '', run: c.run }));
    const hits = results.map((r, i) => ({ kind: 'hit', key: `hit:${r.type}:${r.id || i}`, label: r.title, sub: [r.typeLabel, r.subtitle, r.meta].filter(Boolean).join(' · '), run: () => r.url }));
    return [...cmds.slice(0, v ? 6 : 12), ...hits];
  }, [q, commands, results]);

  useEffect(() => { setIdx(0); }, [items.length, q]);

  const runItem = (it) => {
    if (!it) return;
    const r = it.run && it.run();
    onClose(typeof r === 'string' ? r : null);
  };

  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(items.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); runItem(items[idx]); }
    else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
  };

  // ESC 只挂在 input 上时，输入框一失焦（点面板空白处就会）ESC 就关不掉面板了，
  // 面板卡在屏幕上、看起来像卡死。挂到 document 上，捕获阶段先于其他处理。
  useEffect(() => {
    if (!open) return undefined;
    const onDocKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    document.addEventListener('keydown', onDocKey, true);
    return () => document.removeEventListener('keydown', onDocKey, true);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="cp-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} role="presentation">
      <div className="cp l3" role="dialog" aria-modal="true" aria-label="命令面板">
        <div className="cp-input">
          <LedgerIcon name="search" />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey}
            placeholder="搜项目 / 指标 / 月度重点 / 季度成果，或输入页面名跳转" aria-label="搜索或命令" />
          <kbd>Esc</kbd>
        </div>
        <div className="cp-list" role="listbox">
          {items.length === 0 && (
            <div className="cp-empty">{loading ? '搜索中…' : (q.trim() ? '没有匹配的结果' : '输入关键词，或从下面选一个页面')}</div>
          )}
          {items.map((it, i) => (
            <div key={it.key} role="option" aria-selected={i === idx}
              className={`cp-item ${i === idx ? 'cp-item-on' : ''} cp-item-${it.kind}`}
              onMouseEnter={() => setIdx(i)} onMouseDown={(e) => { e.preventDefault(); runItem(it); }}>
              <span className="cp-kind">{it.kind === 'cmd' ? '跳转' : '结果'}</span>
              <span className="cp-label">{it.label}</span>
              {it.sub ? <span className="cp-sub">{it.sub}</span> : null}
              {i === idx && <kbd>↵</kbd>}
            </div>
          ))}
        </div>
        <div className="cp-foot"><span>↑↓ 选择</span><span>↵ 打开</span><span>⌘K 随时唤起</span></div>
      </div>
    </div>
  );
}
