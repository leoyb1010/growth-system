import { LIGHT, DARK } from './tokens';

export const TOKENS = { light: LIGHT, dark: DARK };

let activeThemeMode = null;

export function setActiveChartTheme(mode) {
  activeThemeMode = mode === 'dark' || mode === 'light' ? mode : null;
}

export function getActiveChartTheme() {
  try {
    if (typeof document !== 'undefined' && document.documentElement) {
      const domMode = document.documentElement.getAttribute('data-theme');
      if (domMode === 'dark' || domMode === 'light') return domMode;
    }
  } catch (e) { /* 非浏览器环境 */ }
  return activeThemeMode === 'dark' ? 'dark' : 'light';
}

/**
 * canvas 图表取色
 * ------------------------------------------------------------------
 * ECharts 画在 canvas 上，不解析 CSS 变量：传 'var(--up)' 进去轻则渲染成默认色，
 * 重则在渐变里抛 `addColorStop ... could not be parsed as a color`。
 * 优先直接从 TOKENS[activeMode] 内存表解析（ThemeProvider 切换时 applyTokens 同步提前落定），
 * 不依赖滞后的 DOM getComputedStyle，根治切主题首帧黑底黑字残影；非调色板变量再回退读取根节点样式。
 */
function readToken(name) {
  try {
    if (typeof document !== 'undefined' && document.documentElement) {
      const inlineVal = document.documentElement.style.getPropertyValue(`--${name}`).trim();
      if (inlineVal) return inlineVal;
    }
  } catch (e) { /* 非浏览器环境 */ }
  const activeMode = getActiveChartTheme();
  const palette = TOKENS[activeMode] || LIGHT;
  if (Object.prototype.hasOwnProperty.call(palette, name)) {
    return palette[name];
  }
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
    if (v) return v;
  } catch (e) { /* 非浏览器环境 */ }
  return LIGHT[name] || '#000';
}

/**
 * 把「键 → 令牌名」的表变成惰性取色对象：每次读属性都重新解析，
 * 因此同一个模块级常量在深浅两套主题下都拿得到正确的色。
 */
export function lazyPalette(tokenMap) {
  const obj = {};
  Object.entries(tokenMap).forEach(([key, token]) => {
    Object.defineProperty(obj, key, { get: () => readToken(token), enumerable: true });
  });
  return obj;
}

// 仅稀释柱腹。整项 opacity 会连同边框和图例一起淡化。
const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export function outlinedBar(fill, alpha, borderColor = fill) {
  return { color: `rgba(${channels(fill).join(',')},${alpha})`, borderWidth: 1, borderColor };
}

// 相邻柱的两道实边直接接触。原始墨色与新签红仅 2.50 / 2.89，按主题增强墨色明暗，
// 保留续费柱腹的浅红语义，不插入会改变笔数或堆叠高度的占位数据。
export function stackedBarEdge(mode) {
  const limit = mode === 'dark' ? 255 : 0;
  const edge = channels(readToken('ink')).map((c) => Math.round(c * 0.2 + limit * 0.8));
  return `rgb(${edge.join(',')})`;
}

/**
 * 把整份 ECharts option 里的 CSS 变量解析成具体色值。
 * ------------------------------------------------------------------
 * 在交给 ECharts 的边界上统一处理，好处有三：
 *  1. 图表源码里可以照常写 var(--up)，与页面其他地方的写法保持一致；
 *  2. useMemo 缓存的 option 不必把主题放进依赖——解析发生在渲染时刻，
 *     切主题触发重渲染就会重新解析，图表跟着换色；
 *  3. 以后新加的图表自动受益，不会再漏。
 * 只替换形如 var(--name) 或 var(--name, 兜底) 的字符串，其余原样返回。
 */
const VAR_RE = /var\(\s*--([a-zA-Z0-9_-]+)\s*(?:,[^)]*)?\)/g;

/**
 * 图表统一皮肤（视觉升级三期）：所有 ECharts option 经过这里时，
 * 给 tooltip 一致的 L3 玻璃外观、给网格线一致的发丝线、给坐标轴文字一致的三级色。
 * 只补缺省——图表自己写了的不覆盖。
 */
