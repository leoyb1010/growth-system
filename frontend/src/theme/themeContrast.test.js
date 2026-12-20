import { afterEach, describe, expect, it } from 'vitest';
import { LIGHT, DARK, appTheme, appThemeDark } from './index';
import { resolveChartColors } from './chartColor';
import { buildAsoTrendOption } from '../components/aso/AsoDashboardTab';
import { buildCpsTrendOption } from '../components/cps/CpsDashboardTab';
import contrastLib from '../../../backend/scripts/lib/contrast';

const rgb = (color) => color.startsWith('#')
  ? [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))
  : color.slice(color.indexOf('(') + 1, -1).split(',').map(Number);
const row = { date: '2026-10-01', t3_keywords: 32, total_volume: 58600,
  amount: 123456, new_sign: 210, renewal: 400, refund: 72 };

afterEach(() => { delete document.documentElement.dataset.theme; });

describe.each([['light', LIGHT, appTheme], ['dark', DARK, appThemeDark]])('%s 风险与图表', (mode, tokens, theme) => {
  it('风险提示使用面板底色，提醒两档文字对比度均达到 4.5', () => {
    expect(theme.token.colorError).toBe(tokens.down);
    expect(theme.components.Alert).toMatchObject({
      colorWarningBg: tokens.panel, colorErrorBg: tokens.panel,
      colorWarningBorder: tokens.line, colorErrorBorder: tokens.line,
    });
    for (const name of ['down-900', 'downSoftText']) {
      expect(contrastLib.contrast(rgb(tokens[name]), rgb(tokens['down-100']))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('双轴同色，实边及堆叠交界至少 3:1，折线穿过柱腹至少 3.14:1', () => {
    document.documentElement.dataset.theme = mode;
    const aso = resolveChartColors(buildAsoTrendOption([row], mode));
    const cps = resolveChartColors(buildCpsTrendOption([row], 'day', mode, false));
    expect(aso.yAxis.map((axis) => axis.position)).toEqual(['left', 'right']);
    expect(aso.series.map(({ type, yAxisIndex, data }) => [type, yAxisIndex, data[0]]))
      .toEqual([['bar', 0, 32], ['line', 1, 58600]]);
    expect(aso.color).toEqual([tokens.graphite, tokens.up]);
    expect(cps.color).toEqual([tokens['up-900'], tokens.up, tokens.upSoft, tokens.down]);
    const stack = cps.series.filter((item) => item.stack === 'cnt');
    expect(stack.map((bar) => bar.name)).toEqual(['新签（笔）', '续费（笔）']);
    const [first, second] = stack.map((bar) => rgb(bar.itemStyle.borderColor));
    expect(contrastLib.contrast(first, second)).toBeGreaterThanOrEqual(3);
    for (const option of [aso, cps]) {
      for (const axis of option.yAxis) {
        expect(axis.axisLabel.color).toBe(mode === 'dark' ? tokens.dim : tokens.faint);
        expect(axis.nameTextStyle.color).toBe(axis.axisLabel.color);
      }
      const line = option.series.find((item) => item.type === 'line');
      expect(line.itemStyle).toMatchObject({ color: line.lineStyle.color, borderColor: tokens.panel, borderWidth: 1.5 });
      for (const bar of option.series.filter((item) => item.type === 'bar')) {
        const { color, borderColor, borderWidth } = bar.itemStyle;
        expect(bar.itemStyle).not.toHaveProperty('opacity');
        expect(borderWidth).toBe(1);
        expect(rgb(color)).toHaveLength(4);
        expect(rgb(borderColor)).toHaveLength(3);
        const painted = contrastLib.over(rgb(color), rgb(tokens.panel));
        expect(contrastLib.contrast(rgb(line.lineStyle.color), painted), bar.name).toBeGreaterThanOrEqual(3.14);
        expect(contrastLib.contrast(rgb(borderColor), rgb(tokens.panel)), bar.name).toBeGreaterThanOrEqual(3);
        expect(option.legend.data.find((item) => item.name === bar.name)?.itemStyle).toEqual(bar.itemStyle);
        if (option === cps) {
          const html = cps.tooltip.formatter([{ seriesName: bar.name, value: bar.data[0] }]);
          expect(html).toContain('background:' + color);
          expect(html).toContain('border:1px solid ' + borderColor);
        }
      }
    }
  });
});
