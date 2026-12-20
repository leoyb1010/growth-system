import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import LedgerIcon from './ui/LedgerIcon';
import { useHotkeyScope } from '../utils/hotkeys';

const WIDTH = 1080;
const GROUPS = [
  ['headline', 'summary'],
  ['primary', 'secondary'],
  ['highlights', 'cps', 'keyChanges'],
  ['works', 'achievementItems'],
  ['attentionItems', 'nextWeekItems', 'nextFocus'],
];

// 保留模板顶层节点，尤其不能拆开 .duo 的两列。只给实际渲染的章分配快捷键。
export function collectChapters(report, sections = {}) {
  const groups = [];
  for (const el of report.querySelectorAll('[data-section]')) {
    if (sections[el.dataset.section] === false) el.remove();
  }
  for (const el of [...report.children]) {
    const keys = el.dataset.section ? [el.dataset.section]
      : Array.from(el.querySelectorAll('[data-section]'), child => child.dataset.section);
    if ((el.matches('.duo') && !keys.length) || el.hidden ||
        report.ownerDocument.defaultView?.getComputedStyle(el).display === 'none') {
      el.remove();
      continue;
    }
    const id = GROUPS.findIndex(group => keys.some(key => group.includes(key)));
    let group = groups.at(-1);
    if (!group || (id >= 0 && id !== group.id)) {
      group = { id: Math.max(0, id), nodes: [], keys: [] };
      groups.push(group);
    }
    group.nodes.push(el);
    group.keys.push(...keys);
  }
  if (!groups[0]?.keys.length) {
    if (groups.length < 2) return [];
    const mast = groups.shift();
    groups[0].nodes.unshift(...mast.nodes);
  }
  let chapter = 0;
  for (const group of groups) {
    group.counter = chapter;
    chapter += group.nodes.filter(el => el.classList.contains('chapter')).length;
    const headings = group.nodes.flatMap(el => [...el.querySelectorAll('.head .h2')]).map(el => el.textContent);
    if (group.id === 0) group.title = group.keys.includes('summary') ? '本周概览与摘要' : '本周概览';
    else if (group.id === 2 && group.keys.includes('cps') && group.keys.includes('highlights')) group.title = '本周表现与 CPS 速览';
    else group.title = headings[0] || group.nodes[0].querySelector('.k')?.textContent || '周报';
  }
  return groups;
}

// 各章共用读屏比例，翻章时字号、左右边界不跳动。长章在框内滚动。
const CHAPTER_HEIGHT = 780;
const hasMore = box => box.scrollHeight > box.clientHeight + box.scrollTop + 4;

