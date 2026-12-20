import React, { forwardRef, useCallback, useImperativeHandle, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Spin } from 'antd';
import EmptyState from './EmptyState';
import { api } from '../hooks/useAuth';
import { dispatchKey, useHotkeys } from '../utils/hotkeys';
import { fieldLabel, fieldValue, getAt, plainText } from './weeklyReportDraft';

const REPORT_W = 1080;

// srcDoc 是独立印刷页。控件只用纸张自身的墨色与浅底，不从宿主取主题值。
const PAPER_EDIT = `
  :root {
    color-scheme: light;
    --edit-ink: var(--ink, rgb(18 20 23));
    --edit-hover: rgb(244 246 249);
    --edit-focus: rgb(247 249 252);
    --edit-line: rgb(154 163 174);
    --edit-hint: rgb(90 99 111);
  }
  [data-edit] { outline:1px dashed var(--edit-line); outline-offset:2px; cursor:text; }
  [data-edit]:is(:hover,:focus), [data-edit]:is(:hover,:focus) .emph { color:var(--edit-ink) !important }
  [data-edit]:hover { background:var(--edit-hover) !important }
  [data-edit]:focus { outline:2px solid var(--edit-ink); background:var(--edit-focus) !important; white-space:pre-wrap }
  [data-edit][data-changed] { outline-style:solid; outline-color:var(--edit-ink) }
  [data-section], [data-item], [data-edit]:empty { position:relative }
  [data-edit][data-placeholder]:empty::before {
    content:attr(data-placeholder); color:var(--edit-hint); opacity:1; pointer-events:none;
    white-space:nowrap; font-size:min(1em, 17px);
  }
  [data-edit]:empty:not(:focus)::before { position:absolute; inset:0 auto auto 0 }
  [data-edit]:empty:focus::before { content:'' }
  [data-section]>.head>.lbl, .summary .eyebrow { margin-right:92px }
  .plan-index .li>.l { padding-right:80px }
  .summary>div:only-of-type { grid-column:1/-1 }
  /* 空摘要、重复安排在纸面上本来零占位。入口浮在已有间隙，输入时才展开。 */
  #report .summary.no-lede:not(:focus-within):not(:has([data-changed])) { display:grid }
  #report .summary.no-lede:not(:focus-within):not(:has(.overview,[data-changed])) { margin-top:0 }
  #report .summary.no-lede:not(:focus-within):not(:has([data-changed]))>.overview { grid-column:1/-1 }
  #report .summary.no-lede:not(:focus-within):not(:has([data-changed]))>.intro {
    position:absolute; top:0; right:112px; padding:0; border:0; z-index:1;
  }
  .no-lede:not(:focus-within):not(:has([data-changed])) .eyebrow:first-child:has(+.lede) { display:none }
  .no-lede:not(:focus-within) .lede:empty { width:7em; margin:0; font-size:14px }
  .plan-index [data-edit][data-repeat-of]:empty:not(:focus) {
    display:block; position:absolute; bottom:0; right:8px; margin:0; width:4em; font-size:14px;
    background:var(--paper);
  }
  .__hidebtn, .__secbtn {
    position:absolute; top:-13px; right:0; z-index:20; border:1px solid var(--edit-line);
    color:var(--edit-ink); background:var(--paper); border-radius:9999px; padding:3px 9px;
    font:600 13px/1.4 var(--sans); cursor:pointer; opacity:.65;
  }
  .__hidebtn { top:-12px; right:12px }
  .plan-index .__hidebtn { top:0; right:0 }
  [data-section]:not(.chapter,.score,.focus)>.__secbtn { top:0 }
  .summary:not(:has(.overview))>.__secbtn { top:-12px }
  [data-section]:hover > .__secbtn, [data-item]:hover > .__hidebtn,
  .__secbtn:focus-visible, .__hidebtn:focus-visible,
  .__sechidden > .__secbtn, .__hidden > .__hidebtn { opacity:1 }
  .__sechidden > :not(.__secbtn), .__hidden > :not(.__hidebtn) { opacity:.4 }
  @media (hover:none) { .__hidebtn, .__secbtn { opacity:1 } }
`;

