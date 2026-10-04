import React, { useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { resolveChartColors } from '../../theme/chartColor';
import { isRefinedRoute } from './refinedScope';

echarts.use([LineChart, GridComponent, TooltipComponent, CanvasRenderer]);

export default function Sparkline({ data, color = 'var(--up)', height = 36, tooltipName = '趋势' }) {
  const refined = isRefinedRoute(useLocation().pathname);
  const values = useMemo(() => (Array.isArray(data) ? data.map(v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))) : []), [data]);
  const option = useMemo(() => ({
    animation: false,
    tooltip: {
      trigger: 'axis',
      confine: true,
      formatter: params => `${tooltipName}: ${params?.[0]?.value ?? '-'}`,
    },
    grid: { left: 0, right: 0, top: 4, bottom: 4 },
    xAxis: { type: 'category', show: false, data: values.map((_, idx) => idx) },
    yAxis: { type: 'value', show: false, scale: true },
    series: [{
      type: 'line',
      data: values,
      smooth: true,
      symbol: 'none',
      lineStyle: { width: 1.8, color },
      areaStyle: refined ? { color, opacity: 0.08 } : {
        color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: `${color}33` },
          { offset: 1, color: `${color}00` },
        ]),
      },
    }],
  }), [values, color, tooltipName, refined]);

  if (!values.length) return null;
  return <ReactEChartsCore echarts={echarts} option={resolveChartColors(option)} style={{ height, width: '100%' }} notMerge />;
}
