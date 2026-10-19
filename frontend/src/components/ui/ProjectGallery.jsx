import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import useReducedMotion from '../../hooks/useReducedMotion';
import { isContinuous, goalPctOf, projectMetricText, operatingStatusOf } from '../../utils/projectManagement';
import { fmtPct } from '../../utils/format';

/**
 * 重点项目档案 · 3D 环廊（驾驶舱环廊式升级 · 2026-09-05，设计稿招牌交互）
 * ------------------------------------------------------------------
 * 连续位置模型（照搬设计稿公式）：状态是浮点 pos，不是整数索引。
 *   rel = ((i − pos) mod N + N) mod N，rel > N−1.5 则减 N，映射到 [−1.5, N−1.5)
 *   rel ≤ 0（抽出/滑出）：x = −350 + rel·190, z = 120, rotateY 0, scale 1.06, opacity 1 + rel
 *   0 < rel < 1（过渡）  ：x −350→−168, z 120→−26, rotateY 0→−34°, scale 1.06→1 线性插值
 *   rel ≥ 1（档案堆）    ：x = −290 + rel·122, z = −rel·26, rotateY −34°, opacity max(.42, .95 − rel·.07)
 *
 * 与原型的四点生产化差异（方案 §3.6）：
 *   ① 不每帧 setState：pos 放 ref，rAF 里直接写卡片的 transform / opacity / zIndex；
 *      只有 round(pos) 变化才通知父组件（右栏、指示点只在换槽时更新），整页其它区块零重渲染。
 *   ② 滚轮只接横向分量（触控板横滑 / Shift+滚轮），纵向滚轮放行给页面 —— 286px 高的横带
 *      吞掉纵向滚轮等于把页面滚动卡死。原生 addEventListener({ passive:false })，React 的
 *      onWheel 是 passive，preventDefault 无效。
 *   ③ 自动轮播 4.5s/张，五个暂停条件：容器悬停 / 右栏悬停或弹层打开（paused）/ 手动操作后 12s /
 *      标签页隐藏 / 环廊不在视口；reduced-motion 直接不轮播、吸附直接落位。
 *   ④ N 泛化：真实数据 0–9 条。N ≤ 2 不做 3D（平铺），N = 0 一行空态；窄容器按宽度比例收 x 位移
 *      （k = clamp(W/1062, .6, 1)），914 宽下激活卡不被裁掉。
 * 键盘：容器可聚焦（listbox），← → 换槽，Enter 打开当前项；指示点是按钮。
 */
const lerp = (a, b, k) => a + (b - a) * k;
const fmtDue = (p) => {
  if (isContinuous(p)) return p.action_due_date ? `动作截止 ${p.action_due_date}` : '按周期持续运营';
  if (!p.due_date) return '未设到期';
  const md = String(p.due_date).slice(5).replace(/^0/, '').replace('-0', '/').replace('-', '/');
  const d = p.days_until;
  if (d == null) return `${md} 到期`;
  if (d < 0) return `${md} 到期 · 逾期 ${-d} 天`;
  if (d === 0) return `${md} 到期 · 今天`;
  return `${md} 到期 · 剩 ${d} 天`;
};

function CardBody({ p }) {
  return (
    <>
      <div className="ck-card-code">{[p.dept_name, p.type].filter(Boolean).join(' · ') || '未归类'}</div>
      <div className="ck-card-name">{p.name}</div>
      <div className="ck-card-pct">{isContinuous(p) ? operatingStatusOf(p) : fmtPct(p.progress_pct, 0)}</div>
      <div className="ck-card-track"><i style={{ width: `${Math.max(0, Math.min(100, goalPctOf(p) || 0))}%` }} /></div>
      <div className="ck-card-due">{isContinuous(p) ? projectMetricText(p) : fmtDue(p)}</div>
      <div className="ck-card-owner">{[p.dept_name, p.owner_name].filter(Boolean).join(' · ') || '未指派'}</div>
    </>
  );
}