export default function WeeklyReportProjectionModal({ html, sections, onClose }) {
  const root = useRef(null);
  const viewport = useRef(null);
  const frame = useRef(null);
  const timer = useRef();
  const hovering = useRef(false);
  const focusWithin = useRef(false);
  const [readyToShow, setReadyToShow] = useState(false);
  const [more, setMore] = useState(false);
  const [chapters, setChapters] = useState([]);
  const [view, setView] = useState(() => ({
    index: 0, continuous: window.innerWidth < 740 && window.innerHeight > window.innerWidth,
  }));
  const [active, setActive] = useState(0);
  const [size, setSize] = useState({ height: 0, scale: 1 });
  const [controls, setControls] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [fallback, setFallback] = useState(false);
  useHotkeyScope('weekly-projection', true);

  const reveal = useCallback(() => {
    setControls(true);
    clearTimeout(timer.current);
    if (!hovering.current && !focusWithin.current) {
      timer.current = setTimeout(() => setControls(false), 3000);
    }
  }, []);

  useLayoutEffect(() => {
    const previous = document.activeElement;
    const surface = root.current;
    const app = document.getElementById('root');
    const inert = app?.inert;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (app) app.inert = true;
    surface.focus({ preventScroll: true });
    reveal();
    let wasFullscreen = false;
    const changed = () => {
      const full = document.fullscreenElement === surface;
      // 浏览器可能直接消费 Esc。无论退出来自浏览器还是工具栏，都保持当前章。
      if (!full && wasFullscreen) {
        surface.focus({ preventScroll: true });
        reveal();
      }
      wasFullscreen = full;
      setFullscreen(full);
    };
    document.addEventListener('fullscreenchange', changed);
    return () => {
      clearTimeout(timer.current);
      document.removeEventListener('fullscreenchange', changed);
      if (document.fullscreenElement === surface) document.exitFullscreen?.().catch(() => {});
      document.body.style.overflow = overflow;
      if (app) app.inert = inert;
      previous?.focus({ preventScroll: true });
    };
  }, [reveal]);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement === root.current) {
        await document.exitFullscreen();
      } else if (root.current.requestFullscreen) await root.current.requestFullscreen();
      else setFallback(true);
    } catch {
      setFallback(true);
    }
  }, []);

  // iframe 始终按 1080 排版。外框用实际缩放后的高度参与滚动，避免 transform 留下空白卷尾。
  useLayoutEffect(() => {
    const box = viewport.current;
    const chapter = chapters[view.index];
    if (!chapter) return undefined;
    const report = chapter.nodes[0].parentElement;
    chapters.forEach((group, i) => group.nodes.forEach((el, j) => {
      el.style.display = view.continuous || i === view.index ? '' : 'none';
      el.style.marginTop = !view.continuous && !j ? '0' : '';
    }));
    report.style.counterReset = 'chapter ' + (view.continuous ? 0 : chapter.counter);
    setActive(view.index);
    let first = true;
    let lastScale = 1;
    const layout = () => {
      const height = Math.ceil(report.getBoundingClientRect().height || report.scrollHeight || 1);
      const available = box.clientHeight;
      const scale = Math.min((box.clientWidth || WIDTH) / WIDTH,
        view.continuous ? Infinity : (available || CHAPTER_HEIGHT) / CHAPTER_HEIGHT);
      const top = first ? (view.continuous && view.index ? chapter.nodes[0].offsetTop : 0) : box.scrollTop / lastScale;
      first = false;
      lastScale = scale;
      setSize({ height, scale, top: Math.round(top * scale) });
    };
    layout();
    const observer = typeof ResizeObserver !== 'undefined' && new ResizeObserver(layout);
    if (observer) {
      observer.observe(box);
      observer.observe(report);
    }
    window.addEventListener('resize', layout);
    return () => {
      if (observer) observer.disconnect();
      window.removeEventListener('resize', layout);
    };
  }, [chapters, view]);

  useLayoutEffect(() => {
    const box = viewport.current;
    box.scrollTop = size.top ?? 0;
    setMore(hasMore(box));
  }, [size]);

  const scrollChapter = () => {
    const box = viewport.current;
    setMore(hasMore(box));
    if (!view.continuous || !chapters.length) return;
    const anchor = (box.scrollTop + box.clientHeight * 0.22) / size.scale;
    const atEnd = box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
    setActive(atEnd ? chapters.length - 1 : Math.max(0, chapters.findLastIndex(group => group.nodes[0].offsetTop <= anchor)));
  };
  const go = useCallback((index, continuous = view.continuous) => {
    if (index < 0 || index >= chapters.length) return;
    setView({ index, continuous });
  }, [chapters.length, view.continuous]);

  useEffect(() => {
    const keydown = e => {
      const key = e.key.toLowerCase();
      // 全局命令面板不受作用域栈约束。拦截宿主快捷键，保留浏览器自身的组合键。
      if (((e.metaKey || e.ctrlKey) && (key === 'k' || key === '\\')) ||
          (e.altKey && e.code === 'KeyW') || key === '?') {
        e.preventDefault();
        e.stopImmediatePropagation?.();
        e.stopPropagation();
        return;
      }
      if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
      const box = viewport.current;
      const scroll = fraction => box.scrollBy({
        top: box.clientHeight * fraction,
        behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
      if (key === 'escape') {
        if (e.repeat) return;
        if (document.fullscreenElement === root.current) toggleFullscreen();
        else onClose();
      } else if (key === 'arrowleft') go(active - 1);
      else if (key === 'arrowright') go(active + 1);
      else if (/^[1-9]$/.test(key)) go(Number(key) - 1);
      else if (key === 'pagedown' || key === 'pageup' || key === ' ') {
        if (key === ' ' && document.activeElement?.matches?.('button, [role="button"], a[href]')) return;
        const back = key === 'pageup' || (key === ' ' && e.shiftKey);
        if (back ? box.scrollTop > 4 : hasMore(box)) scroll(back ? -0.75 : 0.75);
        else if (!view.continuous) go(active + (back ? -1 : 1));
      } else if (key === 'arrowup' || key === 'arrowdown') scroll(key === 'arrowup' ? -0.7 : 0.7);
      else if (key === 's') go(active, !view.continuous);
      else if (key === 'f') toggleFullscreen();
      else if (key === 'h') {
        clearTimeout(timer.current);
        if (controls && !hovering.current && !focusWithin.current) setControls(false);
        else reveal();
      } else if (key === 'tab') {
        const buttons = [...root.current.querySelectorAll('button:not(:disabled)')];
        const current = buttons.indexOf(document.activeElement);
        const next = current < 0 ? (e.shiftKey ? buttons.length - 1 : 0) : current + (e.shiftKey ? -1 : 1);
        buttons[(next + buttons.length) % buttons.length]?.focus();
      } else return;
      if (key !== 'h') reveal();
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  }, [active, controls, go, onClose, reveal, toggleFullscreen, view.continuous]);

  function ready() {
    const report = frame.current.contentDocument?.getElementById('report');
    if (report) {
      setChapters(collectChapters(report, sections));
      setReadyToShow(true);
    }
  }

  const empty = readyToShow && !chapters.length;
  return createPortal(
    <div ref={root} className="weekly-projection" role="dialog" aria-modal="true" aria-label="投屏汇报"
      tabIndex={-1} onPointerMove={reveal} onPointerDown={reveal}>
      <div className="weekly-screen" ref={viewport} onScroll={scrollChapter}>
        {empty && <div className="weekly-empty" role="status">全部栏目已隐藏，请先开启至少一个区块</div>}
        <div className="weekly-sheet" hidden={empty} style={{ width: WIDTH * size.scale, height: Math.ceil(size.height * size.scale) }}>
          <iframe title="投屏周报" tabIndex={-1} sandbox="allow-same-origin" ref={frame}
            srcDoc={html} onLoad={ready} width={WIDTH} height={size.height}
            style={{ transform: `scale(${size.scale})` }} />
        </div>
      </div>
      {more && !view.continuous && !empty && (
        <div className="weekly-more">↓ 本章还有内容（PgDn / ↓）</div>
      )}
      <div className="weekly-controls" data-shown={controls}
        onPointerEnter={() => { hovering.current = true; reveal(); }}
        onPointerLeave={() => { hovering.current = false; reveal(); }}
        onFocus={() => { focusWithin.current = true; reveal(); }}
        onBlur={e => { focusWithin.current = e.currentTarget.contains(e.relatedTarget); reveal(); }}>
        <button type="button" aria-label="上一章" title="上一章（←）" disabled={active === 0} onClick={() => go(active - 1)}>
          <LedgerIcon name="chevronRight" style={{ transform: 'rotate(180deg)' }} />
        </button>
        <div className="weekly-dots">
          {chapters.map(({ title }, i) => (
            <button type="button" key={i} aria-label={`第 ${i + 1} 章 ${title}`} title={`${i + 1} · ${title}`}
              aria-current={active === i ? 'step' : undefined} onClick={() => go(i)} />
          ))}
        </div>
        {chapters.length > 0 && (
          <span className="weekly-chapter" aria-live="polite">{active + 1} / {chapters.length}　{chapters[active]?.title}</span>
        )}
        <button type="button" aria-label="下一章" title="下一章（→）" disabled={active >= chapters.length - 1} onClick={() => go(active + 1)}>
          <LedgerIcon name="chevronRight" />
        </button>
        <button type="button" title="切换视图（S）" disabled={!chapters.length} onClick={() => go(active, !view.continuous)}>
          {view.continuous ? '章节分页' : '全卷滚动'}
        </button>
        <button type="button" title="切换全屏（F）" onClick={toggleFullscreen}>
          {fullscreen ? '退出全屏' : fallback ? '视口铺满' : '全屏'}
        </button>
        <button type="button" aria-label="退出投屏" title="退出投屏（Esc）" onClick={onClose}>
          <LedgerIcon name="close" />
        </button>
      </div>
    </div>, document.body,
  );
}