function fieldState(el, { data, baseData, draft, saved }) {
  const path = el.dataset.edit.split('.');
  const value = fieldValue(data, baseData, path, draft?.overrides, saved);
  if (!value.changed && !value.text && el.dataset.repeatOf && getAt(data, path) == null) {
    value.text = plainText(getAt(data, el.dataset.repeatOf.split('.')));
  }
  return value;
}

// 与印刷模板 prose / lines 同步，所有用户输入都以文本节点写入。
const QUANTITY = /(?<![A-Za-z0-9+−-])(?<!\d[.,])(?<!第\s*)[+−-]?\d+(?:,\d{3})*(?:\.\d+)?[ \u00a0]?(?:%|亿元|亿(?!元)|万单|万元|万人次|万人(?!次)|万家|万个(?!月|人|季度|星期|礼拜|半月|工作日|自然[周日月年])|万(?!单|元|人|家|个)|元|单|家|个百分点|个(?!月|人|季度|星期|礼拜|半月|工作日|自然[周日月年])|人次|人(?!次)|次)(?![A-Za-z0-9-])/g;
function typeset(el, text) {
  const doc = el.ownerDocument;
  const path = el.dataset.edit;
  const prose = (host, line) => {
    let start = 0;
    for (const match of line.matchAll(QUANTITY)) {
      host.append(line.slice(start, match.index));
      const emphasis = doc.createElement('strong');
      emphasis.className = match[0].length <= 12 ? 'emph short' : 'emph';
      emphasis.textContent = match[0].replace(/^-/, '−');
      host.append(emphasis);
      start = match.index + match[0].length;
    }
    host.append(line.slice(start));
  };
  el.replaceChildren();
  if (!text) return;
  if (/^(works\.\d+\.(now|next)|nextWeekItems\.\d+\.focus)$/.test(path)) {
    if (!text.trim()) return;
    for (const line of text.split('\n')) {
      const row = doc.createElement('div');
      row.className = 'ln';
      if (!line.trim()) {
        row.classList.add('empty');
        row.append(doc.createElement('br'));
      } else {
        if (!/^\s*(?:\d+\s*[、.．)]|[•·-]\s)/.test(line)) row.classList.add('plain');
        prose(row, line);
      }
      el.append(row);
    }
  } else if (/^(summary\.text|keyChanges\.\d+\.text|(?:highlights|attentionItems|achievementItems)\.\d+\.desc)$/.test(path)) {
    prose(el, text);
  } else el.textContent = text;
}

function highlightTone(tag) {
  // “超标完成”指超额交付，单独的“超标”指越过上限。混合表述优先提示风险。
  if (/风险|预警|阻塞|落后|回落|下降|下跌|未达|(?<!完成|达成)超标(?!完成|达成)/.test(tag)) return 'behind';
  return /领先|达成|超额|回升|增长|高位|新高|达标|超标完成|完成超标/.test(tag) ? 'ahead' : 'ink';
}

function cleanText(value, multiline) {
  const text = value.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
  return multiline ? text : text.replace(/\n+/g, ' ');
}

