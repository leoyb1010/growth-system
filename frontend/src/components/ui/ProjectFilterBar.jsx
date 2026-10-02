import React, { useLayoutEffect, useRef, useState, useEffect } from 'react';

/**
 * 重点工作筛选行（设计方案 §4.4；2026-09-04 去堆叠改版）
 * ------------------------------------------------------------------
 * 六个视角：全部 / 风险 / 临期 / 低进度 / 进行中 / 完成。
 * 「风险 / 临期 / 低进度」不是 status 字段，是派生条件——所以筛选在客户端做，
 * 与后端的 status 过滤并存而不冲突。
 *
 * 改版两点：
 *   · 部门 / 搜索不再单开一行（页头 + 视角行 + 筛选行三层叠在列表上方），
 *     由调用方作为 children 放进右侧同一行；
 *   · 当前视角的 2px 指示条是一根会滑的元素，而不是每个按钮各画一根 ::after。
 *     切视角时它从旧位置滑到新位置（--t-base），眼睛不用重新找焦点。
 */
export const LENSES = [
  { key: 'all', label: '全部' },
  { key: 'risk', label: '风险' },
  { key: 'due', label: '临期' },
  { key: 'low', label: '低进度' },
  { key: 'doing', label: '进行中' },
  { key: 'done', label: '完成' },
];
const EMPTY_COUNTS = {};

/** 视角判定：与 constants 里的业务阈值保持一致，不另立标准 */
export function matchLens(p, lens) {
  if (lens === 'all') return true;
  if (lens === 'risk') return p.status === '风险';
  if (lens === 'done') return p.status === '完成';
  if (lens === 'doing') return p.status === '进行中' || p.status === '合作中';
  if (lens === 'due') {
    const d = p.days_until_due;
    return p.status !== '完成' && d != null && d <= 7;
  }
  if (lens === 'low') {
    return p.status !== '完成' && (p.progress_pct ?? 0) < 60;
  }
  return true;
}

export default function ProjectFilterBar({
  lens, onLens, counts = EMPTY_COUNTS, view, onView, total = 0, onOpenAll, children,
}) {
  const wrapRef = useRef(null);
  const [ind, setInd] = useState(null);

  // 指示条位置按选中按钮实测：计数变了按钮会变宽，所以 counts 也是依赖。
  // 位置与宽度写成一个 transform（1px 宽的条 translateX + scaleX）：滑移在合成层完成，
  // 不再每帧改 left/width 触发布局（2026-09-23 动效 v3）。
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
    if (event.key === 'ArrowRight') next = (index + 1) % LENSES.length;
    else if (event.key === 'ArrowLeft') next = (index + LENSES.length - 1) % LENSES.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = LENSES.length - 1;
    else return;
    event.preventDefault();
    onLens(LENSES[next].key);
    wrapRef.current?.querySelectorAll('[role="tab"]')[next]?.focus();
  };

  return (
    <div className="pfb">
      <div className="pfb-lenses" ref={wrapRef} role="tablist" aria-label="项目视角">
        {LENSES.map((l, index) => (
          <button type="button" key={l.key} role="tab" aria-selected={lens === l.key}
            tabIndex={lens === l.key ? 0 : -1}
            className={lens === l.key ? 'pfb-lens pfb-lens-on' : 'pfb-lens'}
            onKeyDown={event => handleLensKeyDown(event, index)}
            onClick={() => onLens(l.key)}>
            {l.label}
            <span className="pfb-count">{counts[l.key] ?? 0}</span>
          </button>
        ))}
        {ind && <i className="pfb-ind" style={ind} aria-hidden="true" />}
      </div>

      <div className="pfb-right">
        {children ? <div className="pfb-filters">{children}</div> : null}
        <div className="pfb-view">
          <button type="button" className={view === 'list' ? 'on' : ''} aria-pressed={view === 'list'} onClick={() => onView('list')}>列表</button>
          <button type="button" className={view === 'kanban' ? 'on' : ''} aria-pressed={view === 'kanban'} onClick={() => onView('kanban')}>看板</button>
        </div>
        <button type="button" className="pfb-all" onClick={onOpenAll}>全部项目 {total}</button>
      </div>
    </div>
  );
}
