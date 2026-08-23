/**
 * LeoBMS 设计令牌（2026-08 界面重构）
 * ------------------------------------------------------------------
 * 唯一视觉事实来源。全站颜色只能从这里取，组件内不得写死色值。
 *
 * 语义规则（与仓库既有「红涨绿跌」一致，本次扩展为全站唯一语义色系）：
 *   红(up)   = 达成 / 增长 / 正向
 *   绿(down) = 落后 / 风险 / 下滑
 *   强度靠同色系深浅表示，不引入第三种语义色。
 *   中性用石墨灰(graphite) / 静默灰(mute)。
 *   全站不出现蓝 / 黄 / 紫作为语义色。
 *
 * 实现方式：令牌挂在根节点 inline style（--bg:…;--panel:…），
 * 子元素一律 var(--x, 兜底)；切主题只换根节点这一串，
 * 不用 [data-theme=dark] 满仓覆盖（那会产生大量重复规则且易漏）。
 */

export const LIGHT = {
  bg: '#F2F3F4',
  panel: '#FFFFFF',
  sunk: '#E9EAEC',
  line: '#E1E3E6',
  ink: '#1D2024',
  /* 中性文字三档（2026-08-23 无障碍二审重算）。
     旧值 dim #6B7076 / faint #9AA0A6：faint 在白卡上只有 2.64:1，在画布上 2.42:1 ——
     远低于 WCAG AA 对小字要求的 4.5:1。而 faint 承载的是「预计收官 8,438」
     「目标 2,216 万元」「近 8 周走势」这类**数据标签**，不是装饰，读不清就是缺陷。
     约束：AA 要求在最亮底（#FFFFFF 卡）与次亮底（#F2F3F4 画布）上都达标，
     换算过来整条色阶必须落在相对亮度 ≤0.1598 的区间里，三档只能往深处压。
     实测：ink 16.6:1 / dim 8.3:1 / faint 5.1:1（白卡），画布上分别 15.0 / 7.4 / 4.6。 */
  dim: '#4A4F55',
  faint: '#64696F',
  up: '#B32619',
  upSoft: '#D2695A',
  upWash: 'rgba(179,38,25,.16)',
  down: '#1B6F49',
  downSoft: '#4E9E76',
  // 文字安全的第二档语义色，见 index.css 注释；图形色不动
  upSoftText: '#A25146',
  downSoftText: '#397356',
  downWash: 'rgba(27,111,73,.14)',
  graphite: '#3A4048',
  mute: '#C3C7CB',
  hover: '#ECEDEF',
  sel: '#E7E9EB',
  surface1: '#F8F9FA',
  'shadow-raise': '0 1px 2px rgba(21,23,26,.06), 0 8px 24px rgba(21,23,26,.06)',
  'shadow-float': '0 2px 6px rgba(21,23,26,.08), 0 16px 40px rgba(21,23,26,.14)',
  // 玻璃三要素之一:底色。.86 太实、看不出穿透;顶栏 HUD 用 .62 才有"浮"的感觉,
  // 可读性靠 saturate(180%) 把底下内容的色彩顶上来补偿,不是靠加不透明度。
  'glass-bg': 'rgba(255,255,255,.62)',
  'glass-hi': 'rgba(255,255,255,.75)',   // 内侧高光边:玻璃上缘折射,「厚度」的来源
  // 语义色 5 档（图形取 300–900，标签底取 100，文字取 700）
  accent: '#2A2E35', 'accent-hover': '#3A4048', 'accent-fg': '#FFFFFF', 'tint-overlay': 'rgba(255,255,255,.86)',
  'up-900': '#7A1A10', 'up-700': '#B32619', 'up-500': '#D2695A', 'up-300': '#E8A79D', 'up-100': '#F6E1DD',
  'down-900': '#0F4A30', 'down-700': '#1B6F49', 'down-500': '#4E9E76', 'down-300': '#9CCDB5', 'down-100': '#DDEEE5',
};

