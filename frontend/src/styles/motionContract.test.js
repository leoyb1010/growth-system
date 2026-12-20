import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import exceptions from './motion-exceptions.json';

/**
 * 动效契约静态守卫（2026-09-23 v1.101.0 动效 v3）
 * ------------------------------------------------------------------
 * 旧守卫只校验名字以 refined 开头的动画、只扫 .ui-refined 子树、只拍一帧 ——
 * ck- / dl- / pm- 开头的动画、所有 transition、antd 自带动画都不查，驾驶舱的动画靠改名就绕过了。
 * 这里扫全部样式表的每一条 transition / animation / @keyframes：
 *   ① 时长只能是令牌（--t-fast/base/slow/settle）；字面量时长必须在 motion-exceptions.json 登记；
 *   ② 缓动只能是 --ease（或 linear）；循环动画的 ease-in-out / step-end 必须登记；
 *   ③ 无限循环必须登记（正常态不许常驻动效）；
 *   ④ transition 不许带 box-shadow / filter，布局属性（width/height/left/top…）必须登记；
 *   ⑤ @keyframes 只许动 transform / opacity / 背景色 / 描边类属性；
 *   ⑥ JSX 行内的 transition / animation 字面量时长必须登记。
 * 每一条都附了「旧写法会不会被抓到」的负样本自证。
 */
const SRC = path.resolve(__dirname, '..');
const SHEETS = [
  'index.css',
  'styles/shell.css',
  'styles/refined.css',
  'styles/cockpit.css',
  'styles/warRoom.css',
  'styles/insights.css',
  'components/dashboard/managementHome.css',
  'components/ui/briefBar.css',
  'components/forecastBrief.css',
  'components/weeklyReportPresentation.css',
];
const TOKEN_TIME = /^var\(--(t-fast|t-base|t-slow|t-settle|t-undo)\)$/;
const TOKEN_EASE = /^(var\(--ease\)|linear)$/;
const LAYOUT_PROPS = /^(width|height|min-width|max-width|min-height|max-height|left|right|top|bottom|inset|margin.*|padding.*)$/;
const FORBIDDEN_TRANSITION = /^(box-shadow|filter|backdrop-filter|all)$/;
const KEYFRAME_OK = /^(opacity|transform|background-color|background-position|stroke-dashoffset|clip-path|visibility)$/;
const TIME_RE = /^-?\d*\.?\d+(ms|s)$/;

