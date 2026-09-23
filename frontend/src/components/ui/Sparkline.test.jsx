import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Sparkline2 from './Sparkline2';
import Sparkline from './Sparkline';
import SettleBand from './SettleBand';

vi.mock('echarts-for-react/lib/core', () => ({ default: ({option}) => <output data-testid="chart-option">{JSON.stringify(option)}</output> }));
vi.mock('../../theme/chartColor', () => ({ resolveChartColors: option => option }));
const series = [10, 25, 14, 39];
function mounted(component, route, props={}) {
  const Component = component;
  return render(<MemoryRouter initialEntries={[route]} future={{v7_startTransition:true,v7_relativeSplatPath:true}}><Component data={series} {...props}/></MemoryRouter>);
}
beforeEach(()=>{vi.spyOn(HTMLElement.prototype,'clientWidth','get').mockReturnValue(240);});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllEnvs();});
describe('sparkline upgrade scope and retained data geometry',()=>{
  it('settle labels can align inward at both ends without moving the numeric markers',()=>{
    const props={lo:20,p50:50,hi:80,target:0,min:0,max:100,labelTarget:'全年目标 6,966',labelP50:'预计收官 10,645'};
    const view=render(<SettleBand {...props}/>);
    const label=()=>view.container.querySelector('.settle-lab-top');
    // 标签与刻度同住一个滑轨（2026-09-23 transform 化）：两者永远同一位置，靠共享父级而不是各写一遍 left
    const moverOf=(el)=>el.closest('.settle-mover');
    expect(label().dataset.edge).toBe('start');
    expect(moverOf(label())).toBe(moverOf(view.container.querySelector('.settle-target')));
    expect(view.container.querySelector('.settle-lab-btm').dataset.edge).toBe('middle');
    view.rerender(<SettleBand {...props} target={100}/>);
    expect(label().dataset.edge).toBe('end');
    expect(moverOf(label())).toBe(moverOf(view.container.querySelector('.settle-target')));
    expect(moverOf(label()).style.transform).toMatch(/translateX\(9\d(\.\d+)?%\)/);
  });
  it('SVG uses flat low-opacity area on upgraded routes without changing curve or end point',()=>{
    const legacy=mounted(Sparkline2,'/unselected-demo',{showValue:true});
    const before={curve:legacy.container.querySelector('path[stroke]')?.getAttribute('d'),point:legacy.container.querySelector('circle')?.outerHTML,label:legacy.container.querySelector('svg')?.getAttribute('aria-label')};
    expect(legacy.container.querySelectorAll('linearGradient')).toHaveLength(1);legacy.unmount();
    const refined=mounted(Sparkline2,'/cps',{showValue:true});
    expect(refined.container.querySelectorAll('linearGradient')).toHaveLength(0);
    const area=refined.container.querySelector('path[fill-opacity]');expect(area?.getAttribute('fill')).toBe('var(--up)');expect(area?.getAttribute('fill-opacity')).toBe('0.08');
    expect(refined.container.querySelector('path[stroke]')?.getAttribute('d')).toBe(before.curve);
    expect(refined.container.querySelector('circle')?.outerHTML).toBe(before.point);
    expect(refined.container.querySelector('svg')?.getAttribute('aria-label')).toBe(before.label);
  });
  it('ECharts uses flat area for upgraded routes and retains original values/curve/tooltip',()=>{
    const legacy=mounted(Sparkline,'/unselected-demo');const before=JSON.parse(legacy.getByTestId('chart-option').textContent);legacy.unmount();
    const refined=mounted(Sparkline,'/aso');const after=JSON.parse(refined.getByTestId('chart-option').textContent);
    expect(before.series[0].areaStyle.color.type).toBe('linear');
    expect(after.series[0].areaStyle).toEqual({color:'var(--up)',opacity:0.08});
    expect(after.series[0].data).toEqual(series);expect(after.series[0].lineStyle).toEqual(before.series[0].lineStyle);
    expect(after.series[0].smooth).toBe(before.series[0].smooth);expect(after.tooltip).toEqual(before.tooltip);
  });
  it('feature off retains both original gradients; area=false retains only the line and endpoint',()=>{
    vi.stubEnv('VITE_UI_REFINED','false');const svg=mounted(Sparkline2,'/cps');expect(svg.container.querySelectorAll('linearGradient')).toHaveLength(1);svg.unmount();
    const chart=mounted(Sparkline,'/aso');expect(JSON.parse(chart.getByTestId('chart-option').textContent).series[0].areaStyle.color.type).toBe('linear');chart.unmount();
    vi.stubEnv('VITE_UI_REFINED','true');const noArea=mounted(Sparkline2,'/cps',{area:false});expect(noArea.container.querySelectorAll('path')).toHaveLength(1);expect(noArea.container.querySelector('circle')).toBeTruthy();
  });
});
