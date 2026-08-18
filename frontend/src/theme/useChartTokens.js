import { useMemo } from 'react';
import { useTheme } from './ThemeProvider';
import { LIGHT, DARK } from './tokens';

/**
 * 图表取色
 * ------------------------------------------------------------------
 * ECharts 画在 canvas 上，**不解析 CSS 变量**：把 'var(--up)' 传给它，
 * 轻则渲染成默认色（静默错误），重则在渐变里直接抛
 * `addColorStop ... could not be parsed as a color`。
 * 所以图表必须拿到具体色值。这里按当前主题返回一份解析好的令牌，
 * 主题切换时 useTheme 触发重渲染，图表随之换色。
 *
 * 用法：const T = useChartTokens(); ... lineStyle: { color: T.up }
 * 注意：只给 canvas 图表用；DOM 内联样式继续用 var(--x)，那样才跟得上根节点切换。
 */
export default function useChartTokens() {
  const { mode } = useTheme();
  return useMemo(() => {
    const base = mode === 'dark' ? DARK : LIGHT;
    // 运行期以根节点实际值为准（ThemeProvider 注入的就是这套），
    // 取不到时回落到静态令牌，保证 SSR/首帧也有色。
    const read = (k) => {
      try {
        const v = getComputedStyle(document.documentElement).getPropertyValue(`--${k}`).trim();
        return v || base[k];
      } catch (e) {
        return base[k];
      }
    };
    const keys = ['bg', 'panel', 'sunk', 'line', 'ink', 'dim', 'faint',
      'up', 'upSoft', 'upWash', 'down', 'downSoft', 'downWash',
      'graphite', 'mute', 'hover', 'sel'];
    const out = {};
    keys.forEach((k) => { out[k] = read(k); });
    return out;
  }, [mode]);
}
