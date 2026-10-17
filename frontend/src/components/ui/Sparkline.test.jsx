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
  // 2026-10 精修层收编：不再有路由白名单，曾经漏在名单外的 /insights、未知路由也一律走精修版（平铺低透明面积）
  it('SVG uses flat low-opacity area on every route (incl. formerly unlisted ones) with identical curve and end point',()=>{
    const listed=mounted(Sparkline2,'/cps',{showValue:true});
    const ref={curve:listed.container.querySelector('path[stroke]')?.getAttribute('d'),point:listed.container.querySelector('circle')?.outerHTML,label:listed.container.querySelector('svg')?.getAttribute('aria-label')};
    listed.unmount();
    for (const route of ['/insights','/unselected-demo']) {
      const view=mounted(Sparkline2,route,{showValue:true});
      expect(view.container.querySelectorAll('linearGradient')).toHaveLength(0);
      const area=view.container.querySelector('path[fill-opacity]');expect(area?.getAttribute('fill')).toBe('var(--up)');expect(area?.getAttribute('fill-opacity')).toBe('0.08');
      expect(view.container.querySelector('path[stroke]')?.getAttribute('d')).toBe(ref.curve);
      expect(view.container.querySelector('circle')?.outerHTML).toBe(ref.point);
      expect(view.container.querySelector('svg')?.getAttribute('aria-label')).toBe(ref.label);
      view.unmount();
    }
  });
  it('ECharts uses flat area on every route and retains values/curve/tooltip',()=>{
    const a=JSON.parse(mounted(Sparkline,'/unselected-demo').getByTestId('chart-option').textContent);cleanup();
    const b=JSON.parse(mounted(Sparkline,'/aso').getByTestId('chart-option').textContent);
    expect(a.series[0].areaStyle).toEqual({color:'var(--up)',opacity:0.08});
    expect(b.series[0].areaStyle).toEqual({color:'var(--up)',opacity:0.08});
    expect(b.series[0].data).toEqual(series);expect(b.series[0].lineStyle).toEqual(a.series[0].lineStyle);
    expect(b.series[0].smooth).toBe(a.series[0].smooth);expect(b.tooltip).toEqual(a.tooltip);
  });
  it('the VITE_UI_REFINED switch is gone; area=false retains only the line and endpoint',()=>{
    vi.stubEnv('VITE_UI_REFINED','false');const svg=mounted(Sparkline2,'/cps');expect(svg.container.querySelectorAll('linearGradient')).toHaveLength(0);svg.unmount();
    const noArea=mounted(Sparkline2,'/cps',{area:false});expect(noArea.container.querySelectorAll('path')).toHaveLength(1);expect(noArea.container.querySelector('circle')).toBeTruthy();
  });
});
