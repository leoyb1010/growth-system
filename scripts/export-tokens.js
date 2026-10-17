#!/usr/bin/env node
/**
 * 设计令牌单一出处 → 三份生成物（2026-10 扩展）
 * ------------------------------------------------------------------
 * 唯一真源：frontend/src/theme/tokens.js（LIGHT / DARK 颜色）+ index.css :root 手写段（圆角 / 字阶 / 间距 / 动效）。
 * 生成：
 *   1. docs/client/design-tokens.json —— 客户端可直接吃的 JSON（格式不变，crossPlatformTokens.test 锁着）；
 *   2. frontend/src/index.css 的 :root 静态兜底颜色段（@generated-tokens 标记之间）——
 *      ThemeProvider 挂载前的首帧回退。以前两处手抄，已经漏了 --up-900 / --down-900；
 *   3. ios/GrowthApp/Sources/Design/GeneratedTokens.swift —— DTCG 路径命名的 Swift 常量（只提供数据，
 *      不改 Theme.swift 的现有用法，iOS 侧自行决定何时接入）。
 * 用法：node scripts/export-tokens.js 写入；--check 只校验三份生成物是否新鲜（CI / 测试用）。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const TOKENS_JS = path.join(ROOT, 'frontend/src/theme/tokens.js');
const INDEX_CSS = path.join(ROOT, 'frontend/src/index.css');
const JSON_OUT = path.join(ROOT, 'docs/client/design-tokens.json');
const SWIFT_OUT = path.join(ROOT, 'ios/GrowthApp/Sources/Design/GeneratedTokens.swift');

const START = '/* @generated-tokens:start';
const END = '/* @generated-tokens:end */';

function readCss() { return fs.readFileSync(INDEX_CSS, 'utf8'); }

/** 手写段里的令牌（生成段之外取值，避免自己读自己） */
function manualCss(css) {
  const s = css.indexOf(START);
  const e = css.indexOf(END);
  if (s < 0 || e < 0) return css;
  return css.slice(0, s) + css.slice(e + END.length);
}

function makeReaders(css) {
  const src = manualCss(css);
  const cssToken = (name) => {
    const match = src.match(new RegExp(`--${name}:\\s*([^;]+);`));
    if (!match) throw new Error(`找不到 CSS 令牌 --${name}`);
    return match[1].trim();
  };
  const px = (name) => {
    const value = cssToken(name);
    if (!/^-?\d+(?:\.\d+)?px$/.test(value)) throw new Error(`--${name} 不是 px 值: ${value}`);
    return Number(value.slice(0, -2));
  };
  const ms = (name) => {
    const value = cssToken(name);
    if (!/^\d+(?:\.\d+)?ms$/.test(value)) throw new Error(`--${name} 不是 ms 值: ${value}`);
    return Number(value.slice(0, -2));
  };
  return { cssToken, px, ms };
}