export default function ProjectGallery({
  items = [], sel = 0, onSelect, onOpen, autoRotate = true, onToggleAutoRotate, paused = false, flat = false,
  title = '重点项目档案', onEmptyAction,
}) {
  const N = items.length;
  const reduce = useReducedMotion();
  const wrapRef = useRef(null);
  const cardRefs = useRef([]);
  const spotRef = useRef(null);
  const posRef = useRef(0);
  const selRef = useRef(0);
  const rafRef = useRef(0);
  const snapTimer = useRef(0);
  const hoverRef = useRef(false);
  const focusRef = useRef(false);
  const manualAtRef = useRef(0);
  const visibleRef = useRef(true);
  const kRef = useRef(1);
  const pausedRef = useRef(paused); pausedRef.current = paused;
  const onSelectRef = useRef(onSelect); onSelectRef.current = onSelect;
  const reduceRef = useRef(reduce); reduceRef.current = reduce;
  const [, force] = useState(0);   // 指示点 / aria 只在换槽时重绘
  const selIdRef = useRef(null);   // 当前选中的项目 id：数据刷新（更新进展后重拉）时按 id 找回，不跳回第 0 张
  const targetRef = useRef(0);     // 最近一次缓动的目标槽位：连按 → 时按它递进，不按在途的 round(pos)（否则快速连按会被吞）
  const itemsRef = useRef(items); itemsRef.current = items;

  const layout = useCallback((pos) => {
    const k = kRef.current;
    let activeX = -350 * k;
    for (let i = 0; i < N; i += 1) {
      const el = cardRefs.current[i];
      if (!el) continue;
      let rel = (((i - pos) % N) + N) % N;
      if (rel > N - 1.5) rel -= N;
      let x; let z; let ry; let sc; let op;
      if (rel <= 0) {
        const kk = Math.max(-1, rel);
        x = -350 + kk * 190; z = 120; ry = 0; sc = 1.06; op = 1 + kk;
      } else if (rel < 1) {
        x = lerp(-350, -168, rel); z = lerp(120, -26, rel); ry = lerp(0, -34, rel); sc = lerp(1.06, 1, rel); op = lerp(1, 0.9, rel);
      } else {
        x = -290 + rel * 122; z = -rel * 26; ry = -34; sc = 1; op = Math.max(0.42, 0.95 - rel * 0.07);
      }
      const active = Math.abs(rel) < 0.5;
      el.style.transform = `translateX(${(x * k).toFixed(1)}px) translateZ(${z.toFixed(1)}px) rotateY(${ry.toFixed(1)}deg) scale(${sc.toFixed(3)})`;
      el.style.opacity = Math.max(0, op).toFixed(2);
      el.style.zIndex = active ? 40 : Math.round(30 - rel);
      el.classList.toggle('ck-card-on', active);
      el.setAttribute('aria-selected', active ? 'true' : 'false');
      if (active) activeX = x * k;
    }
    // 光斑跟随激活卡：写 transform 而不是 left（left 每帧触发布局，且光斑带 blur）
    if (spotRef.current) spotRef.current.style.transform = `translateX(${(activeX - 150).toFixed(0)}px)`;
    const s = ((Math.round(pos) % N) + N) % N;
    if (s !== selRef.current) {
      selRef.current = s;
      selIdRef.current = itemsRef.current[s]?.id ?? null;
      force((v) => v + 1);
      if (onSelectRef.current) onSelectRef.current(s);
    }
  }, [N]);

  const animateTo = useCallback((target) => {
    cancelAnimationFrame(rafRef.current);
    targetRef.current = target;
    const settle = (t) => { posRef.current = ((t % N) + N) % N; targetRef.current = posRef.current; layout(posRef.current); };
    if (reduceRef.current) { settle(target); return; }
    const from = posRef.current; const dur = 460; const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / dur); const e = 1 - Math.pow(1 - p, 3);
      posRef.current = from + (target - from) * e;
      layout(posRef.current);
      if (p < 1) rafRef.current = requestAnimationFrame(step);
      else settle(target);
    };
    rafRef.current = requestAnimationFrame(step);
  }, [layout, N]);

  const freezeSelection = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    clearTimeout(snapTimer.current);
    if (N < 3 || flat) return;
    // Preserve the project currently shown in the detail, including mid-animation focus.
    posRef.current = Math.max(0, selRef.current);
    targetRef.current = posRef.current;
    layout(posRef.current);
  }, [N, flat, layout]);
  useLayoutEffect(() => { if (paused) freezeSelection(); }, [paused, freezeSelection]);

  const goTo = useCallback((i) => {
    manualAtRef.current = Date.now();
    const cur = Math.round(targetRef.current);
    const curIdx = ((cur % N) + N) % N;
    let diff = (((i - curIdx) % N) + N) % N;
    if (diff > N / 2) diff -= N;   // 取最短环向路径
    animateTo(cur + diff);
  }, [animateTo, N]);
  const stepBy = useCallback((d) => { manualAtRef.current = Date.now(); animateTo(Math.round(targetRef.current) + d); }, [animateTo]);

  // 数据换了（季度/全年切换、更新进展后重拉）：同一个项目还在就停在它上面，不在了才回到第 0 槽
  useLayoutEffect(() => {
    const keep = selIdRef.current == null ? -1 : items.findIndex((p) => p && p.id === selIdRef.current);
    const start = keep >= 0 ? keep : 0;
    posRef.current = start; targetRef.current = start; selRef.current = -1;
    if (N >= 3 && !flat) layout(start);
    else if (onSelectRef.current) { selRef.current = start; selIdRef.current = items[start]?.id ?? null; onSelectRef.current(start); }
  }, [items, N, layout, flat]);

  // 容器宽度 → x 位移压缩系数
  useLayoutEffect(() => {
    const el = wrapRef.current; if (!el || N < 3 || flat) return undefined;
    const measure = () => {
      const w = el.clientWidth || 1062;
      // 稿的位移是按 1062px 主区给的：窄了按比例收（914 下激活卡不被裁），宽了最多放 1.15（1920 下别在左边空一大块）
      kRef.current = Math.max(0.6, Math.min(1.15, w / 1062));
      layout(posRef.current);
    };
    measure();
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') { ro = new ResizeObserver(measure); ro.observe(el); }
    else window.addEventListener('resize', measure);
    return () => { if (ro) ro.disconnect(); else window.removeEventListener('resize', measure); };
  }, [layout, N, flat]);

  // 滚轮：只接横向分量；原生监听才能 preventDefault
  useEffect(() => {
    const el = wrapRef.current; if (!el || N < 3 || flat) return undefined;
    const onWheel = (e) => {
      const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (!horizontal && !e.shiftKey) return;
      e.preventDefault();
      manualAtRef.current = Date.now();
      cancelAnimationFrame(rafRef.current);
      const d = horizontal ? e.deltaX : e.deltaY;
      posRef.current += d * 0.0045;
      targetRef.current = posRef.current;
      layout(posRef.current);
      clearTimeout(snapTimer.current);
      snapTimer.current = setTimeout(() => animateTo(Math.round(posRef.current)), 130);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => { el.removeEventListener('wheel', onWheel); clearTimeout(snapTimer.current); };
  }, [layout, animateTo, N, flat]);

  // 视口内才轮播
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || N < 3 || flat || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(([en]) => { visibleRef.current = !!en?.isIntersecting; }, { threshold: 0.3 });
    io.observe(el);
    return () => io.disconnect();
  }, [N, flat]);

  // 自动轮播
  useEffect(() => {
    // 平铺 / 列表模式没有环廊：定时器也不能跑（否则手机列表的选中项会每 4.5s 自己跳）
    if (!autoRotate || reduce || N < 3 || flat) return undefined;
    const t = setInterval(() => {
      if (hoverRef.current || focusRef.current || pausedRef.current || !visibleRef.current) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (manualAtRef.current && Date.now() - manualAtRef.current < 12000) return;
      animateTo(Math.round(posRef.current) + 1);
    }, 4500);
    return () => clearInterval(t);
  }, [autoRotate, reduce, N, animateTo, flat]);

  useEffect(() => () => { cancelAnimationFrame(rafRef.current); clearTimeout(snapTimer.current); }, []);

  const current = ((selRef.current % N) + N) % N || 0;
  // Keyboard users must be able to read/activate a stable project, just like pointer users.
  const focusPause = {
    onFocusCapture: () => { focusRef.current = true; freezeSelection(); },
    onBlurCapture: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) focusRef.current = false;
    },
  };

  const head = (
    <div className="ck-gal-head" {...focusPause}>
      <span className="ck-gal-title">{title}</span>
      <span className="ck-gal-hint">
        {N === 0 ? '' : flat ? '点选查看详情' : N < 3 ? '点选查看详情' : '点卡片看详情 · 再点当前卡打开重点工作 · ← → 或横滑切换'}
      </span>
      {N >= 3 && !flat && (
        <span className="ck-gal-nav">
          {onToggleAutoRotate && !reduce && (
            <button type="button" className="ck-gal-btn ck-gal-toggle" aria-pressed={autoRotate}
              title={autoRotate ? '正在自动轮播，点击停止' : '已停止轮播，点击开启'} onClick={onToggleAutoRotate}>
              <i />{autoRotate ? '轮播中' : '已停'}
            </button>
          )}
          <button type="button" className="ck-gal-btn" aria-label="上一项" onClick={() => stepBy(-1)}>‹</button>
          <button type="button" className="ck-gal-btn" aria-label="下一项" onClick={() => stepBy(1)}>›</button>
        </span>
      )}
    </div>
  );

  if (N === 0) {
    return (
      <>
        {head}
        <div className="ck-gal-empty">
          <span>当前季度没有进行中的重点工作</span>
          {onEmptyAction && <button type="button" onClick={onEmptyAction}>去重点工作新增 →</button>}
        </div>
      </>
    );
  }

  // 手机：竖排列表
  if (flat) {
    return (
      <>
        {head}
        <div className="ck-gal-list" role="listbox" aria-label={title}>
          {items.map((p, i) => (
            <button type="button" key={p.id} role="option" aria-selected={i === sel}
              className={i === sel ? 'ck-gal-row ck-gal-row-on' : 'ck-gal-row'}
              onClick={() => { if (onSelect) onSelect(i); }}>
              <span><b>{p.name}</b><em>{fmtDue(p)} · {p.owner_name || '未指派'}</em></span>
              <i>{isContinuous(p) ? operatingStatusOf(p) : fmtPct(p.progress_pct, 0)}</i>
            </button>
          ))}
        </div>
      </>
    );
  }

  // 一两张：平铺，不做 3D
  if (N < 3) {
    return (
      <>
        {head}
        <div className="ck-gal-flat" role="listbox" aria-label={title}>
          {items.map((p, i) => (
            <div key={p.id} role="option" aria-selected={i === sel} tabIndex={0}
              className={i === sel ? 'ck-card ck-card-on' : 'ck-card'}
              onClick={() => { if (onSelect) onSelect(i); }}
              onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && onSelect) { e.preventDefault(); onSelect(i); } }}>
              {i === sel && <i className="ck-sheen" />}
              <CardBody p={p} />
            </div>
          ))}
        </div>
      </>
    );
  }

  const onKeyDown = (e) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); stepBy(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); stepBy(1); }
    else if (e.key === 'Home') { e.preventDefault(); goTo(0); }
    else if (e.key === 'End') { e.preventDefault(); goTo(N - 1); }
    else if (e.key === 'Enter' && onOpen) { e.preventDefault(); onOpen(items[current]); }
  };

  return (
    <>
      {head}
      <div
        ref={wrapRef} className="ck-gal" role="listbox" tabIndex={0}
        aria-label={`${title}，${current + 1} / ${N}`} aria-activedescendant={`ck-card-${items[current]?.id ?? current}`}
        onMouseEnter={() => { hoverRef.current = true; }} onMouseLeave={() => { hoverRef.current = false; }}
        onKeyDown={onKeyDown}
        {...focusPause}
      >
        <div className="ck-gal-ground" />
        <div className="ck-gal-spot" ref={spotRef} />
        {items.map((p, i) => (
          <div
            key={p.id} id={`ck-card-${p.id ?? i}`} role="option" aria-selected={i === current}
            className="ck-card" ref={(el) => { cardRefs.current[i] = el; }}
            onClick={() => (i === current && onOpen ? onOpen(p) : goTo(i))}
          >
            {i === current && <i className="ck-sheen" />}
            <CardBody p={p} />
          </div>
        ))}
      </div>
      <div className="ck-dots" role="tablist" aria-label="切换项目" {...focusPause}>
        {items.map((p, i) => (
          <button type="button" key={p.id} role="tab" aria-selected={i === current} aria-label={`第 ${i + 1} 项：${p.name}`}
            className={i === current ? 'ck-dot ck-dot-on' : 'ck-dot'} onClick={() => goTo(i)}><i /></button>
        ))}
      </div>
    </>
  );
}