export const DARK = {
  bg: '#0D0E10',
  panel: '#14161A',
  sunk: '#1E2126',
  line: '#282C33',
  ink: '#E9EAEC',
  // 中性文字三档（同 LIGHT 的 2026-08-23 重算）。旧 faint #6E747B 在 #14161A 面板上
  // 只有 3.84:1，同样不足 4.5。深色底可用区间在亮的一侧，所以两档都往上提。
  // 实测：ink 14.6:1 / dim 7.4:1 / faint 4.6:1（#14161A 面板上）。
  dim: '#A0A6AD',
  faint: '#848A91',
  up: '#E26052',   // 2026-08-23 定稿：在最亮的 --sunk(#1E2126) 上留出余量(4.62)——求解器与浏览器渲染有 ±0.03 的舍入差，压线值会在实测里反复横跳
  upSoft: '#E27B6C',   // 深底上「接近」要比达成红更亮更淡，而不是更暗（否则主数字发闷）
  upWash: 'rgba(222,76,60,.20)',
  down: '#3E9C72',
  downSoft: '#5DB48D',
  // 深色底下图形色本身已达 6.2:1 / 7.1:1，文字档同值即可
  upSoftText: '#E27B6C',
  downSoftText: '#5DB48D',
  downWash: 'rgba(62,156,114,.18)',
  graphite: '#9AA1A9',
  mute: '#343A42',
  hover: '#1A1E23',
  sel: '#1C2027',
  surface1: '#181B20',
  // 深底上的阴影要更黑更近，否则看不出抬升
  'shadow-raise': '0 1px 2px rgba(0,0,0,.35), 0 8px 24px rgba(0,0,0,.35)',
  'shadow-float': '0 2px 6px rgba(0,0,0,.4), 0 16px 40px rgba(0,0,0,.5)',
  'glass-bg': 'rgba(20,22,26,.58)',
  'glass-hi': 'rgba(255,255,255,.08)',   // 深色下高光要克制,否则像一道白边
  // 暗色：同一色相，明度台阶翻转（100 最深做标签底，900 最亮做强调）
  // 深底上的交互色：浅灰按钮 + 墨字，与浅色主题的"墨按钮白字"互为镜像
  accent: '#D5D9DE', 'accent-hover': '#E6E9ED', 'accent-fg': '#15171A', 'tint-overlay': 'rgba(20,22,26,.78)',
  'up-900': '#F0A196', 'up-700': '#DE4C3C', 'up-500': '#E27B6C', 'up-300': '#8A2E22', 'up-100': '#3A1712',
  'down-900': '#9FD9BC', 'down-700': '#3E9C72', 'down-500': '#5DB48D', 'down-300': '#245C42', 'down-100': '#132A20',
};

/** 字体栈：中文优先；数字/时间/ID 用等宽 */
export const FONT_TEXT = "'PingFang SC','Hiragino Sans GB','Microsoft YaHei',system-ui,sans-serif";
export const FONT_MONO = "'IBM Plex Mono','SFMono-Regular',Consolas,monospace";

/** 字号（整体上调，中文优先） */
export const FS = {
  body: 15,
  minor: 13.5,
  label: 12.5,
  axis: 11.5,
  sectionTitle: 15,
  pageTitle: 20,
  reportBody: 15.5,
};

/** 动效：只用 transform / opacity；prefers-reduced-motion 全量降级 */
export const EASE = 'cubic-bezier(.2,.8,.2,1)';

/** 把令牌对象转成可直接挂在根节点的 inline style 串 */
export function tokensToStyle(tokens) {
  const style = {};
  Object.entries(tokens).forEach(([k, v]) => { style[`--${k}`] = v; });
  return style;
}

/** 进度色：沿用仓库既有规则 ≥80% 达成 / 60–80% 接近 / <60% 落后 */
export function progressToken(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return 'var(--mute)';
  if (n >= 80) return 'var(--up)';
  if (n >= 60) return 'var(--upSoft)';
  return 'var(--down)';
}

/** 同样的阈值，但只返回令牌名（供需要拼 var(--x) 或传给 SVG 的场景） */
/** 季度指标的好坏按「完成率 vs 时间进度」判：领先=up、差 5 个点内=upSoft、落后=down。
 *  progressTokenName 是绝对阈值(80/60)，只适合"进度本身"(项目完成度)，不适合"季度 KPI 完成率"——
 *  季度中段谁都到不了 80，按它判整屏都是绿。 */
export function paceTokenName(rate, timeProgress) {
  const r = Number(rate);
  if (!Number.isFinite(r)) return 'mute';
  const tp = Number(timeProgress);
  if (!Number.isFinite(tp)) return progressTokenName(r);
  const gap = r - tp;
  return gap >= 0 ? 'up' : gap >= -5 ? 'upSoft' : 'down';
}

export function progressTokenName(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return 'mute';
  if (n >= 80) return 'up';
  if (n >= 60) return 'upSoft';
  return 'down';
}

/** 项目状态 → 令牌（只换取色，不改任何排序/阈值规则） */
export const STATUS_TOKEN = {
  完成: 'var(--up)',
  进行中: 'var(--graphite)',
  合作中: 'var(--graphite)',
  风险: 'var(--down)',
  临期: 'var(--downSoft)',
  阻塞中: 'var(--downSoft)',
  低进度: 'var(--downSoft)',
  未启动: 'var(--mute)',
};

/** 差值方向 → 令牌（正向增长为红，下滑为绿） */
export function deltaToken(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return 'var(--dim)';
  return n > 0 ? 'var(--up)' : 'var(--down)';
}
