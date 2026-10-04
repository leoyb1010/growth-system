import { LIGHT, DARK } from './tokens';

/**
 * canvas 图表取色
 * ------------------------------------------------------------------
 * ECharts 画在 canvas 上，不解析 CSS 变量：传 'var(--up)' 进去轻则渲染成默认色，
 * 重则在渐变里抛 `addColorStop ... could not be parsed as a color`。
 * 这里在调用时刻从根节点读出实际值——ThemeProvider 把令牌挂在 <html> 的 inline style 上，
 * 所以读到的永远是当前主题的色。
 *
 * 配合 useChartTokens()：把它的返回值放进图表 useMemo 的依赖里，
 * 切主题时图表才会重算。只读值不放依赖会停在旧配色上。
 */
function readToken(name) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
    if (v) return v;
  } catch (e) { /* 非浏览器环境 */ }
  try {
    return (document.documentElement.getAttribute('data-theme') === 'dark' ? DARK : LIGHT)[name] || '#000';
  } catch (e) {
    return LIGHT[name] || '#000';
  }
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
    return {
      ...ax,
      axisLine: { lineStyle: { color: 'var(--line)' }, ...(ax.axisLine || {}) },
      axisTick: { show: false, ...(ax.axisTick || {}) },
      axisLabel: { color: 'var(--faint)', fontSize: 13, ...(ax.axisLabel || {}) },
      // ECharts otherwise inherits the pale axis-line color for this meaningful text.
      nameTextStyle: { color: 'var(--faint)', fontSize: 13, ...(ax.nameTextStyle || {}) },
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
  let theme = 'light';
  try { theme = document.documentElement.getAttribute('data-theme') || 'light'; } catch (e) { /* 非浏览器 */ }
  return `${theme}|${prefersReducedMotion() ? 'r' : 'm'}`;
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
