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
  line: '#E1E3E6',   // 发丝线减一档：以前 #DADCDF 在白卡上像刻出来的，距离感就从这来
  ink: '#1D2024',    // 墨稍软，不是纯黑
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
  /* 语义色的**文字安全档**（2026-08-23 无障碍二审新增）。
     upSoft/downSoft 是图形色（进度填充、状态条），拿它们当文字时在白底上只有 2.9:1 / 2.7:1。
     但不能直接把图形色压深 —— 那会让进度条和图表整体变闷。所以图形色不动，另给一对只用于文字的同族深色。
     用法：中间态文字（「同步」「待更新」「30%」这类）用 -Text 档，图形一律用原档。 */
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
  // 交互色与语义色分家（方案 A）：按钮 / 选中态 / 链接用墨，不再用达成红；红只留给数据 —— 增量、进度条、浅底标签。
  // tint-overlay 用来把实心语义标签压成浅底。
  // 语义色 5 档（图形取 300–900，标签底取 100，文字取 700）
  accent: '#2A2E35', 'accent-hover': '#3A4048', 'accent-fg': '#FFFFFF', 'tint-overlay': 'rgba(255,255,255,.86)',
  'up-900': '#7A1A10', 'up-700': '#B32619', 'up-500': '#D2695A', 'up-300': '#E8A79D', 'up-100': '#F6E1DD',
  'down-900': '#0F4A30', 'down-700': '#1B6F49', 'down-500': '#4E9E76', 'down-300': '#9CCDB5', 'down-100': '#DDEEE5',
  // ── 驾驶舱环廊式升级（2026-09-05）新增 5 枚，深浅各一套 ──
  // card：卡面 tint。浅色纯白；深色是一层 5.5%→1.5% 的白色 tint（设计稿 --card），让卡在 #14161A 面板上有"面"的感觉。
  //   零渐变契约管的是数据面（条、图、表）；卡面 tint 与画布 texture 是表面层，方案 §3.4 记录的有意例外。
  card: '#FFFFFF',
  // vig：画布顶部 texture（径向提亮，设计稿 --vig）。浅色不需要
  vig: 'none',
  // railBg：右侧智能栏底
  railBg: '#F8F9FA',
  // 激活卡（accent 底）上的次要文字与轨道。设计稿写的是 color-mix(accentFg 68%/22%)：
  // 这里预混成 rgba —— 对比度检测器只能核合成后的 rgba，color-mix 在它眼里是盲区。
  'accent-fg-soft': 'rgba(255,255,255,.68)',
  'accent-fg-track': 'rgba(255,255,255,.22)',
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
  // ── 驾驶舱环廊式升级（2026-09-05）新增 5 枚（与 LIGHT 同键）──
  // 设计稿卡面 tint 是 5.5%：叠在 #14161A 上 faint 文字只剩 4.45:1，
  // 4% 让卡面顶端 faint 仍有 4.66:1（AA 小字 4.5），肉眼看不出差别。
  // 卡面 tint（深色下 4%→1.2% 白）
  card: 'linear-gradient(180deg,rgba(255,255,255,.04),rgba(255,255,255,.012))',
  // 画布顶部 texture（径向提亮）
  vig: 'radial-gradient(1100px 520px at 50% -8%,rgba(255,255,255,.05),transparent 60%)',
  railBg: 'rgba(255,255,255,.025)',
  'accent-fg-soft': 'rgba(21,23,26,.68)',
  'accent-fg-track': 'rgba(21,23,26,.22)',
};

/** 字体栈：中文优先（数字/时间用 CSS 令牌 --font-mono，JS 侧无引用） */
export const FONT_TEXT = "'PingFang SC','Hiragino Sans GB','Microsoft YaHei',system-ui,sans-serif";

/** 把令牌对象转成可直接挂在根节点的 inline style 串 */
export function tokensToStyle(tokens) {
  const style = {};
  Object.entries(tokens).forEach(([k, v]) => { style[`--${k}`] = v; });
  return style;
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
