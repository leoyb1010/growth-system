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
export function readToken(name) {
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

export function resolveChartColors(node) {
  if (typeof node === 'string') {
    return VAR_RE.test(node)
      ? node.replace(VAR_RE, (_, name) => readToken(name))
      : node;
  }
  if (Array.isArray(node)) return node.map(resolveChartColors);
  if (node && typeof node === 'object') {
    // ECharts 的图形类实例（如 LinearGradient）不能被浅拷贝破坏，
    // 只就地解析它的 colorStops。
    if (node.type === 'linear' || node.type === 'radial') {
      if (Array.isArray(node.colorStops)) {
        node.colorStops.forEach((st) => {
          if (st && typeof st.color === 'string') st.color = resolveChartColors(st.color);
        });
      }
      return node;
    }
    const out = {};
    Object.keys(node).forEach((k) => { out[k] = resolveChartColors(node[k]); });
    return out;
  }
  return node;
}
