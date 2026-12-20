import React, { useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react';
import { reportClientError } from '../../utils/errorReporter';

/**
 * 顶部滚动数据条
 * ------------------------------------------------------------------
 * 设计稿 4.1-1：横向匀速滚动的关键值，值按语义着色（红=达成/增长，绿=落后/风险）。
 * 数据全部来自已有的 /api/dashboard，不新增接口。
 * 无数据时整条不渲染，不占位、不显示占位符。
 *
 * 2026-08-29 产品决策（Leo 拍板）：数据条**恒定滚动**——内容不足容器宽时
 * 把单份内容平铺重复补足一个 ≥容器宽 的循环单元，再复制一份做无缝循环。
 * 这取代了 v1.83.0「装得下就静止」的方案：当时静止是为了避免复制副本常驻可见
 * （同屏两遍「部门 GMV」），恒定滚动下重复本身就是跑马灯的语义，不再是缺陷。
 * 无障碍例外：prefers-reduced-motion 下静止且只渲染一份，不平铺。
 *
 * 暂停键（2026-09-23 用户拍板）：自动滚动超过 5 秒必须能停（WCAG 2.2.2）。此前只有鼠标悬停能暂停，
 * 键盘与触屏用户停不下来。右端一个暂停/继续按钮，状态记在本机；暂停时停在原位，不跳回开头。
 */
const PAUSE_KEY = 'leobms_ticker_paused';
const readPaused = () => { try { return localStorage.getItem(PAUSE_KEY) === '1'; } catch (e) { return false; } };
const SPEED = 60; // px/s，设计稿指定的匀速
const textTone = (tone) => ({ upSoft: 'upSoftText', downSoft: 'downSoftText', mute: 'faint' }[tone] || tone);

function Item({ label, value, unit, tone, repeated }) {
  return (
    // 循环副本会越过滚动窗口，只允许首份进入读屏顺序。
    <span className="ticker-item" aria-hidden={repeated || undefined} data-bleed={repeated ? 'ticker-copy' : undefined}>
      <span className="ticker-label">{label}</span>
      <span className="ticker-value" style={{ color: tone ? `var(--${textTone(tone)})` : 'var(--ink)' }}>
        {value}
      </span>
      {unit ? <span className="ticker-unit">{unit}</span> : null}
    </span>
  );
}

// 数据条只是顶栏装饰：自己出错时隐藏自己，不把整个应用壳换成错误页
class TickerBoundary extends React.Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error, info) { reportClientError('ticker', error, { stack: info?.componentStack }); }
  render() { return this.state.failed ? null : this.props.children; }
}

export default function SafeTicker(props) {
  return <TickerBoundary><Ticker {...props} /></TickerBoundary>;
}

function Ticker({ items = [] }) {
  const wrapRef = useRef(null);
  const trackRef = useRef(null);
  // 单份内容的平铺次数：凑出一个不小于容器宽的循环单元，-50% 位移才能无缝
  const [repeat, setRepeat] = useState(1);
  const [duration, setDuration] = useState(40);
  const repeatRef = useRef(1);
  repeatRef.current = repeat;
  const [reducedMotion, setReducedMotion] = useState(false);
  const [paused, setPaused] = useState(readPaused);
  const togglePaused = () => setPaused((v) => {
    const next = !v;
    try { localStorage.setItem(PAUSE_KEY, next ? '1' : '0'); } catch (e) { /* 隐私模式：本次会话内有效 */ }
    return next;
  });

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReducedMotion(!!mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  useLayoutEffect(() => {
    if (reducedMotion) return undefined;
    const measure = () => {
      const wrap = wrapRef.current;
      const track = trackRef.current;
      if (!wrap || !track) return;
      // 单份内容宽 = (总宽 + 一个 gap) / 份数：track 里 2×repeat 份之间只有 2×repeat−1 个 gap。
      // 旧算法 scrollWidth/2/repeat 漏了这个 gap，单份宽随 repeat 微变，某些窗口宽下
      // repeat 在 k 与 k+1 间来回翻 → 无限重渲染（React #185，10-24 线上 /aso 实例）。
      const gap = parseFloat(getComputedStyle(track).columnGap) || 0;
      const unit = (track.scrollWidth + gap) / (2 * repeatRef.current);
      if (!(unit > 0) || !(wrap.clientWidth > 0)) return;
      const next = Math.max(1, Math.ceil(wrap.clientWidth / unit));
      if (next !== repeatRef.current) setRepeat(next);
      // 线速度恒定 60px/s：时长按真实像素宽算，不再按字数估（估宽在中英文混排下漂移）
      setDuration(Math.max(20, Math.round((unit * next) / SPEED)));
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && wrapRef.current) ro.observe(wrapRef.current);
    return () => ro?.disconnect();
  }, [items, repeat, reducedMotion]);

  const rendered = useMemo(() => {
    if (reducedMotion) return items; // 静止态只展示一份，平铺的重复在不滚时是噪音
    const tile = [];
    for (let i = 0; i < repeat; i++) tile.push(...items);
    return [...tile, ...tile];
  }, [items, repeat, reducedMotion]);

  if (!items.length) return null;

  return (
    <div className={paused ? 'ticker-shell ticker-paused' : 'ticker-shell'}>
      <span className="ticker-period">当前季度</span>
      <div className="ticker" ref={wrapRef} role="region" aria-label="关键经营数据滚动条">
        <div
          className="ticker-track"
          ref={trackRef}
          aria-live="off"
          style={reducedMotion ? { animation: 'none' } : { animationDuration: `${duration}s` }}
        >
          {rendered.map((it, i) => <Item key={i} {...it} repeated={i >= items.length} />)}
        </div>
      </div>
      {!reducedMotion && (
        <button type="button" className="ticker-toggle" onClick={togglePaused}
          aria-pressed={paused} aria-label={paused ? '继续滚动数据条' : '暂停滚动数据条'}
          title={paused ? '继续滚动' : '暂停滚动'}>
          {paused ? (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 1.5v7l6-3.5z" fill="currentColor" /></svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><rect x="2" y="1.5" width="2" height="7" fill="currentColor" /><rect x="6" y="1.5" width="2" height="7" fill="currentColor" /></svg>
          )}
        </button>
      )}
    </div>
  );
}