function inIgnoredAtRule(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === 'atrule' && (/prefers-reduced-motion\s*:\s*reduce/.test(p.params) || p.name === 'keyframes' || /^print$/.test(p.params))) return true;
  }
  return false;
}
function selectorOf(node) {
  for (let p = node.parent; p; p = p.parent) if (p.selector) return p.selector;
  return '';
}
// 按顶层逗号切分（var(--x, y) 里的逗号不切）
function splitTop(value) {
  const out = []; let depth = 0; let cur = '';
  for (const ch of value) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function tokens(part) {
  const out = []; let depth = 0; let cur = '';
  for (const ch of part) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (/\s/.test(ch) && depth === 0) { if (cur) out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
const isTime = (t) => TIME_RE.test(t) || TOKEN_TIME.test(t) || /^var\(--(t-|duration-)/.test(t);
const isEase = (t) => /^(var\(--ease|linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|steps\(|cubic-bezier\()/.test(t);

/** 检查一组样式表文本，返回违规清单（纯函数，方便负样本自证） */
export function auditCss(sources) {
  const problems = [];
  const keyframeProps = {};
  for (const [file, text] of Object.entries(sources)) {
    const root = postcss.parse(text);
    root.walkAtRules('keyframes', (at) => {
      const props = new Set();
      at.walkDecls((d) => props.add(d.prop));
      keyframeProps[at.params] = [...props];
      for (const prop of props) {
        if (!KEYFRAME_OK.test(prop)) problems.push(`${file} @keyframes ${at.params} 动了 ${prop}（只许 transform/opacity/背景色/描边）`);
      }
    });
    root.walkDecls((d) => {
      if (inIgnoredAtRule(d)) return;
      const sel = selectorOf(d);
      const where = `${file}:${d.source.start.line} ${sel.slice(0, 60)}`;
      if (d.prop === 'transition' || d.prop === 'transition-property' || d.prop === 'transition-duration' || d.prop === 'transition-timing-function') {
        if (d.value === 'none') return;
        for (const part of splitTop(d.value)) {
          const tk = tokens(part);
          const prop = d.prop === 'transition' ? tk.find((t) => !isTime(t) && !isEase(t)) : (d.prop === 'transition-property' ? tk[0] : null);
          const times = tk.filter(isTime);
          const eases = tk.filter(isEase);
          if (prop && FORBIDDEN_TRANSITION.test(prop)) problems.push(`${where} transition 带 ${prop}（box-shadow/filter/all 每帧重绘）`);
          if (prop && LAYOUT_PROPS.test(prop) && !exceptions.layoutTransitions[sel]) problems.push(`${where} transition 动布局属性 ${prop}，未登记`);
          for (const t of times) if (!TOKEN_TIME.test(t) && t !== '0s' && !/^0(ms)?$/.test(t) && !/^var\(--/.test(t)) {
            // 第二个时间值是延迟：允许 ms 级延迟（如 ShareRing 的错峰），但时长必须是令牌
            if (times.indexOf(t) === 0) problems.push(`${where} transition 时长 ${t} 不是令牌`);
          }
          for (const e of eases) if (!TOKEN_EASE.test(e)) problems.push(`${where} transition 缓动 ${e} 不是 --ease`);
        }
      }
      if (d.prop === 'animation' || d.prop === 'animation-duration' || d.prop === 'animation-timing-function' || d.prop === 'animation-iteration-count') {
        if (d.value === 'none') return;
        for (const part of splitTop(d.value)) {
          const tk = tokens(part);
          // 简写从值里取名字；长写法（animation-iteration-count 等）从同一条规则的 animation-name 取
          const sibling = (d.parent && d.parent.nodes || []).find((n) => n.type === 'decl' && n.prop === 'animation-name');
          const name = d.prop === 'animation'
            ? tk.find((t) => !isTime(t) && !isEase(t) && !/^(\d+|infinite|both|forwards|backwards|none|normal|reverse|alternate|running|paused)$/.test(t))
            : (sibling ? sibling.value.trim() : null);
          const times = tk.filter(isTime);
          const eases = tk.filter(isEase);
          const infinite = tk.includes('infinite');
          const label = name || sel;
          if (name && !keyframeProps[name] && !Object.values(sources).some((src) => src.includes(`@keyframes ${name}`))) {
            problems.push(`${where} animation ${name} 没有对应的 @keyframes`);
          }
          if (times.length && !TOKEN_TIME.test(times[0]) && !exceptions.literalDurations[name]) problems.push(`${where} animation ${label} 时长 ${times[0]} 不是令牌，未登记`);
          for (const e of eases) if (!TOKEN_EASE.test(e) && !exceptions.nonTokenEasing[name]) problems.push(`${where} animation ${label} 缓动 ${e} 未登记`);
          if (infinite && !exceptions.loops[name]) problems.push(`${where} animation ${label} 无限循环未登记（正常态不许常驻动效）`);
        }
      }
    });
  }
  return problems;
}

function readSheets() {
  return Object.fromEntries(SHEETS.map((f) => [f, fs.readFileSync(path.join(SRC, f), 'utf8')]));
}

function walkJs(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walkJs(p, out);
    else if (/\.(js|jsx)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

describe('动效契约（全部样式表）', () => {
  it('全部样式表零违规', () => {
    expect(auditCss(readSheets())).toEqual([]);
  });

  it('负样本自证：旧写法都会被抓到', () => {
    const cases = {
      boxShadowPulse: '.a { animation: p 2.2s ease-in-out infinite; } @keyframes p { 0% { box-shadow: 0 0 0 0 red; } }',
      offTokenDuration: '.a { transition: transform .25s var(--ease); }',
      overshoot: '.a { transition: transform var(--t-base) cubic-bezier(.34,1.56,.64,1); }',
      layoutGlide: '.pfb-ind { transition: left var(--t-base) var(--ease), width var(--t-base) var(--ease); }',
      shadowTransition: '.a { transition: box-shadow var(--t-fast) var(--ease); }',
      unregisteredLoop: '.a { animation: ck-blink 2.4s ease-in-out infinite; } @keyframes ck-blink { 50% { opacity: .3; } }',
      ghostName: '.a { animation: modalEnter var(--t-base) var(--ease) both; }',
    };
    for (const [key, css] of Object.entries(cases)) {
      expect(auditCss({ [`${key}.css`]: css }).length, key).toBeGreaterThan(0);
    }
    // 正样本：令牌时长 + --ease + 合成属性
    expect(auditCss({ 'ok.css': '.a { transition: transform var(--t-base) var(--ease), opacity var(--t-fast) var(--ease); } .b { animation: f var(--t-slow) var(--ease) both; } @keyframes f { from { opacity: 0; } }' })).toEqual([]);
  });

  it('JSX 行内的 transition / animation 不写字面量时长（登记的除外）', () => {
    const offenders = [];
    for (const file of walkJs(SRC)) {
      const rel = path.relative(SRC, file);
      if (exceptions.inlineStyles[rel]) continue;
      const src = fs.readFileSync(file, 'utf8');
      const re = /(transition|animation)(Duration|Delay)?\s*:\s*[`'"]([^`'"]*)[`'"]/g;
      let m;
      while ((m = re.exec(src))) {
        const v = m[3].replace(/var\([^)]*\)/g, '').replace(/\$\{[^}]*\}ms/g, '');
        if (/\d*\.?\d+(ms|s)\b/.test(v)) offenders.push(`${rel}: ${m[0].slice(0, 80)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