// 图表动效缺省（2026-09-23 v1.101.0）：此前 6 张图都走 ECharts 默认 —— 入场 1000ms、更新 300ms，
// 且完全不认「减弱动态效果」。现在与全站令牌对齐：入场 = 数据到位 480ms，数据更新 = t-slow 320ms，
// 缓动 cubicOut（与 --ease 同族的 ease-out）；系统开了减弱动态效果则整图关动画。只补缺省，图表自己写了的不覆盖。
export const CHART_MOTION = { enter: 480, update: 320, easing: 'cubicOut' };
function prefersReducedMotion() {
  try { return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
}

function applyChartSkin(opt) {
  if (!opt || typeof opt !== 'object' || Array.isArray(opt)) return opt;
  const isOption = 'series' in opt || 'xAxis' in opt || 'tooltip' in opt;
  if (!isOption) return opt;
  const o = { ...opt };
  if (prefersReducedMotion()) {
    o.animation = false;
  } else {
    if (o.animationDuration === undefined) o.animationDuration = CHART_MOTION.enter;
    if (o.animationEasing === undefined) o.animationEasing = CHART_MOTION.easing;
    if (o.animationDurationUpdate === undefined) o.animationDurationUpdate = CHART_MOTION.update;
    if (o.animationEasingUpdate === undefined) o.animationEasingUpdate = CHART_MOTION.easing;
  }
  const tt = o.tooltip && typeof o.tooltip === 'object' && !Array.isArray(o.tooltip) ? o.tooltip : (o.tooltip === undefined ? null : o.tooltip);
  if (tt) {
    o.tooltip = {
      backgroundColor: 'var(--glass-bg)',
      borderColor: 'var(--line)',
      borderWidth: 1,
      textStyle: { color: 'var(--ink)', fontSize: 13 },
      extraCssText: 'backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); box-shadow: var(--shadow-float); border-radius: var(--r-float); padding: 8px 10px;',
      ...tt,
    };
  }
  const axisSkin = (ax) => {
    if (!ax || typeof ax !== 'object') return ax;
    if (Array.isArray(ax)) return ax.map(axisSkin);
    const axisText = ax.axisLabel?.color ?? (getActiveChartTheme() === 'dark' ? 'var(--dim)' : 'var(--faint)');
    return {
      ...ax,
      axisLine: { lineStyle: { color: 'var(--line)' }, ...(ax.axisLine || {}) },
      axisTick: { show: false, ...(ax.axisTick || {}) },
      axisLabel: { color: axisText, fontSize: 13, ...(ax.axisLabel || {}) },
      // ECharts otherwise inherits the pale axis-line color for this meaningful text.
      nameTextStyle: { color: axisText, fontSize: 13, ...(ax.nameTextStyle || {}) },
      splitLine: ax.splitLine === undefined ? { lineStyle: { color: 'var(--line)', type: 'dashed' } } : ax.splitLine,
    };
  };
  if (o.xAxis) o.xAxis = axisSkin(o.xAxis);
  if (o.yAxis) o.yAxis = axisSkin(o.yAxis);
  if (o.legend && typeof o.legend === 'object' && !Array.isArray(o.legend)) {
    o.legend = { textStyle: { color: 'var(--dim)', fontSize: 11.5 }, itemWidth: 10, itemHeight: 10, ...o.legend };
  }
  return o;
}

// 解析结果按「输入 option 对象 × 主题 × 减弱动态效果」缓存（2026-09-23）：调用方大多 useMemo 了 option，
// 但 resolveChartColors 写在 JSX 里，每次渲染都深拷贝整份 option 并逐个 getComputedStyle ——
// CPS 预测页拖滑杆时每帧都在做。输入对象不变且主题没换，就直接复用上一份结果（也让 echarts 的深比较更快命中）。
const resolvedCache = new WeakMap();
function cacheKey() {
  return `${getActiveChartTheme()}|${prefersReducedMotion() ? 'r' : 'm'}`;
}

export function resolveChartColors(node, _top = true) {
  if (_top && node && typeof node === 'object' && !Array.isArray(node)) {
    const key = cacheKey();
    const hit = resolvedCache.get(node);
    if (hit && hit.key === key) return hit.out;
    const out = resolveChartColors(applyChartSkin(node), false);
    resolvedCache.set(node, { key, out });
    return out;
  }
  if (_top) node = applyChartSkin(node);
  if (typeof node === 'string') {
    return VAR_RE.test(node)
      ? node.replace(VAR_RE, (_, name) => readToken(name))
      : node;
  }
  if (Array.isArray(node)) return node.map((n) => resolveChartColors(n, false));
  if (node && typeof node === 'object') {
    // ECharts 的图形类实例（如 LinearGradient）要保留原型；也不能就地改 colorStops：
    // 调用方 useMemo 缓存的 option 会被永久写成首次解析的主题色，切换深浅色后渐变不再跟随。
    if (node.type === 'linear' || node.type === 'radial') {
      if (!Array.isArray(node.colorStops)) return node;
      return Object.assign(Object.create(Object.getPrototypeOf(node)), node, {
        colorStops: node.colorStops.map((st) => (st && typeof st.color === 'string'
          ? { ...st, color: resolveChartColors(st.color, false) }
          : st)),
      });
    }
    const out = {};
    Object.keys(node).forEach((k) => { out[k] = resolveChartColors(node[k], false); });
    return out;
  }
  return node;
}
