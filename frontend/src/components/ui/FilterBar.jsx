import React, { useLayoutEffect, useRef, useState, useEffect } from 'react';
import { Input } from 'antd';

/**
 * 台账筛选行（2026-10 界面改版：由重点工作的 ProjectFilterBar 泛化而来，三个台账页共用）
 * ------------------------------------------------------------------
 * 一行粘顶：左边视角页签（带计数），右边部门 / 负责人 / 搜索 / 排序（由调用方作为 children 传入）
 * 与可选的视图切换。各页只传自己的视角表，不再各写一套页签和切换按钮。
 *
 *   lenses   [{ key, label }]，第一项通常是「全部」
 *   panelId  页签控制的列表容器 id（aria-controls）
 *   views    可选 [{ key, label }]；不传就不画视图切换
 *
 * 当前视角下方的 2px 指示条是一根会滑的元素：切视角时从旧位置滑到新位置（--t-base），
 * 位置写成 transform，滑移在合成层完成。
 */
const EMPTY_COUNTS = {};

/**
 * 筛选行里的搜索框：一个普通输入框（不带清除小叉和放大镜按钮 —— 那两个在手机上是 13px / 34px 的小触点）。
 *   live=true：边输边筛（客户端筛选，250ms 防抖）；live=false：回车或失焦才查，清空即复原。
 */
export function SearchField({ onSearch, live = false, placeholder = '搜索', width = 150, label }) {
  const [v, setV] = useState('');
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const fire = (val) => { if (onSearch) onSearch(String(val || '').trim()); };
  return (
    <Input value={v} placeholder={placeholder} aria-label={label || placeholder} className="ui-field pfb-search" style={{ width }}
      onChange={(e) => {
        const val = e.target.value;
        setV(val);
        clearTimeout(timer.current);
        if (live) timer.current = setTimeout(() => fire(val), 250);
        else if (!val) fire('');
      }}
      onPressEnter={() => fire(v)}
      onBlur={() => { if (!live) fire(v); }} />
  );
}

export default function FilterBar({
  lenses = [], lens, onLens, counts = EMPTY_COUNTS, label = '视角', panelId,
  views = null, view, onView, children, className = '',
}) {
  const wrapRef = useRef(null);
  const [ind, setInd] = useState(null);

  const measure = (el) => {
    const width = Math.max(0, el.offsetWidth - 16);
    return {
      transform: `translateX(${el.offsetLeft + 8}px) scaleX(${width})`,
      '--pfb-ind-top': `${el.offsetTop + el.offsetHeight - 2}px`,
    };
  };
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const el = wrap && wrap.querySelector('.pfb-lens-on');
    if (!el) { setInd(null); return; }
    setInd(measure(el));
  }, [lens, counts]);

  useEffect(() => {
    const onResize = () => {
      const wrap = wrapRef.current;
      const el = wrap && wrap.querySelector('.pfb-lens-on');
      if (el) setInd(measure(el));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const handleLensKeyDown = (event, index) => {
    let next;
    if (event.key === 'ArrowRight') next = (index + 1) % lenses.length;
    else if (event.key === 'ArrowLeft') next = (index + lenses.length - 1) % lenses.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = lenses.length - 1;
    else return;
    event.preventDefault();
    onLens(lenses[next].key);
    wrapRef.current?.querySelectorAll('[role="tab"]')[next]?.focus();
  };

  return (
    <div className={`pfb ${className}`.trim()}>
      <div className="pfb-lenses" ref={wrapRef} role="tablist" aria-label={label}>
        {lenses.map((l, index) => (
          <button type="button" key={l.key} role="tab" aria-selected={lens === l.key}
            aria-controls={panelId || undefined}
            id={panelId ? `${panelId}-tab-${l.key}` : undefined}
            tabIndex={lens === l.key ? 0 : -1}
            title={l.hint || undefined}
            className={lens === l.key ? 'pfb-lens pfb-lens-on' : 'pfb-lens'}
            onKeyDown={event => handleLensKeyDown(event, index)}
            onClick={() => onLens(l.key)}>
            {l.label}
            {counts[l.key] != null && <span className="pfb-count">{counts[l.key]}</span>}
          </button>
        ))}
        {ind && <i className="pfb-ind" style={ind} aria-hidden="true" />}
      </div>

      <div className="pfb-right">
        {children ? <div className="pfb-filters">{children}</div> : null}
        {Array.isArray(views) && views.length > 1 && (
          <div className="pfb-view" role="group" aria-label="视图">
            {views.map((v) => (
              <button type="button" key={v.key} className={view === v.key ? 'on' : ''}
                aria-pressed={view === v.key} onClick={() => onView && onView(v.key)}>{v.label}</button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