async function loadTokens() {
  // 用 JS 引擎读取真实导出对象，避免正则遇到“一行多个 token”时静默漏键。
  const tokenSource = fs.readFileSync(TOKENS_JS, 'utf8');
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(tokenSource).toString('base64')}`;
  return import(moduleUrl);
}

/* ---------- 1. JSON ---------- */
function renderJson({ LIGHT, DARK }, { cssToken, px, ms }) {
  const doc = {
    _meta: {
      source: 'frontend/src/theme/tokens.js',
      generated: '由 node scripts/export-tokens.js 生成，勿手改',
      semantics: {
        up: '达成 / 增长（红）——只用于数据：增量、进度条、浅底标签、信号点',
        down: '落后 / 风险（绿）',
        accent: '交互色（墨）——按钮 / 选中 / 聚焦 / 胶囊。禁止用 up 做交互态',
        surface1: 'L1 表面（只用色阶，无阴影）',
        panel: 'L2 抬升（配 shadow-raise，每屏 ≤ 3 处）',
        'glass-bg': 'L3 浮层（配 blur 14，每屏 ≤ 1 处）',
      },
    },
    radius: { control: px('r-ctl'), card: px('r-card'), float: px('r-float'), data: px('r-data') },
    type: { scale: [1, 2, 3, 4, 5, 6].map((i) => px(`fs-${i}`)), mobileFloor: 12.5, mono: 'IBM Plex Mono', text: 'PingFang SC' },
    spacing: [1, 2, 3, 4, 5, 6, 7].map((i) => px(`sp-${i}`)),
    motion: { fast: ms('t-fast'), base: ms('t-base'), slow: ms('t-slow'), settle: ms('t-settle'), ease: cssToken('ease') },
    color: { light: LIGHT, dark: DARK },
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/* ---------- 2. index.css 生成段 ---------- */
function renderCssBlock({ LIGHT }) {
  const lines = Object.entries(LIGHT).map(([k, v]) => `  --${k}: ${v};`);
  return [
    `  ${START} —— 由 node scripts/export-tokens.js 从 theme/tokens.js 的 LIGHT 生成，勿手改；改色去 tokens.js 再跑一次 */`,
    ...lines,
    `  ${END}`,
  ].join('\n');
}

function spliceCss(css, block) {
  const s = css.indexOf(START);
  const e = css.indexOf(END);
  if (s < 0 || e < 0 || e < s) throw new Error('index.css 缺少 @generated-tokens 标记（start/end），不知道写到哪里');
  // start 标记所在行从行首（含缩进）开始替换
  const lineStart = css.lastIndexOf('\n', s) + 1;
  return css.slice(0, lineStart) + block + css.slice(e + END.length);
}

/* ---------- 3. Swift ---------- */
const camel = (k) => k.replace(/-(\w)/g, (_, c) => c.toUpperCase());
function parseColor(v) {
  const s = String(v).trim();
  let m = s.match(/^#([0-9a-f]{6})$/i);
  if (m) return { hex: m[1].toUpperCase(), a: 1 };
  m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i);
  if (m) {
    const hex = [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase();
    return { hex, a: m[4] == null ? 1 : Number(m[4]) };
  }
  return null;   // 渐变 / none / 阴影：不是单色，Swift 侧不导出
}
const fmtNum = (n) => (Number.isInteger(n) ? `${n}` : `${n}`);
const rgba = (c) => `.init(hex: 0x${c.hex}, alpha: ${fmtNum(c.a)})`;

function renderSwift({ LIGHT, DARK }, { cssToken, px, ms }) {
  const colorLines = [];
  const skipped = [];
  for (const k of Object.keys(LIGHT)) {
    const l = parseColor(LIGHT[k]);
    const d = parseColor(DARK[k]);
    if (!l || !d) { skipped.push(k); continue; }
    colorLines.push(`        /// color.${k}\n        static let ${camel(k)} = ColorPair(light: ${rgba(l)}, dark: ${rgba(d)})`);
  }
  const ease = cssToken('ease').match(/cubic-bezier\(([^)]+)\)/)[1].split(',').map((x) => Number(x.trim()));
  const fs6 = [1, 2, 3, 4, 5, 6].map((i) => `        /// font.size.${i}\n        static let s${i}: CGFloat = ${fmtNum(px(`fs-${i}`))}`);
  const sp = [1, 2, 3, 4, 5, 6, 7].map((i) => `        /// space.${i}\n        static let s${i}: CGFloat = ${fmtNum(px(`sp-${i}`))}`);
  const sec = (name) => fmtNum(ms(name) / 1000);
  return `// GeneratedTokens.swift —— 由 node scripts/export-tokens.js 生成，勿手改。
// 源：frontend/src/theme/tokens.js（颜色 LIGHT / DARK）+ frontend/src/index.css :root（圆角 / 字阶 / 间距 / 动效）。
// 命名按 DTCG 路径：color.up → GeneratedTokens.Colors.up，font.size.4 → GeneratedTokens.FontSize.s4，
// radius.control → GeneratedTokens.Radius.control，duration.fast → GeneratedTokens.Duration.fast。
// 只提供数据，不替换 Theme.swift 的现有用法；是否、何时接入由 iOS 侧决定。
// 未导出（不是单色值）：${skipped.join('、') || '无'}。
import SwiftUI

enum GeneratedTokens {
    /// 单个 sRGB 颜色（$type: color）
    struct RGBA: Equatable {
        let hex: UInt32
        let alpha: Double
        init(hex: UInt32, alpha: Double) { self.hex = hex; self.alpha = alpha }
        var red: Double { Double((hex >> 16) & 0xFF) / 255 }
        var green: Double { Double((hex >> 8) & 0xFF) / 255 }
        var blue: Double { Double(hex & 0xFF) / 255 }
        var color: SwiftUI.Color { SwiftUI.Color(.sRGB, red: red, green: green, blue: blue, opacity: alpha) }
    }

    /// 浅色 / 深色一对（Web 的 LIGHT / DARK 同键）
    struct ColorPair: Equatable {
        let light: RGBA
        let dark: RGBA
    }

    // MARK: color.*（语义：红 up = 达成，绿 down = 风险，墨 accent = 交互；图形色不当文字色）
    enum Colors {
${colorLines.join('\n')}
    }

    // MARK: radius.*（$type: dimension，pt）
    enum Radius {
        /// radius.control
        static let control: CGFloat = ${fmtNum(px('r-ctl'))}
        /// radius.card
        static let card: CGFloat = ${fmtNum(px('r-card'))}
        /// radius.float
        static let float: CGFloat = ${fmtNum(px('r-float'))}
        /// radius.data
        static let data: CGFloat = ${fmtNum(px('r-data'))}
    }

    // MARK: font.size.*（$type: dimension，pt；手机端最小一档地板 12.5）
    enum FontSize {
${fs6.join('\n')}
        /// font.size.mobileFloor
        static let mobileFloor: CGFloat = 12.5
    }

    // MARK: space.*（$type: dimension，pt）
    enum Space {
${sp.join('\n')}
    }

    // MARK: duration.*（$type: duration，秒）
    enum Duration {
        /// duration.fast
        static let fast: Double = ${sec('t-fast')}
        /// duration.base
        static let base: Double = ${sec('t-base')}
        /// duration.slow
        static let slow: Double = ${sec('t-slow')}
        /// duration.settle
        static let settle: Double = ${sec('t-settle')}
        /// duration.undo
        static let undo: Double = ${sec('t-undo')}
    }

    // MARK: easing.standard（$type: cubicBezier；全站唯一缓动，无过冲）
    enum Easing {
        static let x1: Double = ${fmtNum(ease[0])}
        static let y1: Double = ${fmtNum(ease[1])}
        static let x2: Double = ${fmtNum(ease[2])}
        static let y2: Double = ${fmtNum(ease[3])}
        static func animation(duration: Double) -> Animation {
            .timingCurve(x1, y1, x2, y2, duration: duration)
        }
    }
}
`;
}

async function main() {
  const tokens = await loadTokens();
  const css = readCss();
  const readers = makeReaders(css);
  const outputs = [
    [JSON_OUT, renderJson(tokens, readers)],
    [INDEX_CSS, spliceCss(css, renderCssBlock(tokens))],
    [SWIFT_OUT, renderSwift(tokens, readers)],
  ];
  const { LIGHT, DARK } = tokens;
  if (process.argv.includes('--check')) {
    const stale = outputs.filter(([file, rendered]) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '') !== rendered)
      .map(([file]) => path.relative(ROOT, file));
    if (stale.length) throw new Error(`令牌生成物已过期：${stale.join('、')}。请运行 node scripts/export-tokens.js`);
    console.log(`令牌生成物已同步（light ${Object.keys(LIGHT).length} / dark ${Object.keys(DARK).length}）`);
    return;
  }
  for (const [file, rendered] of outputs) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, rendered);
  }
  console.log(`已写入 ${outputs.map(([f]) => path.relative(ROOT, f)).join('、')}（light ${Object.keys(LIGHT).length} / dark ${Object.keys(DARK).length} 个颜色令牌）`);
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exit(1); });
module.exports = { renderCssBlock, spliceCss, renderSwift, parseColor, START, END };