// 仅在副本上裁掉编辑器和已隐藏内容。保留章节定位键，投屏页用它重新分章。
function staticPaper(doc, state) {
  const page = doc.documentElement.cloneNode(true);
  const remove = selector => page.querySelectorAll(selector).forEach(el => el.remove());
  remove('style[data-paper-edit], .__secbtn, .__hidebtn, .__sechidden, .__hidden, script');
  // 隐藏对应工作、改写安排后，原先只印索引的下周条目要恢复正文。
  const planIndex = page.querySelector('.plan-index');
  if (planIndex) {
    const note = page.querySelector('.plan-note');
    for (const el of planIndex.querySelectorAll('[data-repeat-of]')) {
      const source = page.querySelector('[data-edit="' + el.dataset.repeatOf + '"]');
      const { text } = fieldState(el, state);
      if (source && text && fieldState(source, state).text === text) {
        el.remove();
      } else {
        typeset(el, text);
        note.before(el.closest('.li'));
      }
    }
    if (planIndex.childElementCount) note.textContent = note.textContent.replace(/以下 \d+ 项/, '以下 ' + planIndex.childElementCount + ' 项');
    else { note.remove(); planIndex.remove(); }
  }
  const focus = page.querySelector('[data-edit="nextFocus"]');
  if (focus && state.draft?.overrides.nextFocus == null) {
    const hidden = new Set(state.hiddenRows.map(row => row.key));
    for (const [key, off] of Object.entries(state.draft?.hidden ?? {})) {
      if (off) hidden.add(key);
      else hidden.delete(key);
    }
    focus.textContent = (state.baseData?.nextWeekItems ?? state.data.nextWeekItems ?? [])
      .filter(row => !hidden.has(row._key) && !hidden.has(row._key?.replace(/^next_week_key_work#/, 'project_progress#')))
      .slice(0, 4).map(row => plainText(row.name)).filter(Boolean).join('　·　');
  }
  if (focus && !focus.textContent.trim()) focus.closest('.focus')?.remove();
  for (const section of page.querySelectorAll('[data-section]')) {
    const count = section.querySelectorAll('[data-item]').length;
    const label = section.querySelector('.head>.lbl>span:last-child');
    if (label && /共 \d+ [项条]/.test(label.textContent)) {
      if (!count) section.remove();
      else label.textContent = label.textContent.replace(/共 \d+ /, '共 ' + count + ' ');
    }
  }
  for (const dept of page.querySelectorAll('.dept')) {
    let count = 0;
    for (let row = dept.nextElementSibling; row?.matches('.proj'); row = row.nextElementSibling) count++;
    if (!count) dept.remove();
    else dept.querySelector('span').textContent = count + ' 项';
  }
  const lede = page.querySelector('.summary .lede');
  if (lede) lede.closest('.summary').classList.toggle('no-lede', !lede.textContent.trim());
  for (const el of page.querySelectorAll('[data-edit]')) {
    el.classList.add('print-field');
    for (const attr of ['contenteditable', 'data-edit', 'data-editable', 'data-multiline', 'data-placeholder',
      'data-changed', 'role', 'aria-label', 'aria-multiline', 'spellcheck', 'title']) el.removeAttribute(attr);
  }
  return '<!doctype html>' + page.outerHTML;
}

// 只在编辑会话开始时收集节点。撤销、面板应用与取消都复用服务端原 DOM，
// 既不重新加载 iframe，也不把用户输入当 HTML 拼接。
function editPaper(doc, state, measure) {
  const style = doc.createElement('style');
  style.dataset.paperEdit = '1';
  style.textContent = PAPER_EDIT;
  doc.head.appendChild(style);
  const fields = new Map();
  const actions = [];
  let active;
  let original;
  let paused = false;

  for (const el of doc.querySelectorAll('[data-edit]')) {
    const { placeholder, repeatOf, multiline } = el.dataset;
    const card = el.closest('.attn');
    fields.set(el, { template: el.cloneNode(true), placeholder, pristine: true,
      className: card?.className, signal: card?.style.getPropertyValue('--signal') });
    el.setAttribute('contenteditable', 'plaintext-only');
    if (el.contentEditable !== 'plaintext-only') el.setAttribute('contenteditable', 'true');
    el.setAttribute('role', 'textbox');
    el.setAttribute('aria-label', fieldLabel(el.dataset.edit.split('.')));
    el.setAttribute('aria-multiline', String(multiline === '1'));
    el.spellcheck = false;
    el.dataset.placeholder = repeatOf ? '编辑安排' : placeholder || '补录';
    el.title = multiline === '1' ? '回车换行，⌘ / Ctrl + 回车提交，Esc 取消' : '回车提交，Esc 取消';
  }

  function paintField(el) {
    if (el === active) return;
    const { text, changed, reset } = fieldState(el, state.current);
    const field = fields.get(el);
    const { template } = field;
    el.toggleAttribute('data-changed', changed);
    if (changed) {
      typeset(el, text);
      field.pristine = false;
    } else if (!field.pristine) {
      el.replaceChildren(...template.cloneNode(true).childNodes);
      field.pristine = true;
    }
    const [group, index, key] = el.dataset.edit.split('.');
    if (key !== 'tag') return;
    if (group === 'highlights') {
      const tone = reset && state.current.baseData?.highlights?.[index]?.tone || highlightTone(text);
      el.style.color = changed ? 'var(--' + tone + ')' : template.style.color;
    } else if (group === 'attentionItems') {
      const card = el.closest('.attn');
      if (!card) return;
      const risk = /风险|预警|阻塞|落后|回落|下降|下跌|超标/.test(text);
      card.classList.remove('severe', 'warning', 'neutral');
      card.classList.add(/严重预警/.test(text) ? 'severe' : risk ? 'warning' : 'neutral');
      card.style.setProperty('--signal', risk ? 'var(--behind)' : 'var(--ink)');
    }
  }

  for (const host of doc.querySelectorAll('[data-section], [data-item]')) {
    const section = host.hasAttribute('data-section');
    const key = section ? host.dataset.section : host.dataset.item;
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = section ? '__secbtn' : '__hidebtn';
    const hidden = () => section ? state.current.draft?.sections[key] === false
      : state.current.draft?.hidden[key] ?? state.current.hiddenRows.some(row => row.key === key);
    const className = section ? '__sechidden' : '__hidden';
    button.onclick = () => {
      const handler = section ? state.current.onHideSection : state.current.onHide;
      handler?.(key, !hidden());
    };
    host.appendChild(button);
    actions.push({ host, button, className, section, hidden });
  }

  function sync() {
    fields.forEach((_, el) => paintField(el));
    for (const { host, button, className, section, hidden } of actions) {
      const off = hidden();
      host.classList.toggle(className, off);
      button.textContent = section ? (off ? '显示本栏' : '隐藏本栏') : (off ? '恢复显示' : '隐藏');
    }
    measure();
  }

  // 这两种入口聚焦后会从占位位置展开，浏览器若继续按旧鼠标坐标定位，
  // 光标会落到旁边的非编辑文本，导致第一次键入丢失。
  function mousedown(event) {
    const el = event.target.closest?.('[data-edit]');
    if (event.button !== 0 || !el || el === active || !el.matches('.no-lede .lede:empty, [data-repeat-of]:empty')) return;
    event.preventDefault();
    el.focus({ preventScroll: true });
    doc.getSelection()?.collapse(el, el.childNodes.length);
  }

  function focus(event) {
    const el = event.target;
    if (!fields.has(el) || el === active) return;
    active = el;
    fields.get(el).pristine = false;
    original = fieldState(el, state.current).text;
    // 保留列表原高度，移除 .ln 负缩进、数字强调和重复项索引。
    if (el.offsetHeight) el.style.minHeight = el.offsetHeight + 'px';
    el.textContent = original;
    measure();
  }

  function readText(el) {
    return cleanText(el.innerText ?? el.textContent, el.dataset.multiline === '1');
  }

  function finish(discard = false) {
    if (!active) return state.current.draft;
    const el = active;
    const text = readText(el);
    active = null;
    el.style.removeProperty('min-height');
    el.blur();
    state.current.onPending?.(false);
    if (!discard && text !== original) {
      const next = state.current.onEdit?.(el.dataset.edit, text);
      if (next) state.current.draft = next;
    }
    paintField(el);
    measure();
    return state.current.draft;
  }

  function blur(event) {
    if (active === event.target && !paused) finish();
  }

  function keydown(e) {
    if (!active || e.isComposing || e.keyCode === 229) return;
    if (e.key !== 'Escape' && (e.key !== 'Enter' ||
        (active.dataset.multiline === '1' && !e.metaKey && !e.ctrlKey))) return;
    e.preventDefault();
    finish(e.key === 'Escape');
  }

  function paste(event) {
    if (!active) return;
    event.preventDefault();
    const text = cleanText(event.clipboardData?.getData('text/plain') ?? '', active.dataset.multiline === '1');
    if (!text) return;
    const selection = doc.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : doc.createRange();
    if (!active.contains(range.commonAncestorContainer)) {
      range.selectNodeContents(active);
      range.collapse(false);
    }
    range.deleteContents();
    const node = doc.createTextNode(text);
    range.insertNode(node);
    selection?.collapse(node, text.length);
    input();
  }

  function beforeinput(e) {
    if (!active || active.dataset.multiline === '1' || e.isComposing) return;
    if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
      e.preventDefault();
      active.blur();
    }
  }

  function input() {
    if (active) {
      const text = readText(active);
      if (active.dataset.multiline !== '1' && /[\n\r]/.test(active.textContent)) {
        active.textContent = text;
        doc.getSelection()?.collapse(active, active.childNodes.length);
      }
      state.current.onPending?.(text !== original);
    }
    measure();
  }

  const listeners = { mousedown, focus, blur, keydown, beforeinput, input, paste };
  for (const [type, fn] of Object.entries(listeners)) doc.addEventListener(type, fn, true);
  return {
    sync,
    commitActive: () => finish(),
    discardActive: () => finish(true),
    pauseActive(value) {
      paused = value;
      if (!paused) active?.focus({ preventScroll: true });
    },
    snapshot() {
      sync();
      return staticPaper(doc, state.current);
    },
    close() {
      for (const [type, fn] of Object.entries(listeners)) doc.removeEventListener(type, fn, true);
      active = null;
      for (const [el, { template, placeholder }] of fields) {
        if (el.dataset.edit.endsWith('.tag')) {
          el.style.color = template.style.color;
          const card = el.closest('.attn');
          if (card) {
            const { className, signal } = fields.get(el);
            card.className = className;
            card.style.setProperty('--signal', signal);
          }
        }
        el.replaceChildren(...template.childNodes);
        el.style.removeProperty('min-height');
        for (const name of ['contenteditable', 'role', 'aria-label', 'aria-multiline', 'spellcheck', 'data-changed', 'title']) el.removeAttribute(name);
        if (placeholder == null) delete el.dataset.placeholder;
        else el.dataset.placeholder = placeholder;
      }
      for (const { host, button, className } of actions) {
        button.remove();
        host.classList.remove(className);
      }
      style.remove();
      measure();
    },
  };
}

const WeeklyReportCanvas = forwardRef(function WeeklyReportCanvas({
  reportId, refreshKey = 0, editing = false, saving = false, onLoaded, onEdit, onHide,
  onHideSection, onPending, draft, saved, hiddenRows = [], scale = 'fit',
}, ref) {
  const [preview, setPreview] = useState(null);
  const [doc, setDoc] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState(null);
  const [retry, setRetry] = useState(0);
  const [height, setHeight] = useState(900);
  const [ratio, setRatio] = useState(1);
  const wrapRef = useRef(null);
  const session = useRef(null);
  const state = useRef(null);
  const paper = editing && preview?.editSource ? preview.editSource : preview;
  state.current = { data: paper?.data, baseData: paper?.baseData, hiddenRows, onLoaded, onEdit, onHide,
    onHideSection, onPending, draft, saved };

  useImperativeHandle(ref, () => ({
    commitActive: () => session.current?.commitActive() ?? state.current.draft,
    discardActive: () => session.current?.discardActive(),
    pauseActive: value => session.current?.pauseActive(value),
    snapshot: () => session.current?.snapshot(),
  }), []);

  useEffect(() => {
    if (!reportId) return undefined;
    let cancelled = false;
    setLoading(true);
    setErr(null);
    api.get(`/weekly-reports/${reportId}/preview`)
      .then(res => {
        if (cancelled) return;
        if (res.code !== 0 || !res.data?.html) throw new Error(res.message || '预览生成失败');
        setPreview(res.data);
        state.current.onLoaded?.(res.data.data, res.data);
      })
      .catch(e => { if (!cancelled) setErr(e.message || '预览加载失败'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [reportId, refreshKey, retry]);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return undefined;
    const measure = () => setRatio(scale === 'fit' && wrap.clientWidth ? Math.min(1, wrap.clientWidth / REPORT_W) : 1);
    measure();
    const observer = typeof ResizeObserver !== 'undefined' && new ResizeObserver(measure);
    if (observer) observer.observe(wrap);
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      if (observer) observer.disconnect();
    };
  }, [scale, reportId, err]);

  const syncHeight = useCallback(() => {
    const report = doc?.getElementById('report') || doc?.body;
    if (report) setHeight(Math.ceil(report.getBoundingClientRect().height || report.scrollHeight || 600));
  }, [doc]);

  useLayoutEffect(() => {
    if (!doc?.body) return undefined;
    syncHeight();
    const observer = typeof ResizeObserver !== 'undefined' && new ResizeObserver(syncHeight);
    if (observer) observer.observe(doc.body);
    const present = e => {
      if (e.key.toLowerCase() === 'p') dispatchKey(e);
    };
    if (editing) session.current = editPaper(doc, state, syncHeight);
    else doc.addEventListener('keydown', present);
    return () => {
      doc.removeEventListener('keydown', present);
      if (observer) observer.disconnect();
      session.current?.close();
      session.current = null;
    };
  }, [doc, editing, syncHeight]);

  useLayoutEffect(() => { session.current?.sync(); }, [doc, editing, draft, saved, preview]);
  useHotkeys([
    { group: '周报画布', scope: 'weekly-canvas', keys: '↵', desc: '单行提交，多行换行' },
    { group: '周报画布', scope: 'weekly-canvas', keys: '⌘ / Ctrl + ↵', desc: '提交多行文字，Esc 取消当前输入' },
  ], editing);

  if (!reportId) return <EmptyState compact variant="report" title="暂无可展示的版面" reason="这份周报还没有保存成文件（部门口径的预览不落库）。" />;
  if (err) return <EmptyState compact variant="error" title="版面预览没能加载出来" reason={err}
    extra={<Button onClick={() => setRetry(n => n + 1)}>重试</Button>} />;

  return (
    <div ref={wrapRef} style={{ width: '100%', minHeight: loading ? 240 : undefined }} className="ui-page-weeklyreportcanvas">
      {loading && <div style={{ padding: 36, textAlign: 'center' }}><Spin /> 正在渲染周报…</div>}
      {preview && (
        <div inert={saving ? '' : undefined} style={{ height: Math.ceil(height * ratio), overflowX: scale === 'fit' ? 'hidden' : 'auto', overflowY: 'hidden' }}>
          <iframe
            title="周报"
            srcDoc={paper.html}
            onLoad={e => { const page = e.currentTarget.contentDocument; if (page?.body?.childElementCount) setDoc(page); }}
            sandbox="allow-same-origin"
            style={{ width: REPORT_W, height, border: 0, display: 'block', transform: `scale(${ratio})`, transformOrigin: 'top left' }}
          />
        </div>
      )}
    </div>
  );
});

export default WeeklyReportCanvas;
